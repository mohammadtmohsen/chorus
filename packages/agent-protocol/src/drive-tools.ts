import { z } from 'zod'
import { mimeToSurface } from '@chorus/drive-protocol'
import type { DriveArgs, DriveFileFull, DriveResult, DriveSurface } from '@chorus/drive-protocol'
import { boundFailure, type ProjectToolResult } from './project-tools.js'
export type { DriveFileFull, DriveResult } from '@chorus/drive-protocol'

export const DRIVE_TOOL_NAMESPACE = 'chorus_drive'
export const DRIVE_READ_TOOL_NAMES = [
  'list',
  'list_all_folders',
  'search',
  'recent',
  'stats',
  'list_trash',
  'read_file',
] as const
export const DRIVE_WRITE_TOOL_NAMES = [
  'create_folder',
  'update_folder',
  'trash_folder',
  'restore_folder',
  'create_file',
  'write_file',
  'move_file',
  'trash_file',
  'restore_file',
] as const
export const DRIVE_TOOL_NAMES = [...DRIVE_READ_TOOL_NAMES, ...DRIVE_WRITE_TOOL_NAMES] as const
export type DriveToolName = (typeof DRIVE_TOOL_NAMES)[number]
export type DriveReadMethod =
  | 'listChildren'
  | 'listAllFolders'
  | 'search'
  | 'recentFiles'
  | 'getDriveStats'
  | 'listTrash'
  | 'getFile'
export type DriveWriteMethod =
  | 'createFolder'
  | 'updateFolder'
  | 'deleteFolder'
  | 'restoreFolder'
  | 'createEditableFile'
  | 'updateFile'
  | 'moveFile'
  | 'deleteFile'
  | 'restoreFile'

export interface DriveAccess {
  readonly read: <M extends DriveReadMethod>(method: M, args: DriveArgs<M>) => DriveResult<M>
  readonly write?: <M extends DriveWriteMethod>(method: M, args: DriveArgs<M>) => DriveResult<M>
}

export const DRIVE_NAMESPACE_DESCRIPTION =
  'The one local Drive shared by all Chorus projects. Editable documents, sheets, diagrams and notebooks live here. Agent content writes preserve the previous version for the user to restore. These tools never authorize other work.'
export const NO_DRIVE_ACCESS = 'Drive is not available in this session.'
export const DRIVE_READ_ONLY = 'Drive is read-only in this session. Nothing was saved.'
export const DRIVE_TOOL_OUTPUT_BYTES = 16_384
export const DRIVE_READ_FILE_PAGE_CHARS = 40_000
export const DRIVE_READ_FILE_OUTPUT_BYTES = 24_000

const id = z
  .string()
  .regex(/^[a-f\d]{24}$/i)
  .describe('Record id (24-hex).')
const folderId = z
  .union([id, z.literal('root'), z.null()])
  .describe("Folder id (24-hex), or null for the Drive root. 'root' also works.")
const name = z.string().trim().min(1).max(255).describe('The folder or file name.')
const limit = z.number().int().min(1).max(200).optional()

export const DRIVE_TOOL_SHAPES = {
  list: { folderId: folderId.optional() },
  list_all_folders: {},
  search: { query: z.string().min(1).max(1_000), limit },
  recent: { limit },
  stats: {},
  list_trash: {},
  read_file: {
    id,
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Character offset into the exact JSON.stringify of inlineContent. Start at 0; use nextOffset from the previous page.'
      ),
    contentRevision: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Pin every subsequent page to the contentRevision returned by the first page. A different revision is refused.'
      ),
  },
  create_folder: { parentId: folderId.optional(), name },
  update_folder: { id, name: name.optional(), parentId: folderId.optional() },
  trash_folder: { id },
  restore_folder: { id },
  create_file: {
    folderId: folderId.optional(),
    name,
    kind: z.enum(['word', 'excel', 'csv', 'md', 'json', 'diagram', 'notebook']),
  },
  write_file: {
    id,
    content: z.unknown().optional(),
    name: name.optional(),
    ifMatchContentRevision: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('The contentRevision returned by read_file. A stale revision saves nothing.'),
  },
  move_file: { id, folderId: folderId.optional() },
  trash_file: { id },
  restore_file: { id },
} as const

