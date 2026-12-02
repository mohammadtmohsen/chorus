import i18n from '@/i18n'
import { errorMessage, TranslatedError } from '@/i18n/errors'
import {
  fileContentUrl,
  notebookAssetUrl,
  type ChorusDriveBridge,
  type DriveArgs,
  type DriveErrorCode,
  type DriveFileFull,
  type DriveFolder,
  type DriveMethod,
  type DriveResult,
  type DriveValue,
  type StagedBlob,
} from '@chorus/drive-protocol'
import { bus } from './bus'
import { convertBytesToInlineContent } from './conversion'

export { convertBytesToInlineContent } from './conversion'

const driveErrorMessages: Record<DriveErrorCode, () => string> = {
  'not-found': () => i18n.t('errors.notFound'),
  invalid: () => i18n.t('errors.invalidRequest'),
  'name-taken': () => i18n.t('errors.nameTaken'),
  cycle: () => i18n.t('errors.folderCycle'),
  'parent-missing': () => i18n.t('errors.parentMissing'),
  'stale-revision': () => i18n.t('drive.thisFileHasChangedReloadTheirsOrOverwriteWithMine'),
  'not-a-notebook': () => i18n.t('errors.notANotebook'),
  'staging-missing': () => i18n.t('errors.uploadExpired'),
  internal: () => i18n.t('errors.driveUnavailable'),
}

export class DriveCallError extends TranslatedError {
  constructor(readonly code: DriveErrorCode) {
    super(driveErrorMessages[code]())
    this.name = 'DriveCallError'
  }
}

export class RevisionConflictError extends DriveCallError {
  constructor(readonly current: DriveFileFull) {
    super('stale-revision')
    this.name = 'RevisionConflictError'
  }
}

export const unwrapDriveResult = <M extends DriveMethod>(result: DriveResult<M>): DriveValue<M> => {
  if (result.ok) return result.value
  if (result.code === 'stale-revision' && result.current)
    throw new RevisionConflictError(result.current)
  throw new DriveCallError(result.code)
}

export const connectDriveBridge = (bridge: ChorusDriveBridge): (() => void) =>
  bridge.onChanged((event) => {
    bus.emit(event)
  })

export const driveCall = async <M extends DriveMethod>(
  method: M,
  args: DriveArgs<M>
): Promise<DriveValue<M>> => {
  let result: DriveResult<M>
  try {
    result = await window.chorusDrive.call(method, args)
  } catch {
    throw new TranslatedError(i18n.t('errors.driveUnavailable'))
  }
  return unwrapDriveResult(result)
}

const ROOT_FOLDER: DriveFolder = {
  id: 'root',
  parentId: null,
  name: i18n.t('common.drive'),
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
}

export const getRootFolder = (): DriveFolder => ROOT_FOLDER
export const listAllFolders = () => driveCall('listAllFolders', {})
export const getFolder = async (id: string): Promise<DriveFolder | null> =>
  id === 'root'
    ? ROOT_FOLDER
    : ((await listAllFolders()).find((folder) => folder.id === id) ?? null)
export const listChildren = (folderId: string, opts: { withCounts?: boolean } = {}) =>
  driveCall('listChildren', { folderId, ...opts })
export const getFile = (id: string) => driveCall('getFile', { id })
export const listTrash = () => driveCall('listTrash', {})
export const search = (q: string, limit = 50) => driveCall('search', { q, limit })
export const getDriveStats = () => driveCall('getDriveStats', {})
export const recentFiles = (limit = 20) => driveCall('recentFiles', { limit })
export const createFolder = (input: DriveArgs<'createFolder'>) => driveCall('createFolder', input)
export const updateFolder = (id: string, patch: DriveArgs<'updateFolder'>['patch']) =>
  driveCall('updateFolder', { id, patch })
