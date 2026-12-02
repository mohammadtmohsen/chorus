import { isDriveMethod, KIND_SPECS } from '@chorus/drive-protocol'
import type { DriveActor, DriveMethod } from '@chorus/drive-protocol'
import { invalid } from './errors.js'
import { isValidObjectId } from './ids.js'

type Fields = Record<string, unknown>

export const isValidStagingId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value)

export const isRecord = (value: unknown): value is Fields =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const stagingIdForCleanup = (method: unknown, args: unknown): string | null => {
  if (method !== 'finalizeUpload' && method !== 'storeNotebookAsset') return null
  if (!isRecord(args)) return null
  const stagedDescriptor = Object.getOwnPropertyDescriptor(args, 'staged')
  if (!stagedDescriptor || !Object.hasOwn(stagedDescriptor, 'value')) return null
  const stagedValue: unknown = stagedDescriptor.value
  if (!isRecord(stagedValue)) return null
  const idDescriptor = Object.getOwnPropertyDescriptor(stagedValue, 'stagingId')
  if (!idDescriptor || !Object.hasOwn(idDescriptor, 'value')) return null
  const stagingId: unknown = idDescriptor.value
  return isValidStagingId(stagingId) ? stagingId : null
}

const shape = (
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = []
): Fields => {
  if (!isRecord(value)) invalid('arguments must be an object')
  for (const key of required) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) invalid(`missing field: ${key}`)
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || (!required.includes(key) && !optional.includes(key))) {
      invalid('unexpected field')
    }
    if (Object.getOwnPropertyDescriptor(value, key)?.get) invalid('invalid field')
  }
  return value
}

const string = (value: unknown, label: string): void => {
  if (typeof value !== 'string') invalid(`${label} must be a string`)
}

const id = (value: unknown): void => {
  if (!isValidObjectId(value)) invalid('invalid id')
}

const folderRef = (value: unknown): void => {
  if (value === null || value === '' || value === 'root') return
  if (!isValidObjectId(value)) invalid('invalid folder id')
}

const integer = (value: unknown, minimum: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    invalid(`invalid ${label}`)
  }
}

const optionalLimit = (value: unknown): void => {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
    invalid('invalid limit')
  }
}

const jsonValue = (value: unknown): void => {
  const ancestors = new Set<object>()
  const visit = (node: unknown, depth: number): void => {
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return
    if (typeof node === 'number' && Number.isFinite(node)) return
    if (depth > 512 || (!Array.isArray(node) && !isRecord(node))) invalid('content must be JSON')
    if (ancestors.has(node)) invalid('content must be JSON')
    ancestors.add(node)
    for (const key of Reflect.ownKeys(node)) {
      if (key === 'length' && Array.isArray(node)) continue
      if (typeof key !== 'string' || Object.getOwnPropertyDescriptor(node, key)?.get) {
        invalid('content must be JSON')
      }
      visit((node as Fields)[key], depth + 1)
    }
    ancestors.delete(node)
  }
  visit(value, 0)
}

const staged = (value: unknown): void => {
  const blob = shape(value, ['stagingId', 'sizeBytes'])
  if (!isValidStagingId(blob['stagingId'])) {
    invalid('invalid staging id')
  }
  integer(blob['sizeBytes'], 0, 'staged size')
}

export const validateActor = (value: unknown): DriveActor => {
  if (!isRecord(value)) invalid('invalid actor')
  if (value['kind'] === 'person') {
    shape(value, ['kind'])
    return { kind: 'person' }
  }
  if (value['kind'] !== 'agent') invalid('invalid actor')
  shape(value, ['kind', 'agentId', 'conversationId'])
  const agentId = value['agentId']
  const conversationId = value['conversationId']
  if (typeof agentId !== 'string' || !agentId.trim()) invalid('invalid agent id')
  if (conversationId !== null && (typeof conversationId !== 'string' || !conversationId.trim())) {
    invalid('invalid conversation id')
  }
  return { kind: 'agent', agentId, conversationId }
}