export const DRIVE_TOOL_DESCRIPTIONS: Readonly<Record<DriveToolName, string>> = {
  list: 'List the folders and files directly inside one folder. Defaults to the Drive root.',
  list_all_folders:
    'Every live folder in the Drive, flat and name-sorted. Use list_trash for trashed folders.',
  search:
    'Search folder and file names, and document contents, for a term. Uploaded binaries are not indexed. Defaults to 50 results.',
  recent: 'Most recently updated files, newest first. Defaults to 20 results.',
  stats: 'Total size, file count and folder count for the Drive.',
  list_trash: 'Folders and files currently in the trash, most recently deleted first.',
  read_file:
    'Read file metadata and lossless pages of editable content. Start with offset 0. Each page returns contentRevision, totalChars, offset, nextOffset and content, a raw slice of JSON.stringify(inlineContent), at most 40,000 characters and smaller to fit the response byte budget. Repeat with nextOffset and the same contentRevision until nextOffset is null. Concatenate the content strings in offset order, then JSON.parse to recover the complete value, including data URL images. A stale revision is refused; restart at offset 0. Uploaded binaries return metadata and empty content; blob bytes are not exposed.',
  create_folder: 'Create a folder.',
  update_folder: 'Rename a folder, move it, or both.',
  trash_folder: 'Move a folder and everything inside it to the trash. Reversible.',
  restore_folder:
    'Restore a trashed folder. Only descendants trashed in the same operation come back.',
  create_file: 'Create an empty editable file. The extension is added automatically for the kind.',
  write_file: [
    "Replace a file's complete content, rename it, or both. First read every read_file page at one contentRevision, concatenate the content strings, then JSON.parse and edit the complete value. Send that whole value as content; never replace a file with just one page. Pass the contentRevision you read as ifMatchContentRevision to refuse stale saves. The previous content is kept for the user to restore.",
    'md is a string, json the parsed JSON value, excel/csv a Univer workbook snapshot with sheets, word a TipTap doc or the editor wrapper {json: TipTap doc, html?: string}, notebook a v: 1 tab tree, diagram a full Excalidraw scene.',
    'For a diagram, send { type: "excalidraw", version: 2, elements: [...], appState: {}, files: {} }. Every element needs the complete Excalidraw contract: id, type, x, y, width, height, angle, index, seed, version, versionNonce, isDeleted, groupIds, frameId, boundElements, updated, link, locked, opacity, strokeColor, backgroundColor, fillStyle, strokeWidth, strokeStyle, roughness, roundness.',
    'Text adds text, originalText, fontSize, fontFamily, textAlign, verticalAlign, lineHeight, containerId, autoResize. Arrow and line add points (at least two finite [x, y] pairs), lastCommittedPoint, startBinding, endBinding, startArrowhead, endArrowhead. An elbowed arrow also needs fixedSegments, startIsSpecial and endIsSpecial; null is accepted. Seeds, originalText, lastCommittedPoint and elbow fields are normalized when omitted, and element versions advance.',
    'Every containerId, frameId, boundElements id and binding elementId must name a live element in the same scene. Invalid scenes are rejected before anything is written.',
  ].join('\n'),
  move_file: 'Move a file to another folder. Defaults to the Drive root.',
  trash_file: 'Move a file to the trash. Reversible.',
  restore_file:
    'Restore a trashed file. It returns to the root if its folder is gone or still trashed.',
}

const ARGUMENTS = Object.fromEntries(
  DRIVE_TOOL_NAMES.map((tool) => [tool, z.object(DRIVE_TOOL_SHAPES[tool]).strict()])
) as { [K in DriveToolName]: z.ZodObject<(typeof DRIVE_TOOL_SHAPES)[K]> }