export const deleteFolder = (id: string) => driveCall('deleteFolder', { id })
export const restoreFolder = (id: string) => driveCall('restoreFolder', { id })
export const purgeFolder = (id: string) => driveCall('purgeFolder', { id })
export const reorderSibling = (
  kind: 'folders' | 'files',
  parentId: string | null,
  id: string,
  targetId: string,
  position: 'before' | 'after'
) => driveCall('reorderSibling', { kind, parentId, id, targetId, position })
export const createEditableFile = (input: DriveArgs<'createEditableFile'>) =>
  driveCall('createEditableFile', input)
export const updateFile = (
  id: string,
  patch: DriveArgs<'updateFile'>['patch'],
  opts: { ifMatchContentRevision?: number } = {}
) => driveCall('updateFile', { id, patch, ...opts })
export const adoptConvertedContent = (
  id: string,
  inlineContent: unknown,
  ifMatchContentRevision: number
) => driveCall('adoptConvertedContent', { id, inlineContent, ifMatchContentRevision })
export const moveFile = (id: string, folderId: string | null) =>
  driveCall('moveFile', { id, folderId })
export const deleteFile = (id: string) => driveCall('deleteFile', { id })
export const restoreFile = (id: string) => driveCall('restoreFile', { id })
export const purgeFile = (id: string) => driveCall('purgeFile', { id })
export const listFileVersions = (id: string) => driveCall('listFileVersions', { id })
export const restoreFileVersion = (
  id: string,
  contentRevision: number,
  ifMatchContentRevision: number
) => driveCall('restoreFileVersion', { id, contentRevision, ifMatchContentRevision })

export interface UploadFileInput {
  folderId: string | null
  name: string
  mimeType: string
  blob: Blob
  sizeBytes: number
}

const stageBlob = async (blob: Blob): Promise<StagedBlob> => {
  try {
    return await window.chorusDrive.stage(new Uint8Array(await blob.arrayBuffer()))
  } catch (error) {
    if (error instanceof Error && error.message.includes('invalid-drive-upload'))
      throw new TranslatedError(i18n.t('errors.uploadTooLarge', { limit: 256 }))
    throw new TranslatedError(i18n.t('errors.uploadUnavailable'))
  }
}

export const finalizeUpload = async (input: UploadFileInput) => {
  const staged = await stageBlob(input.blob)
  return driveCall('finalizeUpload', {
    folderId: input.folderId,
    name: input.name,
    mimeType: input.mimeType,
    staged,
  })
}

export const storeNotebookAsset = async (input: {
  notebookId: string
  blob: Blob
  sizeBytes: number
}) => {
  const staged = await stageBlob(input.blob)
  return driveCall('storeNotebookAsset', { notebookId: input.notebookId, staged })
}
export const deleteNotebookAsset = (notebookId: string, assetId: string) =>
  driveCall('deleteNotebookAsset', { notebookId, assetId })
export const resolveNotebookAsset = async (notebookId: string, assetId: string) => {
  const response = await fetch(notebookAssetUrl(notebookId, assetId))
  return response.ok ? { blob: await response.blob() } : null
}
export const resolveDownload = async (id: string) => {
  const file = await getFile(id)
  if (!file) return null
  const response = await fetch(fileContentUrl(id))
  return response.ok
    ? { blob: await response.blob(), name: file.name, mimeType: file.mimeType }
    : null
}
export const convertFile = async (id: string) => {
  const file = await getFile(id)
  if (!file || file.hasInlineContent) return file
  const contentRevision = file.contentRevision
  if (contentRevision === undefined) throw new TranslatedError(i18n.t('errors.fileRevisionMissing'))
  const response = await fetch(fileContentUrl(id))
  if (!response.ok) throw new TranslatedError(i18n.t('errors.fileReadFailed'))
  let inlineContent: unknown
  try {
    inlineContent = await convertBytesToInlineContent(await response.arrayBuffer(), file.name)
  } catch (error) {
    throw new TranslatedError(
      errorMessage(error, i18n.t('errors.conversionFileFailed', { name: file.name }))
    )
  }
  return adoptConvertedContent(id, inlineContent, contentRevision)
}
