import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import type SqliteDatabase from 'better-sqlite3'
import { KIND_SPECS, mimeToSurface, walkNotebookTabs } from '@chorus/drive-protocol'
import type {
  DriveActor,
  DriveArgs,
  DriveEvent,
  DriveFileFull,
  DriveFileVersion,
  DriveFolder,
  DriveMethod,
  DriveResolveRequest,
  DriveResolveResult,
  DriveResult,
  DriveValue,
  StagedBlob,
} from '@chorus/drive-protocol'
import { DriveBlobs } from './blobs.js'
import { openDatabase } from './database.js'
import { DriveStoreError, invalid } from './errors.js'
import { isValidObjectId, newId } from './ids.js'
import {
  orderable,
  projectFile,
  ROOT_FOLDER,
  toFileFullWire,
  toFileWire,
  toFolderWire,
} from './model.js'
import type { AssetRow, FileRow, FolderRow, VersionRow } from './model.js'
import { byName, byOrderThenName, nextOrderFor, planReorder } from './ordering.js'
import {
  isRecord,
  parseFolderRef,
  sanitizeName,
  stagingIdForCleanup,
  validateActor,
  validateCall,
} from './validation.js'

export interface DriveStoreOptions {
  readonly directory: string
  readonly now?: () => Date
  readonly onEvent?: (event: DriveEvent) => void
}

export interface DriveStore {
  call<M extends DriveMethod>(method: M, args: unknown, actor: DriveActor): DriveResult<M>
  resolve(request: DriveResolveRequest): DriveResolveResult
  stagingDirectory(): string
  close(): void
}

interface Mutation {
  events: DriveEvent[]
  afterCommit: (() => void)[]
  afterRollback: (() => void)[]
}

type DriveHandlers = {
  [M in DriveMethod]: (args: DriveArgs<M>, actor: DriveActor, mutation: Mutation) => DriveValue<M>
}

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const extractSnippet = (searchText: string, tokens: string[]): string | undefined => {
  let earliestIdx = -1
  let earliestTokenLen = 0
  for (const token of tokens) {
    const index = searchText.indexOf(token)
    if (index >= 0 && (earliestIdx < 0 || index < earliestIdx)) {
      earliestIdx = index
      earliestTokenLen = token.length
    }
  }
  if (earliestIdx < 0) return undefined
  const start = Math.max(0, earliestIdx - 60)
  const end = Math.min(searchText.length, earliestIdx + earliestTokenLen + 60)
  let snippet = searchText.slice(start, end)
  if (start > 0) snippet = `…${snippet}`
  if (end < searchText.length) snippet = `${snippet}…`
  if (snippet.length > 180) snippet = `${snippet.slice(0, 180)}…`
  for (const token of tokens) {
    snippet = snippet.replace(new RegExp(escapeRegex(token), 'gi'), (match) => `**${match}**`)
  }
  return snippet
}

const bestEffort = (operation: () => void): void => {
  try {
    operation()
  } catch {
    return
  }
}

const validateDirectory = (directory: unknown): string => {
  if (typeof directory !== 'string' || !directory.trim()) invalid('invalid drive directory')
  return directory
}

class SqliteDriveStore implements DriveStore {
  private readonly blobs: DriveBlobs
  private readonly db: SqliteDatabase.Database
  private readonly now: () => Date
  private readonly handlers: DriveHandlers
  private closed = false