const inputSchema = (tool: DriveToolName): Readonly<Record<string, unknown>> => ({
  ...z.toJSONSchema(ARGUMENTS[tool]),
})

export const DRIVE_TOOL_INPUT_SCHEMAS = {
  list: inputSchema('list'),
  list_all_folders: inputSchema('list_all_folders'),
  search: inputSchema('search'),
  recent: inputSchema('recent'),
  stats: inputSchema('stats'),
  list_trash: inputSchema('list_trash'),
  read_file: inputSchema('read_file'),
  create_folder: inputSchema('create_folder'),
  update_folder: inputSchema('update_folder'),
  trash_folder: inputSchema('trash_folder'),
  restore_folder: inputSchema('restore_folder'),
  create_file: inputSchema('create_file'),
  write_file: inputSchema('write_file'),
  move_file: inputSchema('move_file'),
  trash_file: inputSchema('trash_file'),
  restore_file: inputSchema('restore_file'),
} satisfies Readonly<Record<DriveToolName, Readonly<Record<string, unknown>>>>

export const isDriveTool = (tool: string): tool is DriveToolName =>
  (DRIVE_TOOL_NAMES as readonly string[]).includes(tool)

export const driveToolNames = (access: DriveAccess): readonly DriveToolName[] =>
  access.write === undefined ? DRIVE_READ_TOOL_NAMES : DRIVE_TOOL_NAMES

export const readOnlyDrive = (access: DriveAccess): DriveAccess => ({ read: access.read })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const failed = (text: string): ProjectToolResult => ({ ok: false, text: boundFailure(text) })