export const validateCall = (method: unknown, value: unknown): DriveMethod => {
  if (!isDriveMethod(method)) invalid('unknown drive method')
  switch (method) {
    case 'listAllFolders':
    case 'listTrash':
    case 'getDriveStats':
      shape(value, [])
      break
    case 'listChildren': {
      const args = shape(value, ['folderId'], ['withCounts'])
      if (args['folderId'] !== 'root') id(args['folderId'])
      if (args['withCounts'] !== undefined && typeof args['withCounts'] !== 'boolean') {
        invalid('invalid withCounts')
      }
      break
    }
    case 'getFile':
    case 'deleteFolder':
    case 'restoreFolder':
    case 'purgeFolder':
    case 'deleteFile':
    case 'restoreFile':
    case 'purgeFile':
    case 'listFileVersions':
      id(shape(value, ['id'])['id'])
      break
    case 'search': {
      const args = shape(value, ['q'], ['limit'])
      string(args['q'], 'query')
      optionalLimit(args['limit'])
      break
    }
    case 'recentFiles':
      optionalLimit(shape(value, [], ['limit'])['limit'])
      break
    case 'createFolder': {
      const args = shape(value, ['parentId', 'name'])
      folderRef(args['parentId'])
      string(args['name'], 'name')
      break
    }
    case 'updateFolder': {
      const args = shape(value, ['id', 'patch'])
      id(args['id'])
      const patch = shape(args['patch'], [], ['name', 'parentId'])
      if (patch['name'] === undefined && patch['parentId'] === undefined) {
        invalid('at least one field must be set')
      }
      if (patch['name'] !== undefined) string(patch['name'], 'name')
      if (patch['parentId'] !== undefined) folderRef(patch['parentId'])
      break
    }
    case 'reorderSibling': {
      const args = shape(value, ['kind', 'parentId', 'id', 'targetId', 'position'])
      if (args['kind'] !== 'folders' && args['kind'] !== 'files') invalid('invalid sibling kind')
      if (args['position'] !== 'before' && args['position'] !== 'after') invalid('invalid position')
      folderRef(args['parentId'])
      id(args['id'])
      id(args['targetId'])
      break
    }
    case 'createEditableFile': {
      const args = shape(value, ['folderId', 'name', 'kind'])
      folderRef(args['folderId'])
      string(args['name'], 'name')
      if (typeof args['kind'] !== 'string' || !Object.hasOwn(KIND_SPECS, args['kind'])) {
        invalid('unknown editable kind')
      }
      break
    }
    case 'updateFile': {
      const args = shape(value, ['id', 'patch'], ['ifMatchContentRevision'])
      id(args['id'])
      const patch = shape(args['patch'], [], ['name', 'inlineContent'])
      if (patch['name'] === undefined && patch['inlineContent'] === undefined) {
        invalid('at least one field must be set')
      }
      if (patch['name'] !== undefined) string(patch['name'], 'name')
      if (patch['inlineContent'] !== undefined) jsonValue(patch['inlineContent'])
      if (args['ifMatchContentRevision'] !== undefined) {
        integer(args['ifMatchContentRevision'], 1, 'content revision')
      }
      break
    }
    case 'adoptConvertedContent': {
      const args = shape(value, ['id', 'inlineContent', 'ifMatchContentRevision'])
      id(args['id'])
      jsonValue(args['inlineContent'])
      integer(args['ifMatchContentRevision'], 1, 'content revision')
      break
    }
    case 'moveFile': {
      const args = shape(value, ['id', 'folderId'])
      id(args['id'])
      folderRef(args['folderId'])
      break
    }
    case 'finalizeUpload': {
      const args = shape(value, ['folderId', 'name', 'mimeType', 'staged'])
      folderRef(args['folderId'])
      string(args['name'], 'name')
      string(args['mimeType'], 'MIME type')
      if (/[\r\n\0]/.test(args['mimeType'] as string)) invalid('invalid MIME type')
      staged(args['staged'])
      break
    }
    case 'storeNotebookAsset': {
      const args = shape(value, ['notebookId', 'staged'])
      if (!isValidObjectId(args['notebookId'])) invalid('invalid notebook id')
      staged(args['staged'])
      break
    }
    case 'deleteNotebookAsset': {
      const args = shape(value, ['notebookId', 'assetId'])
      id(args['notebookId'])
      id(args['assetId'])
      break
    }
    case 'restoreFileVersion': {
      const args = shape(value, ['id', 'contentRevision', 'ifMatchContentRevision'])
      id(args['id'])
      integer(args['contentRevision'], 1, 'content revision')
      integer(args['ifMatchContentRevision'], 1, 'content revision')
      break
    }
  }
  return method
}

export const sanitizeName = (raw: string): string => {
  const name = raw.trim().replace(/[/\\]/g, '_').replace(/\s+/g, ' ')
  if (!name) invalid('name must be a non-empty string')
  if (name === '.' || name === '..') invalid('name is reserved')
  if (name.length > 255) invalid('name must be ≤ 255 characters')
  if (name.includes('\0')) invalid('invalid name')
  return name
}

export const parseFolderRef = (raw: string | null): string | null =>
  raw === '' || raw === 'root' ? null : raw
