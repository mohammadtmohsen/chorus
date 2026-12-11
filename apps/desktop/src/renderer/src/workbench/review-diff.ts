import { getService } from '@codingame/monaco-vscode-api'
import { IEditorService } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/editor/common/editorService.service'
import { IEditorGroupsService } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/editor/common/editorGroupsService.service'
import { ITextEditorService } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/textfile/common/textEditorService.service'
import type { IEditorGroup } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/editor/common/editorGroupsService'
import {
  DEFAULT_EDITOR_ASSOCIATION,
  type IResourceDiffEditorInput,
} from '@codingame/monaco-vscode-api/vscode/vs/workbench/common/editor'
import { DiffEditorInput } from '@codingame/monaco-vscode-api/vscode/vs/workbench/common/editor/diffEditorInput'
import { isDiffEditor } from '@codingame/monaco-vscode-api/vscode/vs/editor/browser/editorBrowser'
import { ILanguageService } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/languages/language.service'
import { IWorkspaceContextService } from '@codingame/monaco-vscode-api/vscode/vs/platform/workspace/common/workspace.service'
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import { Disposable } from '@codingame/monaco-vscode-api/vscode/vs/base/common/lifecycle'
import {
  createFileSystemProviderError,
  FilePermission,
  FileSystemProviderCapabilities,
  FileSystemProviderErrorCode,
  FileType,
  type IFileSystemProviderWithFileReadWriteCapability,
} from '@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files'
import type { IFileService } from '@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files.service'
import type {
  WorkbenchReviewDiffFile,
  WorkbenchReviewDiffResult,
} from '../../../shared/workbench-ipc.js'
import {
  inProject,
  isReviewRepoPath,
  parseReviewAuthority,
  repoPrefix,
  reviewAuthority,
} from './review-address.js'

export { reviewAuthority }

export const REVIEW_SCHEME = 'chorus-review'
const resources = new Map<string, Uint8Array>()
const restoring = new Map<string, Promise<Uint8Array>>()
const reviewCommits = new Map<string, { head: string; base: string }>()

function commitsKey(repoPath: string, iid: number, versionId: number): string {
  return `${repoPath}\u0000${String(iid)}:${String(versionId)}`
}

export function recordReviewCommits(
  iid: number,
  versionId: number,
  head: string,
  base: string,
  repoPath = ''
): void {
  const key = commitsKey(repoPath, iid, versionId)
  const previous = reviewCommits.get(key)
  if (previous !== undefined && (previous.head !== head || previous.base !== base)) {
    const original = reviewAuthority('original', iid, versionId, repoPath)
    const modified = reviewAuthority('modified', iid, versionId, repoPath)
    for (const cached of new Set([...resources.keys(), ...restoring.keys()])) {
      const resource = URI.parse(cached)
      if (
        resource.scheme === REVIEW_SCHEME &&
        (resource.authority === original || resource.authority === modified)
      ) {
        resources.delete(cached)
        restoring.delete(cached)
      }
    }
  }
  reviewCommits.delete(key)
  reviewCommits.set(key, { head, base })
  if (reviewCommits.size > 16) {
    const oldest = reviewCommits.keys().next().value
    if (oldest !== undefined) reviewCommits.delete(oldest)
  }
}

function reviewPathOf(
  path: string,
  root: string,
  repoPath: string,
  selection: boolean
): { readonly project: string; readonly repo: string } | null {
  const prefix = root.replace(/\/+$/, '')
  const clean = (text: string): string | null => {
    const relative = (selection ? text.replace(/\\/g, '/') : text).replace(/^\/+/, '')
    return relative === '' || (selection && relative.split('/').includes('..')) ? null : relative
  }
  if (repoPath !== '') {
    const inside = repoPrefix(root, repoPath)
    const repo = path.startsWith(inside) ? path.slice(inside.length) : ''
    return repo === '' || repo.split('/').includes('..')
      ? null
      : { project: inProject(repo, repoPath), repo }
  }
  const project = clean(path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path)
  return project === null ? null : { project, repo: project }
}