function preview(value: unknown, budget: { left: number }, depth = 0): unknown {
  if (budget.left <= 0 || depth > 12) return '[truncated]'
  budget.left -= 8
  if (typeof value === 'string') {
    if (value.startsWith('data:')) {
      return `[data URL omitted: ${value.slice(5, 85).split(/[;,]/)[0] ?? ''}, ${String(value.length)} characters]`
    }
    const room = Math.max(0, Math.min(budget.left, 4_000))
    const visible = value.slice(0, room).replace(/data:[^\s"'<>)]*/g, '[data URL omitted]')
    budget.left -= visible.length
    return value.length > room
      ? `${visible}… [truncated, ${String(value.length)} characters total]`
      : visible
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value
  if (Array.isArray(value)) {
    const result: unknown[] = []
    let index = 0
    while (index < value.length && index < 80 && budget.left > 0) {
      result.push(preview(value[index], budget, depth + 1))
      index++
    }
    if (index < value.length) result.push(`[truncated: ${String(value.length - index)} more items]`)
    return result
  }
  if (!isRecord(value)) return '[unsupported value]'
  const result: Record<string, unknown> = {}
  let count = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (count >= 80 || budget.left <= 0) {
      result['[truncated]'] = 'More fields omitted'
      break
    }
    const label = key.length > 120 ? `${key.slice(0, 120)}…` : key
    budget.left -= label.length
    Object.defineProperty(result, label, {
      value: preview(value[key], budget, depth + 1),
      enumerable: true,
      configurable: true,
    })
    count++
  }
  return result
}

const utf8Size = (point: string): number => {
  const code = point.codePointAt(0) ?? 0
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
}

export function formatDriveValue(value: unknown): string {
  const text = JSON.stringify(preview(value, { left: 10_000 }), null, 2)
  const marker = '\n… [Drive result truncated]'
  let bytes = 0
  let index = 0
  const room = DRIVE_TOOL_OUTPUT_BYTES - marker.length - 3
  for (const point of text) {
    bytes += utf8Size(point)
    if (bytes > room) return `${text.slice(0, index)}${marker}`
    index += point.length
  }
  return text
}

function resultOf<M extends DriveReadMethod | DriveWriteMethod>(
  result: DriveResult<M>
): ProjectToolResult {
  if (!result.ok) {
    return failed(
      `${result.code}: ${result.message}${result.current === undefined ? '' : `\nCurrent file: ${formatDriveValue(result.current)}`}`
    )
  }
  if (result.value === null || result.value === false)
    return failed('not-found: Drive item not found.')
  return { ok: true, text: formatDriveValue(result.value) }
}

const byteLength = (text: string): number => {
  let bytes = 0
  for (const point of text) bytes += utf8Size(point)
  return bytes
}

function readFile(
  access: DriveAccess,
  args: z.infer<typeof ARGUMENTS.read_file>
): ProjectToolResult {
  const result = access.read('getFile', { id: args.id })
  if (!result.ok || result.value === null) return resultOf(result)
  const file = result.value
  const revision = file.contentRevision
  if (revision === undefined) return failed('internal: File content revision is unavailable.')
  if (args.contentRevision !== undefined && args.contentRevision !== revision)
    return resultOf({
      ok: false,
      code: 'stale-revision',
      message: 'Content changed. Restart read_file at offset 0.',
      current: file,
    })
  const metadata = { ...file }
  delete metadata.inlineContent
  const serialized = file.inlineContent === undefined ? '' : JSON.stringify(file.inlineContent)
  const offset = args.offset ?? 0
  const render = (length: number): string => {
    const content = serialized.slice(offset, offset + length)
    const end = offset + content.length
    return JSON.stringify({
      ...metadata,
      contentRevision: revision,
      totalChars: serialized.length,
      offset,
      nextOffset: end < serialized.length ? end : null,
      content,
    })
  }
  let text = render(0)
  if (byteLength(text) > DRIVE_READ_FILE_OUTPUT_BYTES)
    return failed('internal: File metadata exceeds the read_file response budget.')
  let length = 0
  let low = 1
  let high = Math.min(DRIVE_READ_FILE_PAGE_CHARS, Math.max(0, serialized.length - offset))
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = render(middle)
    if (byteLength(candidate) <= DRIVE_READ_FILE_OUTPUT_BYTES) {
      text = candidate
      length = middle
      low = middle + 1
    } else high = middle - 1
  }
  if (offset < serialized.length && length === 0)
    return failed('internal: File metadata leaves no room for a content page.')
  return { ok: true, text }
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const pointPair = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 2 && finite(value[0]) && finite(value[1])
const ELEMENT_TYPES = new Set([
  'rectangle',
  'diamond',
  'ellipse',
  'text',
  'line',
  'arrow',
  'freedraw',
  'image',
  'frame',
  'magicframe',
  'embeddable',
  'iframe',
])

function validateJson(value: unknown, ancestors = new Set<object>(), depth = 0): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || finite(value))
    return
  if (depth > 128 || (!Array.isArray(value) && !isRecord(value)))
    throw new Error('Content must be finite JSON.')
  if (ancestors.has(value)) throw new Error('Content must not contain cycles.')
  ancestors.add(value)
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue
    if (typeof key !== 'string' || Object.getOwnPropertyDescriptor(value, key)?.get)
      throw new Error('Content must be JSON without getters or symbols.')
    validateJson((value as Record<string, unknown>)[key], ancestors, depth + 1)
  }
  ancestors.delete(value)
}