  constructor(private readonly options: DriveStoreOptions) {
    this.blobs = new DriveBlobs(validateDirectory(options.directory))
    const path = join(this.blobs.directory, 'drive.db')
    if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) {
      invalid('untrusted drive database')
    }
    this.db = openDatabase(path)
    this.now = options.now ?? (() => new Date())
    this.handlers = this.createHandlers()
  }

  stagingDirectory(): string {
    return this.blobs.staging
  }

  close(): void {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }

  call<M extends DriveMethod>(method: M, args: unknown, actor: DriveActor): DriveResult<M> {
    const mutation: Mutation = { events: [], afterCommit: [], afterRollback: [] }
    try {
      const validatedActor = validateActor(actor)
      const stagingId = stagingIdForCleanup(method, args)
      if (!this.closed && stagingId)
        mutation.afterRollback.push(this.blobs.cleanupStaged(stagingId))
      validateCall(method, args)
      if (this.closed) throw new DriveStoreError('internal', 'drive store is closed')
      const copiedArgs = JSON.parse(JSON.stringify(args)) as DriveArgs<M>
      const value = this.db
        .transaction(() => this.handlers[method](copiedArgs, validatedActor, mutation))
        .immediate()
      for (const operation of mutation.afterCommit) bestEffort(operation)
      for (const event of mutation.events) bestEffort(() => this.options.onEvent?.(event))
      return { ok: true, value }
    } catch (error) {
      for (const operation of mutation.afterRollback) bestEffort(operation)
      if (error instanceof DriveStoreError) {
        return {
          ok: false,
          code: error.code,
          message: error.message,
          ...(error.current !== undefined ? { current: error.current } : {}),
        }
      }
      if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        const folder = error.message.includes('folders.')
        return {
          ok: false,
          code: 'name-taken',
          message: folder
            ? 'a folder with this name already exists here'
            : method === 'moveFile'
              ? 'a file with this name already exists in the destination'
              : 'a file with this name already exists here',
        }
      }
      return { ok: false, code: 'internal', message: 'drive operation failed' }
    }
  }

  resolve(request: unknown): DriveResolveResult {
    try {
      if (this.closed || !isRecord(request)) return null
      if (request['kind'] === 'file') {
        if (Object.keys(request).length !== 2 || !isValidObjectId(request['id'])) return null
        const file = this.file(request['id'])
        if (!file || file.deleted_at || !file.blob_sha256) return null
        const path = this.blobs.resolve(file.blob_sha256)
        return path
          ? { path, mimeType: file.mime_type, name: file.name, sizeBytes: lstatSync(path).size }
          : null
      }
      if (request['kind'] !== 'notebook-asset' || Object.keys(request).length !== 3) return null
      if (!isValidObjectId(request['notebookId']) || !isValidObjectId(request['assetId']))
        return null
      const notebook = this.file(request['notebookId'])
      if (
        !notebook ||
        notebook.deleted_at ||
        mimeToSurface(notebook.mime_type, notebook.name) !== 'notebook'
      )
        return null
      const asset = this.db
        .prepare<[string, string], AssetRow>(
          'SELECT * FROM notebook_assets WHERE notebook_id = ? AND asset_id = ?'
        )
        .get(request['notebookId'], request['assetId'])
      if (!asset) return null
      const path = this.blobs.resolve(asset.blob_sha256)
      return path
        ? { path, contentType: asset.content_type, sizeBytes: lstatSync(path).size }
        : null
    } catch {
      return null
    }
  }

  private stamp(): string {
    return this.now().toISOString()
  }

  private trashStamp(): string {
    const last = this.db
      .prepare<[], { stamp: string | null }>(
        `
      SELECT MAX(deleted_at) AS stamp FROM (
        SELECT deleted_at FROM folders WHERE deleted_at IS NOT NULL
        UNION ALL SELECT deleted_at FROM files WHERE deleted_at IS NOT NULL
      )
    `
      )
      .get()?.stamp
    const now = this.now().getTime()
    return new Date(last ? Math.max(now, Date.parse(last) + 1) : now).toISOString()
  }

  private folder(id: string): FolderRow | undefined {
    return this.db.prepare<[string], FolderRow>('SELECT * FROM folders WHERE id = ?').get(id)
  }

  private file(id: string): FileRow | undefined {
    return this.db.prepare<[string], FileRow>('SELECT * FROM files WHERE id = ?').get(id)
  }

  private folders(parentId?: string | null): FolderRow[] {
    return parentId === undefined
      ? this.db.prepare<[], FolderRow>('SELECT * FROM folders ORDER BY id').all()
      : this.db
          .prepare<[string], FolderRow>('SELECT * FROM folders WHERE parent_key = ? ORDER BY id')
          .all(parentId ?? 'root')
  }

  private files(folderId?: string | null): FileRow[] {
    return folderId === undefined
      ? this.db.prepare<[], FileRow>('SELECT * FROM files ORDER BY id').all()
      : this.db
          .prepare<[string], FileRow>('SELECT * FROM files WHERE folder_key = ? ORDER BY id')
          .all(folderId ?? 'root')
  }

  private requireParent(id: string | null): void {
    if (id) {
      const folder = this.folder(id)
      if (!folder || folder.deleted_at)
        throw new DriveStoreError('parent-missing', 'parent folder not found')
    }
  }

  private writeFolder(row: FolderRow): void {
    this.db
      .prepare(
        `
      INSERT INTO folders(id, parent_id, parent_key, name, name_lower, created_at, updated_at, sort_order, deleted_at)
      VALUES (@id, @parent_id, @parent_key, @name, @name_lower, @created_at, @updated_at, @sort_order, @deleted_at)
      ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, parent_key=excluded.parent_key,
        name=excluded.name, name_lower=excluded.name_lower, updated_at=excluded.updated_at,
        sort_order=excluded.sort_order, deleted_at=excluded.deleted_at
    `
      )
      .run(row)
  }

  private writeFile(row: FileRow): void {
    this.db
      .prepare(
        `
      INSERT INTO files(id, folder_id, folder_key, name, name_lower, mime_type, size_bytes, blob_sha256,
        inline_content, preview, search_text, revision, content_revision, created_at, updated_at, sort_order, deleted_at)
      VALUES (@id, @folder_id, @folder_key, @name, @name_lower, @mime_type, @size_bytes, @blob_sha256,
        @inline_content, @preview, @search_text, @revision, @content_revision, @created_at, @updated_at, @sort_order, @deleted_at)
      ON CONFLICT(id) DO UPDATE SET folder_id=excluded.folder_id, folder_key=excluded.folder_key,
        name=excluded.name, name_lower=excluded.name_lower, mime_type=excluded.mime_type,
        size_bytes=excluded.size_bytes, blob_sha256=excluded.blob_sha256, inline_content=excluded.inline_content,
        preview=excluded.preview, search_text=excluded.search_text, revision=excluded.revision,
        content_revision=excluded.content_revision, updated_at=excluded.updated_at,
        sort_order=excluded.sort_order, deleted_at=excluded.deleted_at
    `
      )
      .run(row)
  }

  private nextOrder(kind: 'folders' | 'files', parentId: string | null): number | null {
    const siblings = kind === 'folders' ? this.folders(parentId) : this.files(parentId)
    return nextOrderFor(siblings.filter((row) => !row.deleted_at).map(orderable)) ?? null
  }

  private uniqueFileName(folderId: string | null, base: string, extension: string): string {
    const pattern = new RegExp(
      `^${escapeRegex(base)}( \\((\\d+)\\))?${escapeRegex(extension)}$`,
      'i'
    )
    const matching = this.files(folderId).filter((row) => pattern.test(row.name))
    if (matching.length === 0) return `${base}${extension}`
    const used = new Set(
      matching.map((row) => {
        const match = pattern.exec(row.name)
        return match?.[2] ? Number(match[2]) : 0
      })
    )
    for (let n = 1; n < 1000; n += 1) {
      if (!used.has(n)) return `${base} (${String(n)})${extension}`
    }
    return `${base} (${String(this.now().getTime())})${extension}`
  }

  private breadcrumb(id: string): DriveFolder[] {
    const crumbs: DriveFolder[] = []
    const seen = new Set<string>()
    let cursor: string | null = id === 'root' ? null : id
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      const row = this.folder(cursor)
      if (!row) break
      crumbs.unshift(toFolderWire(row))
      cursor = row.parent_id
    }
    return [{ ...ROOT_FOLDER }, ...crumbs]
  }

  private subtree(id: string, include: (row: FolderRow) => boolean): FolderRow[] {
    const result: FolderRow[] = []
    const queue = [id]
    const seen = new Set<string>()
    for (const next of queue) {
      if (!next || seen.has(next)) continue
      seen.add(next)
      const row = this.folder(next)
      if (!row || !include(row)) continue
      result.push(row)
      queue.push(
        ...this.folders(next)
          .filter(include)
          .map((child) => child.id)
      )
    }
    return result
  }

  private importBlob(staged: StagedBlob, mutation: Mutation): ReturnType<DriveBlobs['ingest']> {
    const imported = this.blobs.ingest(staged)
    mutation.afterCommit.push(() => {
      imported.commit()
    })
    mutation.afterRollback.push(() => {
      imported.rollback((sha) => this.isReferenced(sha))
    })
    return imported
  }

  private isReferenced(sha256: string): boolean {
    return Boolean(
      this.db
        .prepare<[string, string, string], { present: number }>(
          `
      SELECT 1 AS present FROM files WHERE blob_sha256 = ?
      UNION ALL SELECT 1 AS present FROM file_versions WHERE blob_sha256 = ?
      UNION ALL SELECT 1 AS present FROM notebook_assets WHERE blob_sha256 = ? LIMIT 1
    `
        )
        .get(sha256, sha256, sha256)
    )
  }

  private collectBlobs(hashes: Iterable<string | null>, mutation: Mutation): void {
    const candidates = new Set([...hashes].filter((sha): sha is string => sha !== null))
    mutation.afterCommit.push(() => {
      for (const sha256 of candidates) {
        if (!this.isReferenced(sha256)) this.blobs.remove(sha256)
      }
    })
  }

  private fileBlobs(id: string): string[] {
    return this.db
      .prepare<[string, string, string], { blob_sha256: string }>(
        `
      SELECT blob_sha256 FROM files WHERE id = ? AND blob_sha256 IS NOT NULL
      UNION SELECT blob_sha256 FROM file_versions WHERE file_id = ? AND blob_sha256 IS NOT NULL
      UNION SELECT blob_sha256 FROM notebook_assets WHERE notebook_id = ?
    `
      )
      .all(id, id, id)
      .map((row) => row.blob_sha256)
  }

  private collectPendingAssets(notebookId: string, mutation: Mutation): void {
    const pending = this.db
      .prepare<[string], AssetRow>(
        'SELECT * FROM notebook_assets WHERE notebook_id = ? AND pending_delete = 1'
      )
      .all(notebookId)
    if (pending.length === 0) return
    const contents = this.db
      .prepare<[string, string], { inline_content: string }>(
        `
      SELECT inline_content FROM files WHERE id = ? AND inline_content IS NOT NULL
      UNION ALL SELECT inline_content FROM file_versions WHERE file_id = ? AND inline_content IS NOT NULL
    `
      )
      .iterate(notebookId, notebookId)
    const referenced = new Set<string>()
    for (const row of contents) {
      const content: unknown = JSON.parse(row.inline_content)
      for (const tab of walkNotebookTabs(content, Number.MAX_SAFE_INTEGER)) {
        if (tab.type !== 'pdf' && tab.type !== 'image') continue
        if (!isRecord(tab.content)) continue
        const assetId = tab.content['assetId']
        if (typeof assetId === 'string') referenced.add(assetId)
      }
    }
    const removed: string[] = []
    for (const asset of pending) {
      if (referenced.has(asset.asset_id)) continue
      this.db
        .prepare('DELETE FROM notebook_assets WHERE notebook_id = ? AND asset_id = ?')
        .run(notebookId, asset.asset_id)
      removed.push(asset.blob_sha256)
    }
    this.collectBlobs(removed, mutation)
  }

  private snapshot(file: FileRow, actor: DriveActor, stamp: string, mutation: Mutation): void {
    const before = this.fileBlobs(file.id)
    this.db
      .prepare(
        `
      INSERT OR IGNORE INTO file_versions(file_id, content_revision, inline_content, blob_sha256,
        size_bytes, written_by, agent_id, conversation_id, saved_at)
      VALUES (@file_id, @content_revision, @inline_content, @blob_sha256,
        @size_bytes, @written_by, @agent_id, @conversation_id, @saved_at)
    `
      )
      .run({
        file_id: file.id,
        content_revision: file.content_revision,
        inline_content: file.inline_content,
        blob_sha256: file.blob_sha256,
        size_bytes: file.size_bytes,
        written_by: actor.kind,
        agent_id: actor.kind === 'agent' ? actor.agentId : null,
        conversation_id: actor.kind === 'agent' ? actor.conversationId : null,
        saved_at: stamp,
      })
    this.db
      .prepare(
        `
      DELETE FROM file_versions WHERE file_id = ? AND version_id NOT IN (
        SELECT version_id FROM file_versions WHERE file_id = ? ORDER BY version_id DESC LIMIT 20
      )
    `
      )
      .run(file.id, file.id)
    this.collectBlobs(before, mutation)
  }

  private checkRevision(file: FileRow, revision: number | undefined): void {
    if (revision !== undefined && file.content_revision !== revision) {
      throw new DriveStoreError('stale-revision', 'stale-revision', toFileFullWire(file))
    }
  }

  private replaceContent(
    file: FileRow,
    patch: DriveArgs<'updateFile'>['patch'],
    actor: DriveActor,
    mutation: Mutation
  ): DriveFileFull {
    const name = patch.name === undefined ? file.name : sanitizeName(patch.name)
    let inline = file.inline_content
    if (patch.inlineContent !== undefined) {
      inline =
        patch.inlineContent === null && mimeToSurface(file.mime_type, name) !== 'json'
          ? null
          : JSON.stringify(patch.inlineContent)
    }
    const contentChanged = inline !== file.inline_content
    if (!contentChanged && name === file.name) return toFileFullWire(file)
    const stamp = this.stamp()
    if (contentChanged && actor.kind === 'agent') this.snapshot(file, actor, stamp, mutation)
    const next = projectFile({
      ...file,
      name,
      name_lower: name.toLowerCase(),
      inline_content: inline,
      updated_at: stamp,
      revision: file.revision + 1,
      content_revision: file.content_revision + (contentChanged ? 1 : 0),
    })
    this.writeFile(next)
    this.collectPendingAssets(file.id, mutation)
    mutation.events.push({
      type: 'drive.file.updated',
      data: { ...toFileWire(next), contentChanged },
    })
    return toFileFullWire(next)
  }

  private createHandlers(): DriveHandlers {
    return {
      listAllFolders: () =>
        this.folders()
          .filter((row) => !row.deleted_at)
          .map(orderable)
          .sort(byName)
          .map(toFolderWire),
      listChildren: ({ folderId, withCounts }) => {
        const root = folderId === 'root' ? undefined : this.folder(folderId)
        if (folderId !== 'root' && (!root || root.deleted_at)) return null
        const parentId = folderId === 'root' ? null : folderId
        const folders = this.folders(parentId)
          .filter((row) => !row.deleted_at)
          .map(orderable)
          .sort(byOrderThenName)
          .map(toFolderWire)
        if (withCounts) {
          for (const folder of folders) {
            folder.childCount =
              this.folders(folder.id).filter((row) => !row.deleted_at).length +
              this.files(folder.id).filter((row) => !row.deleted_at).length
          }
        }
        return {
          folder: root ? toFolderWire(root) : { ...ROOT_FOLDER },
          breadcrumb: this.breadcrumb(folderId),
          folders,
          files: this.files(parentId)
            .filter((row) => !row.deleted_at)
            .map(orderable)
            .sort(byOrderThenName)
            .map(toFileWire),
        }
      },
      getFile: ({ id }) => {
        const file = this.file(id)
        return file && !file.deleted_at ? toFileFullWire(file) : null
      },
      listTrash: () => ({
        folders: this.folders()
          .filter((row) => row.deleted_at)
          .sort((a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? ''))
          .map(toFolderWire),
        files: this.files()
          .filter((row) => row.deleted_at)
          .sort((a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? ''))
          .map(toFileWire),
      }),
      search: ({ q, limit = 50 }) => {
        const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
        if (tokens.length === 0) return { folders: [], files: [] }
        const cap = Math.max(1, Math.min(Math.trunc(limit), 200))
        const byUpdated = <T extends { updated_at: string }>(a: T, b: T): number =>
          b.updated_at.localeCompare(a.updated_at)
        return {
          folders: this.folders()
            .filter(
              (row) => !row.deleted_at && tokens.every((token) => row.name_lower.includes(token))
            )
            .sort(byUpdated)
            .slice(0, cap)
            .map(toFolderWire),
          files: this.files()
            .filter(
              (row) =>
                !row.deleted_at &&
                tokens.every(
                  (token) => row.name_lower.includes(token) || row.search_text.includes(token)
                )
            )
            .sort(byUpdated)
            .slice(0, cap)
            .map((row) => {
              const snippet = extractSnippet(row.search_text, tokens)
              return { ...toFileWire(row), ...(snippet !== undefined ? { snippet } : {}) }
            }),
        }
      },
      getDriveStats: () => {
        const files = this.files().filter((row) => !row.deleted_at)
        return {
          totalFiles: files.length,
          totalFolders: this.folders().filter((row) => !row.deleted_at).length,
          totalSizeBytes: files.reduce((sum, row) => sum + row.size_bytes, 0),
        }
      },
      recentFiles: ({ limit = 20 }) =>
        this.files()
          .filter((row) => !row.deleted_at)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id))
          .slice(0, Math.max(1, Math.min(Math.trunc(limit), 100)))
          .map(toFileWire),
      createFolder: ({ parentId: rawParent, name: rawName }, _actor, mutation) => {
        const parentId = parseFolderRef(rawParent)
        this.requireParent(parentId)
        const name = sanitizeName(rawName)
        const stamp = this.stamp()
        const row: FolderRow = {
          id: newId(),
          parent_id: parentId,
          parent_key: parentId ?? 'root',
          name,
          name_lower: name.toLowerCase(),
          created_at: stamp,
          updated_at: stamp,
          sort_order: this.nextOrder('folders', parentId),
          deleted_at: null,
        }
        this.writeFolder(row)
        const folder = toFolderWire(row)
        mutation.events.push({ type: 'drive.folder.created', data: folder })
        return folder
      },
      updateFolder: ({ id, patch }, _actor, mutation) => {
        const name = patch.name === undefined ? undefined : sanitizeName(patch.name)
        const parentId = patch.parentId === undefined ? undefined : parseFolderRef(patch.parentId)
        if (parentId === id) throw new DriveStoreError('cycle', 'cannot move a folder into itself')
        const file = this.folder(id)
        if (!file || file.deleted_at) return null
        if (parentId !== undefined) {
          this.requireParent(parentId)
          const seen = new Set<string>()
          let cursor = parentId
          while (cursor) {
            if (cursor === id || seen.has(cursor))
              throw new DriveStoreError('cycle', 'move would create a folder cycle')
            seen.add(cursor)
            cursor = this.folder(cursor)?.parent_id ?? null
          }
        }
        const next: FolderRow = {
          ...file,
          name: name ?? file.name,
          name_lower: name === undefined ? file.name_lower : name.toLowerCase(),
          parent_id: parentId === undefined ? file.parent_id : parentId,
          parent_key: parentId === undefined ? file.parent_key : (parentId ?? 'root'),
          updated_at: this.stamp(),
        }
        this.writeFolder(next)
        const folder = toFolderWire(next)
        mutation.events.push({ type: 'drive.folder.updated', data: folder })
        return folder
      },
      deleteFolder: ({ id }, _actor, mutation) => {
        const folders = this.subtree(id, (row) => !row.deleted_at)
        if (folders.length === 0) return null
        const files = folders.flatMap((folder) =>
          this.files(folder.id).filter((row) => !row.deleted_at)
        )
        const stamp = this.trashStamp()
        for (const folder of folders) {
          this.writeFolder({ ...folder, deleted_at: stamp, updated_at: stamp })
          mutation.events.push({ type: 'drive.folder.deleted', data: { id: folder.id } })
        }
        for (const file of files) {
          this.writeFile({ ...file, deleted_at: stamp, updated_at: stamp })
          mutation.events.push({ type: 'drive.file.deleted', data: { id: file.id } })
        }
        return { deletedFolders: folders.length, deletedFiles: files.length }
      },
      restoreFolder: ({ id }, _actor, mutation) => {
        const root = this.folder(id)
        if (!root?.deleted_at) return null
        const folders = this.subtree(id, (row) => row.deleted_at === root.deleted_at)
        const parent = root.parent_id ? this.folder(root.parent_id) : undefined
        const movedToRoot = root.parent_id !== null && parent?.deleted_at !== null
        const stamp = this.stamp()
        let restoredFiles = 0
        let result = toFolderWire(root)
        for (const folder of folders) {
          const next: FolderRow = {
            ...folder,
            deleted_at: null,
            updated_at: stamp,
            ...(folder.id === id && movedToRoot ? { parent_id: null, parent_key: 'root' } : {}),
          }
          this.writeFolder(next)
          const wire = toFolderWire(next)
          if (folder.id === id) result = wire
          mutation.events.push({
            type: folder.id === id ? 'drive.folder.created' : 'drive.folder.updated',
            data: wire,
          })
          for (const file of this.files(folder.id)) {
            if (file.deleted_at !== root.deleted_at) continue
            const restored = { ...file, deleted_at: null, updated_at: stamp }
            this.writeFile(restored)
            restoredFiles += 1
            mutation.events.push({ type: 'drive.file.created', data: toFileWire(restored) })
          }
        }
        return { folder: result, restoredFolders: folders.length, restoredFiles, movedToRoot }
      },
      purgeFolder: ({ id }, _actor, mutation) => {
        if (!this.folder(id)?.deleted_at) return null
        const folders = this.subtree(id, (row) => row.deleted_at !== null)
        const files = folders.flatMap((folder) =>
          this.files(folder.id).filter((row) => row.deleted_at)
        )
        this.collectBlobs(
          files.flatMap((file) => this.fileBlobs(file.id)),
          mutation
        )
        for (const file of files) {
          this.db.prepare('DELETE FROM files WHERE id = ?').run(file.id)
          mutation.events.push({ type: 'drive.file.deleted', data: { id: file.id } })
        }
        for (const folder of folders) {
          this.db.prepare('DELETE FROM folders WHERE id = ?').run(folder.id)
          mutation.events.push({ type: 'drive.folder.deleted', data: { id: folder.id } })
        }
        return { deletedFolders: folders.length, deletedFiles: files.length }
      },
      reorderSibling: ({ kind, parentId: rawParent, id, targetId, position }, _actor, mutation) => {
        if (id === targetId) return null
        const parentId = parseFolderRef(rawParent)
        const rows = (kind === 'folders' ? this.folders(parentId) : this.files(parentId))
          .filter((row) => !row.deleted_at)
          .map(orderable)
          .sort(byOrderThenName)
        const orders = planReorder(
          rows.map((row) => row.id),
          id,
          targetId,
          position
        )
        for (const row of rows) {
          const order = orders.get(row.id)
          if (order === undefined || order === row.sort_order) continue
          this.db.prepare(`UPDATE ${kind} SET sort_order = ? WHERE id = ?`).run(order, row.id)
          if (kind === 'folders') {
            const folder = this.folder(row.id)
            if (folder)
              mutation.events.push({ type: 'drive.folder.updated', data: toFolderWire(folder) })
          } else {
            const file = this.file(row.id)
            if (file)
              mutation.events.push({
                type: 'drive.file.updated',
                data: { ...toFileWire(file), contentChanged: false },
              })
          }
        }
        return null
      },
      createEditableFile: ({ folderId: rawFolder, name: rawName, kind }, _actor, mutation) => {
        const folderId = parseFolderRef(rawFolder)
        this.requireParent(folderId)
        const spec = KIND_SPECS[kind]
        const name = sanitizeName(rawName)
        const base =
          spec.ext && name.toLowerCase().endsWith(spec.ext) ? name.slice(0, -spec.ext.length) : name
        const finalName = this.uniqueFileName(folderId, base, spec.ext)
        const stamp = this.stamp()
        const row = projectFile({
          id: newId(),
          folder_id: folderId,
          folder_key: folderId ?? 'root',
          name: finalName,
          name_lower: finalName.toLowerCase(),
          mime_type: spec.mime,
          size_bytes: 0,
          blob_sha256: null,
          inline_content: JSON.stringify(spec.emptyContent),
          preview: null,
          search_text: '',
          revision: 1,
          content_revision: 1,
          created_at: stamp,
          updated_at: stamp,
          sort_order: this.nextOrder('files', folderId),
          deleted_at: null,
        })
        this.writeFile(row)
        mutation.events.push({ type: 'drive.file.created', data: toFileWire(row) })
        return toFileFullWire(row)
      },
      updateFile: ({ id, patch, ifMatchContentRevision }, actor, mutation) => {
        const file = this.file(id)
        if (!file || file.deleted_at) return null
        this.checkRevision(file, ifMatchContentRevision)
        return this.replaceContent(file, patch, actor, mutation)
      },
      adoptConvertedContent: ({ id, inlineContent, ifMatchContentRevision }, actor, mutation) => {
        const file = this.file(id)
        if (!file || file.deleted_at) return null
        if (file.inline_content !== null) return toFileFullWire(file)
        this.checkRevision(file, ifMatchContentRevision)
        return this.replaceContent(file, { inlineContent }, actor, mutation)
      },
      moveFile: ({ id, folderId: rawFolder }, _actor, mutation) => {
        const folderId = parseFolderRef(rawFolder)
        this.requireParent(folderId)
        const file = this.file(id)
        if (!file || file.deleted_at) return null
        const next = {
          ...file,
          folder_id: folderId,
          folder_key: folderId ?? 'root',
          updated_at: this.stamp(),
        }
        this.writeFile(next)
        const wire = toFileWire(next)
        mutation.events.push({ type: 'drive.file.moved', data: wire })
        return wire
      },
      deleteFile: ({ id }, _actor, mutation) => {
        const file = this.file(id)
        if (!file || file.deleted_at) return false
        const stamp = this.trashStamp()
        this.writeFile({
          ...file,
          deleted_at: stamp,
          updated_at: stamp,
          revision: file.revision + 1,
        })
        mutation.events.push({ type: 'drive.file.deleted', data: { id } })
        return true
      },
      restoreFile: ({ id }, _actor, mutation) => {
        const file = this.file(id)
        if (!file?.deleted_at) return null
        const parent = file.folder_id ? this.folder(file.folder_id) : undefined
        const movedToRoot = file.folder_id !== null && parent?.deleted_at !== null
        const next: FileRow = {
          ...file,
          deleted_at: null,
          updated_at: this.stamp(),
          ...(movedToRoot ? { folder_id: null, folder_key: 'root' } : {}),
        }
        this.writeFile(next)
        const wire = toFileWire(next)
        mutation.events.push({ type: 'drive.file.created', data: wire })
        return { file: wire, movedToRoot }
      },
      purgeFile: ({ id }, _actor, mutation) => {
        if (!this.file(id)) return false
        this.collectBlobs(this.fileBlobs(id), mutation)
        this.db.prepare('DELETE FROM files WHERE id = ?').run(id)
        mutation.events.push({ type: 'drive.file.deleted', data: { id } })
        return true
      },
      finalizeUpload: (
        { folderId: rawFolder, name: rawName, mimeType, staged },
        _actor,
        mutation
      ) => {
        const folderId = parseFolderRef(rawFolder)
        this.requireParent(folderId)
        const sanitized = sanitizeName(rawName)
        const dot = sanitized.lastIndexOf('.')
        const extension = dot > 0 ? sanitized.slice(dot) : ''
        const base = extension ? sanitized.slice(0, -extension.length) : sanitized
        const name = this.uniqueFileName(folderId, base, extension)
        const imported = this.importBlob(staged, mutation)
        const stamp = this.stamp()
        const row = projectFile({
          id: newId(),
          folder_id: folderId,
          folder_key: folderId ?? 'root',
          name,
          name_lower: name.toLowerCase(),
          mime_type: mimeType || 'application/octet-stream',
          size_bytes: imported.sizeBytes,
          blob_sha256: imported.sha256,
          inline_content: null,
          preview: null,
          search_text: '',
          revision: 1,
          content_revision: 1,
          created_at: stamp,
          updated_at: stamp,
          sort_order: this.nextOrder('files', folderId),
          deleted_at: null,
        })
        this.writeFile(row)
        const wire = toFileWire(row)
        mutation.events.push({ type: 'drive.file.created', data: wire })
        return wire
      },
      storeNotebookAsset: ({ notebookId, staged }, _actor, mutation) => {
        const notebook = this.file(notebookId)
        if (!notebook || notebook.deleted_at)
          throw new DriveStoreError('not-found', 'notebook not found')
        if (mimeToSurface(notebook.mime_type, notebook.name) !== 'notebook') {
          throw new DriveStoreError('not-a-notebook', 'target file is not a notebook')
        }
        const imported = this.importBlob(staged, mutation)
        const assetId = newId()
        this.db
          .prepare(
            `
          INSERT INTO notebook_assets(notebook_id, asset_id, blob_sha256, size_bytes, content_type)
          VALUES (?, ?, ?, ?, ?)
        `
          )
          .run(notebookId, assetId, imported.sha256, imported.sizeBytes, imported.contentType)
        return { assetId, sizeBytes: imported.sizeBytes }
      },
      deleteNotebookAsset: ({ notebookId, assetId }, _actor, mutation) => {
        const asset = this.db
          .prepare<[string, string], AssetRow>(
            'SELECT * FROM notebook_assets WHERE notebook_id = ? AND asset_id = ?'
          )
          .get(notebookId, assetId)
        if (!asset || asset.pending_delete === 1) return false
        this.db
          .prepare(
            'UPDATE notebook_assets SET pending_delete = 1 WHERE notebook_id = ? AND asset_id = ?'
          )
          .run(notebookId, assetId)
        this.collectPendingAssets(notebookId, mutation)
        return true
      },
      listFileVersions: ({ id }) =>
        this.db
          .prepare<[string], VersionRow>(
            'SELECT * FROM file_versions WHERE file_id = ? ORDER BY version_id DESC'
          )
          .all(id)
          .map((row): DriveFileVersion => ({
            contentRevision: row.content_revision,
            writtenBy: row.written_by,
            agentId: row.agent_id,
            conversationId: row.conversation_id,
            savedAt: row.saved_at,
            sizeBytes: row.size_bytes,
          })),
      restoreFileVersion: ({ id, contentRevision, ifMatchContentRevision }, actor, mutation) => {
        const file = this.file(id)
        if (!file || file.deleted_at) return null
        this.checkRevision(file, ifMatchContentRevision)
        const version = this.db
          .prepare<[string, number], VersionRow>(
            'SELECT * FROM file_versions WHERE file_id = ? AND content_revision = ?'
          )
          .get(id, contentRevision)
        if (!version) throw new DriveStoreError('not-found', 'file version not found')
        const stamp = this.stamp()
        this.snapshot(file, actor, stamp, mutation)
        const contentChanged =
          version.inline_content !== file.inline_content || version.blob_sha256 !== file.blob_sha256
        if (!contentChanged) {
          this.collectPendingAssets(id, mutation)
          return toFileFullWire(file)
        }
        const next = projectFile({
          ...file,
          inline_content: version.inline_content,
          blob_sha256: version.blob_sha256,
          size_bytes: version.size_bytes,
          updated_at: stamp,
          revision: file.revision + 1,
          content_revision: file.content_revision + 1,
        })
        this.writeFile(next)
        this.collectPendingAssets(id, mutation)
        this.collectBlobs([file.blob_sha256], mutation)
        mutation.events.push({
          type: 'drive.file.updated',
          data: { ...toFileWire(next), contentChanged: true },
        })
        return toFileFullWire(next)
      },
    }
  }
}

export const openDriveStore = (options: DriveStoreOptions): DriveStore =>
  new SqliteDriveStore(options)