function reviewResourcePath(
  root: URI | undefined,
  path: string,
  repoPath: string,
  workspace: boolean
): string {
  return root !== undefined && (workspace || repoPath !== '')
    ? URI.joinPath(root, inProject(path, repoPath)).path
    : `/${path}`
}

export function resolveReviewResource(
  resource: Pick<URI, 'scheme' | 'authority' | 'path'>,
  root: string
): { relativePath: string; commit: string; repoPath: string; repoRelativePath: string } | null {
  if (resource.scheme !== REVIEW_SCHEME) return null
  const address = parseReviewAuthority(resource.authority)
  if (address === null || address.side === 'all') return null
  const commits = reviewCommits.get(commitsKey(address.repoPath, address.iid, address.versionId))
  if (commits === undefined) return null
  const path = reviewPathOf(resource.path, root, address.repoPath, true)
  if (path === null) return null
  return {
    relativePath: path.project,
    commit: address.side === 'original' ? commits.base : commits.head,
    repoPath: address.repoPath,
    repoRelativePath: path.repo,
  }
}

async function restoreReviewResource(
  resource: URI,
  root: string,
  failureMessage: string
): Promise<Uint8Array> {
  try {
    const address = parseReviewAuthority(resource.authority)
    if (address === null || address.side === 'all') throw new Error(failureMessage)
    const { side, iid, versionId, repoPath } = address
    const path = reviewPathOf(resource.path, root, repoPath, false)?.repo
    if (path === undefined) throw new Error(failureMessage)
    const result = await window.chorusWorkbench.reviewFile({
      iid,
      versionId,
      side,
      path,
      ...(repoPath === '' ? {} : { repoPath }),
    })
    if (!result.ok) throw new Error(result.message)
    return new TextEncoder().encode(result.text)
  } catch (error) {
    throw createFileSystemProviderError(
      error instanceof Error ? error.message : failureMessage,
      FileSystemProviderErrorCode.FileNotFound
    )
  }
}

export function prepareReviewFileProvider(
  files: IFileService,
  root: string,
  failureMessage: string
): () => void {
  const read = async (resource: URI): Promise<Uint8Array> => {
    const key = resource.toString()
    const cached = resources.get(key)
    if (cached !== undefined) return cached
    const running = restoring.get(key)
    if (running !== undefined) return running
    const pending = restoreReviewResource(resource, root, failureMessage)
    restoring.set(key, pending)
    try {
      const bytes = await pending
      if (restoring.get(key) !== pending) {
        throw createFileSystemProviderError(
          failureMessage,
          FileSystemProviderErrorCode.FileNotFound
        )
      }
      resources.set(key, bytes)
      return bytes
    } finally {
      if (restoring.get(key) === pending) restoring.delete(key)
    }
  }
  const denied = (): Promise<never> =>
    Promise.reject(
      createFileSystemProviderError(failureMessage, FileSystemProviderErrorCode.NoPermissions)
    )
  const provider: IFileSystemProviderWithFileReadWriteCapability = {
    capabilities:
      FileSystemProviderCapabilities.FileReadWrite |
      FileSystemProviderCapabilities.PathCaseSensitive |
      FileSystemProviderCapabilities.Readonly,
    onDidChangeCapabilities: () => Disposable.None,
    onDidChangeFile: () => Disposable.None,
    watch: () => Disposable.None,
    readFile: read,
    stat: async (resource) => {
      const bytes = await read(resource)
      return {
        type: FileType.File,
        ctime: 0,
        mtime: 0,
        size: bytes.byteLength,
        permissions: FilePermission.Readonly,
      }
    },
    readdir: () =>
      Promise.reject(
        createFileSystemProviderError(failureMessage, FileSystemProviderErrorCode.FileNotFound)
      ),
    writeFile: denied,
    mkdir: denied,
    delete: denied,
    rename: denied,
  }
  let registered = false
  const register = (): void => {
    if (registered) return
    files.registerProvider(REVIEW_SCHEME, provider)
    registered = true
  }
  const activation = files.onWillActivateFileSystemProvider((event) => {
    if (event.scheme === REVIEW_SCHEME) register()
  })
  window.addEventListener(
    'unload',
    () => {
      activation.dispose()
    },
    { once: true }
  )
  return register
}