function normalizeDiagram(content: unknown, previous: unknown): Record<string, unknown> {
  if (
    !isRecord(content) ||
    content['type'] !== 'excalidraw' ||
    content['version'] !== 2 ||
    !Array.isArray(content['elements'])
  ) {
    throw new Error(
      'Diagram content must be an Excalidraw version 2 scene with an elements array. Nothing was written.'
    )
  }
  const elements: Record<string, unknown>[] = []
  const ids = new Set<string>()
  const problems: string[] = []
  for (const value of content['elements']) {
    if (!isRecord(value) || typeof value['id'] !== 'string' || value['id'] === '') {
      throw new Error('Every diagram element needs a non-empty string id. Nothing was written.')
    }
    if (ids.has(value['id']))
      throw new Error(`Duplicate diagram element id '${value['id']}'. Nothing was written.`)
    ids.add(value['id'])
    elements.push(value)
  }
  const liveIds = new Set(
    elements.filter((element) => element['isDeleted'] !== true).map((element) => element['id'])
  )
  const oldElements =
    isRecord(previous) && Array.isArray(previous['elements']) ? previous['elements'] : []
  const old = new Map(oldElements.filter(isRecord).map((element) => [element['id'], element]))
  const nonce = (): number => Math.floor(Math.random() * 2 ** 31)
  const normalized = elements.map((element) => {
    const at = `element '${String(element['id'])}'`
    const requireField = (key: string, valid: boolean): void => {
      if (!valid && problems.length < 20) problems.push(`${at}: invalid or missing ${key}`)
    }
    requireField('type', typeof element['type'] === 'string' && ELEMENT_TYPES.has(element['type']))
    for (const key of ['x', 'y', 'width', 'height', 'angle', 'opacity', 'strokeWidth', 'roughness'])
      requireField(key, finite(element[key]))
    for (const key of ['index', 'strokeColor', 'backgroundColor', 'fillStyle', 'strokeStyle'])
      requireField(key, typeof element[key] === 'string')
    for (const key of ['isDeleted', 'locked']) requireField(key, typeof element[key] === 'boolean')
    requireField(
      'groupIds',
      Array.isArray(element['groupIds']) &&
        element['groupIds'].every((group) => typeof group === 'string')
    )
    requireField('roundness', element['roundness'] === null || isRecord(element['roundness']))
    requireField(
      'boundElements',
      element['boundElements'] === null ||
        (Array.isArray(element['boundElements']) &&
          element['boundElements'].every(
            (bound) =>
              isRecord(bound) &&
              typeof bound['id'] === 'string' &&
              typeof bound['type'] === 'string'
          ))
    )
    for (const key of ['frameId', 'link'])
      requireField(key, element[key] === null || typeof element[key] === 'string')
    const targets: unknown[] = [element['frameId']]
    if (element['type'] === 'text') {
      for (const key of ['text', 'textAlign', 'verticalAlign'])
        requireField(key, typeof element[key] === 'string')
      for (const key of ['fontSize', 'fontFamily', 'lineHeight'])
        requireField(key, finite(element[key]))
      requireField('autoResize', typeof element['autoResize'] === 'boolean')
      requireField(
        'containerId',
        element['containerId'] === null || typeof element['containerId'] === 'string'
      )
      targets.push(element['containerId'])
    }
    if (Array.isArray(element['boundElements']))
      for (const bound of element['boundElements']) if (isRecord(bound)) targets.push(bound['id'])
    if (element['type'] === 'arrow' || element['type'] === 'line') {
      requireField(
        'points',
        Array.isArray(element['points']) &&
          element['points'].length >= 2 &&
          element['points'].every(pointPair)
      )
      for (const key of ['startBinding', 'endBinding']) {
        const binding = element[key]
        requireField(
          key,
          binding === null ||
            (isRecord(binding) &&
              typeof binding['elementId'] === 'string' &&
              finite(binding['focus']) &&
              finite(binding['gap']))
        )
        if (isRecord(binding)) targets.push(binding['elementId'])
      }
      for (const key of ['startArrowhead', 'endArrowhead'])
        requireField(key, element[key] === null || typeof element[key] === 'string')
      if (element['elbowed'] === true)
        requireField(
          'fixedSegments',
          element['fixedSegments'] == null || Array.isArray(element['fixedSegments'])
        )
    }
    if (element['type'] === 'freedraw') {
      requireField(
        'points',
        Array.isArray(element['points']) &&
          element['points'].length > 0 &&
          element['points'].every(pointPair)
      )
      requireField(
        'pressures',
        Array.isArray(element['pressures']) && element['pressures'].every(finite)
      )
      requireField('simulatePressure', typeof element['simulatePressure'] === 'boolean')
    }
    if (element['type'] === 'image') {
      requireField('fileId', element['fileId'] === null || typeof element['fileId'] === 'string')
      requireField('scale', pointPair(element['scale']))
      requireField('status', ['pending', 'saved', 'error'].includes(String(element['status'])))
    }
    if (element['isDeleted'] !== true)
      for (const target of targets)
        if (typeof target === 'string' && !liveIds.has(target) && problems.length < 20)
          problems.push(`${at}: reference '${target}' is not a live element in this scene`)
    const prev = old.get(element['id'])
    const next = { ...element }
    next['seed'] = finite(element['seed'])
      ? element['seed']
      : finite(prev?.['seed'])
        ? prev['seed']
        : nonce()
    next['version'] =
      Math.max(
        finite(element['version']) ? element['version'] : 0,
        finite(prev?.['version']) ? prev['version'] : 0
      ) + 1
    next['versionNonce'] = nonce()
    next['updated'] = Date.now()
    if (element['type'] === 'text' && typeof element['originalText'] !== 'string')
      next['originalText'] = element['text']
    if (element['type'] === 'arrow' || element['type'] === 'line')
      next['lastCommittedPoint'] = element['lastCommittedPoint'] ?? null
    if (element['elbowed'] === true)
      for (const key of ['fixedSegments', 'startIsSpecial', 'endIsSpecial'])
        next[key] = element[key] ?? null
    return next
  })
  if (problems.length > 0)
    throw new Error(`The scene was rejected and nothing was written: ${problems.join('; ')}`)
  if (content['appState'] !== undefined && !isRecord(content['appState']))
    throw new Error('Diagram appState must be an object.')
  if (content['files'] !== undefined && !isRecord(content['files']))
    throw new Error('Diagram files must be an object.')
  return {
    ...content,
    elements: normalized,
    appState: content['appState'] ?? {},
    files: content['files'] ?? {},
  }
}

function normalizeWord(content: unknown, previous: unknown): unknown {
  if (!isRecord(content))
    throw new Error('Word content must be a TipTap doc or a {json: doc, html?: string} wrapper.')
  const wrapped = Object.hasOwn(content, 'json')
  const doc = wrapped ? content['json'] : content
  const old = isRecord(previous) && Object.hasOwn(previous, 'json') ? previous['json'] : previous
  if (!isRecord(doc) || doc['type'] !== 'doc' || !Array.isArray(doc['content']))
    throw new Error('Word content must contain a TipTap doc with a content array.')
  if (wrapped && content['html'] !== undefined && typeof content['html'] !== 'string')
    throw new Error('Word wrapper html must be a string when supplied.')
  const node = (value: unknown, prev: unknown, depth: number): Record<string, unknown> => {
    if (depth > 128 || !isRecord(value) || typeof value['type'] !== 'string')
      throw new Error('Every TipTap node needs a type and a valid content tree.')
    const next = { ...value }
    if (value['content'] !== undefined) {
      if (!Array.isArray(value['content'])) throw new Error('TipTap node content must be an array.')
      const oldContent = isRecord(prev) && Array.isArray(prev['content']) ? prev['content'] : []
      next['content'] = value['content'].map((child: unknown, index: number) =>
        node(child, oldContent[index], depth + 1)
      )
    }
    if (
      value['type'] === 'diagram' &&
      isRecord(value['attrs']) &&
      value['attrs']['scene'] != null
    ) {
      const oldAttrs = isRecord(prev) && isRecord(prev['attrs']) ? prev['attrs'] : {}
      next['attrs'] = {
        ...value['attrs'],
        scene: normalizeDiagram(value['attrs']['scene'], oldAttrs['scene']),
      }
    }
    return next
  }
  const normalized = node(doc, old, 0)
  return wrapped ? { ...content, json: normalized } : normalized
}