export interface ReviewDiffOpenedFile {
  readonly path: string
  readonly original: string
  readonly modified: string
  readonly workspace: boolean
  readonly matches: boolean
}

export interface ReviewDiffOpened {
  readonly iid: number
  readonly versionId: number
  readonly repoPath: string
  readonly files: readonly ReviewDiffOpenedFile[]
}

const openedListeners = new Set<(event: ReviewDiffOpened) => void>()

export function onReviewDiffOpened(listener: (event: ReviewDiffOpened) => void): () => void {
  openedListeners.add(listener)
  return () => {
    openedListeners.delete(listener)
  }
}

function isReviewFile(value: unknown): value is WorkbenchReviewDiffFile {
  if (typeof value !== 'object' || value === null) return false
  const file = value as Record<string, unknown>
  return (
    typeof file['path'] === 'string' &&
    file['path'] !== '' &&
    typeof file['oldPath'] === 'string' &&
    file['oldPath'] !== '' &&
    typeof file['before'] === 'string' &&
    typeof file['after'] === 'string' &&
    typeof file['workspace'] === 'boolean' &&
    typeof file['matches'] === 'boolean'
  )
}

function reviewFilesOf(
  request: Record<string, unknown>
): readonly WorkbenchReviewDiffFile[] | null {
  const files = request['files']
  if (files === undefined) return isReviewFile(request) ? [request] : null
  return Array.isArray(files) && files.length > 0 && files.every(isReviewFile) ? files : null
}

interface ReviewDiffReplacement {
  readonly iid: number
  readonly versionId: number
  readonly repoPath: string
  readonly path: string
  readonly group: IEditorGroup
  readonly editor: DiffEditorInput
  readonly restore: IResourceDiffEditorInput
  readonly index: number
  readonly pinned: boolean
  readonly sticky: boolean
}