function normalizeContent(
  surface: DriveSurface,
  content: unknown,
  previous: unknown,
  depth = 0
): unknown {
  if (depth > 20) throw new Error('Notebook content is nested too deeply.')
  switch (surface) {
    case 'md':
      if (typeof content !== 'string') throw new Error('Markdown content must be a string.')
      return content
    case 'json':
      return content
    case 'diagram':
      return normalizeDiagram(content, previous)
    case 'word':
      return normalizeWord(content, previous)
    case 'excel':
      if (!isRecord(content) || !isRecord(content['sheets']))
        throw new Error('Sheet content must be a Univer workbook snapshot with sheets.')
      return content
    case 'notebook': {
      if (!isRecord(content) || content['v'] !== 1 || !Array.isArray(content['tabs']))
        throw new Error('Notebook content must be a v: 1 tab tree.')
      const seen = new Set<string>()
      const tabs = (values: unknown[], oldValues: unknown, tabDepth: number): unknown[] =>
        values.map((tab) => {
          if (tabDepth > 20) throw new Error('Notebook content is nested too deeply.')
          if (
            !isRecord(tab) ||
            typeof tab['id'] !== 'string' ||
            tab['id'] === '' ||
            typeof tab['title'] !== 'string' ||
            !Object.hasOwn(tab, 'content') ||
            seen.has(tab['id'])
          )
            throw new Error('Notebook tabs need unique ids, a title and content.')
          seen.add(tab['id'])
          const prev: unknown = Array.isArray(oldValues)
            ? oldValues.find((entry: unknown) => isRecord(entry) && entry['id'] === tab['id'])
            : undefined
          const oldTab = isRecord(prev) ? prev : {}
          const type = tab['type']
          const next = { ...tab }
          if (type === 'pdf' || type === 'image') {
            if (
              tab['content'] !== null &&
              (!isRecord(tab['content']) ||
                typeof tab['content']['assetId'] !== 'string' ||
                typeof tab['content']['name'] !== 'string' ||
                !finite(tab['content']['sizeBytes']))
            )
              throw new Error('Notebook binary tabs need an existing asset reference or null.')
          } else if (type !== 'folder') {
            if (
              type !== 'word' &&
              type !== 'excel' &&
              type !== 'diagram' &&
              type !== 'md' &&
              type !== 'json'
            )
              throw new Error('Unknown notebook tab type.')
            next['content'] = normalizeContent(
              type,
              tab['content'],
              oldTab['content'],
              tabDepth + 1
            )
          }
          if (tab['children'] !== undefined) {
            if (!Array.isArray(tab['children']))
              throw new Error('Notebook tab children must be an array.')
            next['children'] = tabs(tab['children'], oldTab['children'], tabDepth + 1)
          }
          return next
        })
      const oldTabs = isRecord(previous) ? previous['tabs'] : []
      const normalized = tabs(content['tabs'], oldTabs, depth)
      if (
        content['activeTabId'] !== undefined &&
        (typeof content['activeTabId'] !== 'string' || !seen.has(content['activeTabId']))
      )
        throw new Error('Notebook activeTabId must name a tab in this notebook.')
      return { ...content, tabs: normalized }
    }
    case 'pdf':
    case 'image':
    case 'text':
    case 'other':
      throw new Error('Uploaded binary content cannot be replaced with an agent tool.')
  }
}