export function serveReviewDiff(log: (message: string) => void): void {
  const replacements = new Map<string, ReviewDiffReplacement>()
  window.chorusWorkbench.onReviewDiffRequest(async (raw): Promise<WorkbenchReviewDiffResult> => {
    const request = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const requestId = typeof request['requestId'] === 'string' ? request['requestId'] : ''
    const iid = request['iid']
    const versionId = request['versionId']
    const reopen = request['kind'] === 'reopenActive'
    const replace = request['replace']
    const requested = reviewFilesOf(request)
    const multiple = request['files'] !== undefined
    const title = request['title']
    const askedPlace = request['repoPath']
    const repoPath = typeof askedPlace === 'string' ? askedPlace : ''
    let describeInput = (): string => 'unresolved'
    const failed = (reason: string, error?: unknown): WorkbenchReviewDiffResult => {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
      const message = error instanceof Error ? error.message : String(error)
      const target = multiple
        ? `all (${String(requested?.length ?? 0)} files)`
        : requested?.[0]?.path
      log(
        `review diff ${requestId}: ${reason}; iid=${String(iid)}; ` +
          `version=${String(versionId)}; target=${target ?? 'unknown'}; input=${describeInput()}` +
          (error === undefined ? '' : `\n${detail}`)
      )
      return {
        requestId,
        ok: false,
        failure: 'open-failed',
        ...(error === undefined ? {} : { message }),
      }
    }
    if (
      typeof iid !== 'number' ||
      !Number.isSafeInteger(iid) ||
      iid <= 0 ||
      typeof versionId !== 'number' ||
      !Number.isSafeInteger(versionId) ||
      versionId <= 0 ||
      (replace !== undefined && (typeof replace !== 'string' || replace === '')) ||
      (askedPlace !== undefined &&
        (typeof askedPlace !== 'string' || !isReviewRepoPath(askedPlace)))
    ) {
      return failed('invalid review diff request')
    }

    try {
      const editors = await getService(IEditorService)
      const groups = await getService(IEditorGroupsService)
      const context = await getService(IWorkspaceContextService)
      const root = context.getWorkspace().folders[0]?.uri
      if (reopen) {
        const group = groups.activeGroup
        const editor = group.activeEditor
        if (
          !(editor instanceof DiffEditorInput) ||
          !isDiffEditor(group.activeEditorPane?.getControl()) ||
          editor.original.resource?.scheme !== REVIEW_SCHEME ||
          editor.original.resource.authority !==
            reviewAuthority('original', iid, versionId, repoPath) ||
          editor.modified.resource?.scheme !== REVIEW_SCHEME ||
          editor.modified.resource.authority !==
            reviewAuthority('modified', iid, versionId, repoPath) ||
          editor.isDirty()
        ) {
          return { requestId, ok: true }
        }
        const restore = editor.toUntyped({ preserveViewState: group.id, preserveResource: true })
        if (restore === undefined) return failed('active review diff cannot be restored')
        const token = crypto.randomUUID()
        const path =
          repoPath === ''
            ? editor.modified.resource.path.replace(/^\/+/, '')
            : root === undefined
              ? undefined
              : reviewPathOf(editor.modified.resource.path, root.path, repoPath, false)?.repo
        if (path === undefined) return failed('active review diff path cannot be read')
        const target: ReviewDiffReplacement = {
          iid,
          versionId,
          repoPath,
          path,
          group,
          editor,
          restore,
          index: group.getIndexOfEditor(editor),
          pinned: group.isPinned(editor),
          sticky: group.isSticky(editor),
        }
        replacements.set(token, target)
        const closed = group.onDidCloseEditor((event) => {
          if (event.editor === editor) replacements.delete(token)
        })
        try {
          const result = await window.chorusWorkbench.reviewAction({
            kind: 'openDiff',
            iid,
            versionId,
            path,
            replace: token,
            ...(repoPath === '' ? {} : { repoPath }),
          })
          return result.ok ? { requestId, ok: true } : failed('active review diff reopen failed')
        } finally {
          closed.dispose()
          replacements.delete(token)
        }
      }
      if (requested === null || (multiple && (typeof title !== 'string' || title === ''))) {
        return failed('invalid review diff request')
      }
      const target = typeof replace === 'string' ? replacements.get(replace) : undefined
      const current = (): boolean =>
        target !== undefined &&
        groups.getGroup(target.group.id) === target.group &&
        groups.activeGroup === target.group &&
        target.group.activeEditor === target.editor &&
        !target.editor.isDisposed() &&
        !target.editor.isDirty() &&
        target.group.getIndexOfEditor(target.editor) === target.index &&
        target.group.isPinned(target.editor) === target.pinned &&
        target.group.isSticky(target.editor) === target.sticky
      if (
        replace !== undefined &&
        (target?.iid !== iid ||
          target.versionId !== versionId ||
          target.repoPath !== repoPath ||
          multiple ||
          requested[0]?.path !== target.path ||
          !requested[0].workspace ||
          !current())
      ) {
        return failed('unknown or stale review diff replacement')
      }
      const languages = await getService(ILanguageService)
      if (root === undefined && requested.some((file) => file.workspace)) {
        return failed('workspace file requested without a workspace folder')
      }
      if (root === undefined && repoPath !== '') {
        return failed('repository review requested without a workspace folder')
      }
      const openedFiles: ReviewDiffOpenedFile[] = []
      const inputs = requested.map(({ path, oldPath, before, after, workspace, matches }) => {
        const original = URI.from({
          scheme: REVIEW_SCHEME,
          authority: reviewAuthority('original', iid, versionId, repoPath),
          path: reviewResourcePath(root, oldPath, repoPath, workspace),
        })
        const modified =
          workspace && root !== undefined
            ? URI.joinPath(root, inProject(path, repoPath))
            : URI.from({
                scheme: REVIEW_SCHEME,
                authority: reviewAuthority('modified', iid, versionId, repoPath),
                path: reviewResourcePath(root, path, repoPath, false),
              })
        const contents: readonly (readonly [URI, string])[] = workspace
          ? [[original, before]]
          : [
              [original, before],
              [modified, after],
            ]
        for (const [resource, text] of contents) {
          const key = resource.toString()
          if (resources.has(key)) continue
          const bytes = new TextEncoder().encode(text)
          resources.set(key, bytes)
        }
        const languageId =
          languages.guessLanguageIdByFilepathOrFirstLine(URI.file(path)) ?? 'plaintext'
        openedFiles.push({
          path,
          original: original.toString(),
          modified: modified.toString(),
          workspace,
          matches,
        })
        return {
          original: { resource: original, languageId },
          modified: { resource: modified, languageId },
        }
      })
      const first = inputs[0]
      const file = requested[0]
      if (first === undefined || file === undefined) {
        return failed('no review diff inputs were built')
      }
      describeInput = () => {
        const input = editors.activeEditor
        return `type=${input?.typeId ?? 'none'}, editor=${input?.editorId ?? 'none'}`
      }
      if (target !== undefined && typeof replace === 'string') {
        const textEditors = await getService(ITextEditorService)
        const replacement = await textEditors.resolveTextEditor({
          ...first,
          label: `${file.path} (!${String(iid)})`,
        })
        await replacement.resolve()
        if (replacements.get(replace) !== target || !current()) {
          replacement.dispose()
          return failed('stale review diff replacement')
        }
        const existing = target.group.editors.find((editor) => editor.matches(replacement))
        replacements.delete(replace)
        const event: ReviewDiffOpened = { iid, versionId, repoPath, files: openedFiles }
        for (const listener of openedListeners) listener(event)
        try {
          await target.group.replaceEditors([
            {
              editor: target.editor,
              replacement,
              options: {
                index: target.index,
                pinned: target.pinned,
                sticky: target.sticky,
                preserveFocus: true,
              },
            },
          ])
          const control = target.group.activeEditorPane?.getControl()
          const model = isDiffEditor(control) ? control.getModel() : null
          if (
            model?.original.uri.toString() !== first.original.resource.toString() ||
            model.modified.uri.toString() !== first.modified.resource.toString()
          ) {
            throw new Error('editable review diff did not finish opening')
          }
          return { requestId, ok: true }
        } catch (error) {
          if (groups.getGroup(target.group.id) === target.group) {
            const restored = await editors.openEditor(
              {
                ...target.restore,
                options: {
                  ...target.restore.options,
                  index: target.index,
                  pinned: target.pinned,
                  sticky: target.sticky,
                  preserveFocus: true,
                  override: DEFAULT_EDITOR_ASSOCIATION.id,
                },
              },
              target.group
            )
            if (restored !== undefined && existing === undefined) {
              const failedInput = target.group.editors.find((editor) => editor.matches(replacement))
              if (failedInput !== undefined && !failedInput.isDirty()) {
                await target.group.closeEditor(failedInput, { preserveFocus: true })
              }
            }
          }
          throw error
        }
      }
      const event: ReviewDiffOpened = { iid, versionId, repoPath, files: openedFiles }
      for (const listener of openedListeners) listener(event)
      const pane = await editors.openEditor(
        multiple
          ? {
              multiDiffSource: URI.from({
                scheme: REVIEW_SCHEME,
                authority: reviewAuthority('all', iid, versionId, repoPath),
                path: '/',
                query: JSON.stringify(inputs.map(({ modified }) => modified.resource.toString())),
              }),
              label: typeof title === 'string' ? title : '',
              resources: inputs,
              isTransient: true,
              options: { pinned: true, preserveFocus: false, revealIfOpened: true },
            }
          : {
              ...first,
              label: `${file.path} (!${String(iid)})`,
              options: {
                pinned: false,
                preserveFocus: false,
                revealIfOpened: true,
                override: DEFAULT_EDITOR_ASSOCIATION.id,
              },
            }
      )
      if (pane === undefined) return failed('openEditor returned pane === undefined')
      return { requestId, ok: true }
    } catch (error) {
      return failed('exception while preparing or opening review diff', error)
    }
  })
}