function writeFile(
  access: DriveAccess,
  args: z.infer<typeof ARGUMENTS.write_file>
): ProjectToolResult {
  if (access.write === undefined) return failed(DRIVE_READ_ONLY)
  const patch: { name?: string; inlineContent?: unknown } = {}
  if (args.name !== undefined) patch.name = args.name
  let file: DriveFileFull | null = null
  if (args.content !== undefined) {
    validateJson(args.content)
    const read = access.read('getFile', { id: args.id })
    if (!read.ok || read.value === null) return resultOf(read)
    file = read.value
    const surface = mimeToSurface(file.mimeType, args.name ?? file.name)
    patch.inlineContent = normalizeContent(surface, args.content, file.inlineContent)
  }
  if (patch.name === undefined && patch.inlineContent === undefined)
    return failed('Invalid arguments: set content, name, or both.')
  const revision = args.ifMatchContentRevision ?? file?.contentRevision
  return resultOf(
    access.write('updateFile', {
      id: args.id,
      patch,
      ...(revision === undefined ? {} : { ifMatchContentRevision: revision }),
    })
  )
}

export function runDriveTool(
  access: DriveAccess | undefined,
  tool: string,
  args: unknown
): ProjectToolResult {
  if (access === undefined) return failed(NO_DRIVE_ACCESS)
  if (!isDriveTool(tool)) return failed(`Unknown Drive tool: ${tool}`)
  if (!(DRIVE_READ_TOOL_NAMES as readonly string[]).includes(tool) && access.write === undefined)
    return failed(DRIVE_READ_ONLY)
  const write: NonNullable<DriveAccess['write']> =
    access.write ??
    (() => {
      throw new Error(DRIVE_READ_ONLY)
    })
  try {
    const parsed = ARGUMENTS[tool].safeParse(args ?? {})
    if (!parsed.success)
      return failed(
        `Invalid arguments: ${parsed.error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`).join('; ')}`
      )
    switch (tool) {
      case 'list': {
        const input = ARGUMENTS.list.parse(parsed.data)
        return resultOf(access.read('listChildren', { folderId: input.folderId ?? 'root' }))
      }
      case 'list_all_folders':
        return resultOf(access.read('listAllFolders', {}))
      case 'search': {
        const input = ARGUMENTS.search.parse(parsed.data)
        return resultOf(access.read('search', { q: input.query, limit: input.limit ?? 50 }))
      }
      case 'recent':
        return resultOf(
          access.read('recentFiles', { limit: ARGUMENTS.recent.parse(parsed.data).limit ?? 20 })
        )
      case 'stats':
        return resultOf(access.read('getDriveStats', {}))
      case 'list_trash':
        return resultOf(access.read('listTrash', {}))
      case 'read_file':
        return readFile(access, ARGUMENTS.read_file.parse(parsed.data))
      case 'create_folder': {
        const input = ARGUMENTS.create_folder.parse(parsed.data)
        return resultOf(
          write('createFolder', { parentId: input.parentId ?? null, name: input.name })
        )
      }
      case 'update_folder': {
        const input = ARGUMENTS.update_folder.parse(parsed.data)
        if (input.name === undefined && input.parentId === undefined)
          return failed('Invalid arguments: set name, parentId, or both.')
        return resultOf(
          write('updateFolder', {
            id: input.id,
            patch: {
              ...(input.name === undefined ? {} : { name: input.name }),
              ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
            },
          })
        )
      }
      case 'trash_folder':
        return resultOf(write('deleteFolder', ARGUMENTS.trash_folder.parse(parsed.data)))
      case 'restore_folder':
        return resultOf(write('restoreFolder', ARGUMENTS.restore_folder.parse(parsed.data)))
      case 'create_file': {
        const input = ARGUMENTS.create_file.parse(parsed.data)
        return resultOf(write('createEditableFile', { ...input, folderId: input.folderId ?? null }))
      }
      case 'write_file':
        return writeFile(access, ARGUMENTS.write_file.parse(parsed.data))
      case 'move_file': {
        const input = ARGUMENTS.move_file.parse(parsed.data)
        return resultOf(write('moveFile', { id: input.id, folderId: input.folderId ?? null }))
      }
      case 'trash_file':
        return resultOf(write('deleteFile', ARGUMENTS.trash_file.parse(parsed.data)))
      case 'restore_file':
        return resultOf(write('restoreFile', ARGUMENTS.restore_file.parse(parsed.data)))
    }
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error))
  }
}
