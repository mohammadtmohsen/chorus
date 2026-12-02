import type {
  DriveEditableKind,
  DriveFile,
  DriveFileFull,
  DriveFolder,
  DriveSearchResultFile,
} from './drive.js'

export const DRIVE_SCHEME = 'chorus-drive'
export const DRIVE_HOST = 'app'
export const DRIVE_ORIGIN = `${DRIVE_SCHEME}://${DRIVE_HOST}`
export const DRIVE_PARTITION = 'persist:chorus-drive'

export const DRIVE_CALL_CHANNEL = 'drive:call'
export const DRIVE_STAGE_CHANNEL = 'drive:stage'
export const DRIVE_RESOLVE_CHANNEL = 'drive:resolve'
export const DRIVE_CHANGED_CHANNEL = 'drive:changed'

export const ROOT_FOLDER_KEY = 'root'

export const fileContentUrl = (id: string): string =>
  `${DRIVE_ORIGIN}/files/${encodeURIComponent(id)}/content`

export const notebookAssetUrl = (notebookId: string, assetId: string): string =>
  `${DRIVE_ORIGIN}/notebook-assets/${encodeURIComponent(notebookId)}/${encodeURIComponent(assetId)}`

export interface StagedBlob {
  readonly stagingId: string
  readonly sizeBytes: number
}

export interface ChildrenListing {
  folder: DriveFolder
  breadcrumb: DriveFolder[]
  folders: DriveFolder[]
  files: DriveFile[]
}

export interface FolderCascade {
  deletedFolders: number
  deletedFiles: number
}

export interface RestoredFolder {
  folder: DriveFolder
  restoredFolders: number
  restoredFiles: number
  movedToRoot: boolean
}

export interface RestoredFile {
  file: DriveFile
  movedToRoot: boolean
}

export interface TrashListing {
  folders: DriveFolder[]
  files: DriveFile[]
}

export interface SearchListing {
  folders: DriveFolder[]
  files: DriveSearchResultFile[]
}

export interface DriveStats {
  totalSizeBytes: number
  totalFiles: number
  totalFolders: number
}

export interface StoredNotebookAsset {
  assetId: string
  sizeBytes: number
}

export type DriveActor =
  | { readonly kind: 'person' }
  | { readonly kind: 'agent'; readonly agentId: string; readonly conversationId: string | null }

export interface DriveFileVersion {
  contentRevision: number
  writtenBy: 'person' | 'agent'
  agentId: string | null
  conversationId: string | null
  savedAt: string
  sizeBytes: number
}

type NoArgs = Record<string, never>

export interface DriveMethods {
  listAllFolders: { args: NoArgs; result: DriveFolder[] }
  listChildren: {
    args: { folderId: string; withCounts?: boolean }
    result: ChildrenListing | null
  }
  getFile: { args: { id: string }; result: DriveFileFull | null }
  listTrash: { args: NoArgs; result: TrashListing }
  search: { args: { q: string; limit?: number }; result: SearchListing }
  getDriveStats: { args: NoArgs; result: DriveStats }
  recentFiles: { args: { limit?: number }; result: DriveFile[] }
  createFolder: { args: { parentId: string | null; name: string }; result: DriveFolder }
  updateFolder: {
    args: { id: string; patch: { name?: string; parentId?: string | null } }
    result: DriveFolder | null
  }
  deleteFolder: { args: { id: string }; result: FolderCascade | null }
  restoreFolder: { args: { id: string }; result: RestoredFolder | null }
  purgeFolder: { args: { id: string }; result: FolderCascade | null }
  reorderSibling: {
    args: {
      kind: 'folders' | 'files'
      parentId: string | null
      id: string
      targetId: string
      position: 'before' | 'after'
    }
    result: null
  }
  createEditableFile: {
    args: { folderId: string | null; name: string; kind: DriveEditableKind }
    result: DriveFileFull
  }
  updateFile: {
    args: {
      id: string
      patch: { name?: string; inlineContent?: unknown }
      ifMatchContentRevision?: number
    }
    result: DriveFileFull | null
  }
  adoptConvertedContent: {
    args: { id: string; inlineContent: unknown; ifMatchContentRevision: number }
    result: DriveFileFull | null
  }
  moveFile: { args: { id: string; folderId: string | null }; result: DriveFile | null }
  deleteFile: { args: { id: string }; result: boolean }
  restoreFile: { args: { id: string }; result: RestoredFile | null }
  purgeFile: { args: { id: string }; result: boolean }
  finalizeUpload: {
    args: { folderId: string | null; name: string; mimeType: string; staged: StagedBlob }
    result: DriveFile
  }
  storeNotebookAsset: {
    args: { notebookId: string; staged: StagedBlob }
    result: StoredNotebookAsset
  }
  deleteNotebookAsset: { args: { notebookId: string; assetId: string }; result: boolean }
  listFileVersions: { args: { id: string }; result: DriveFileVersion[] }
  restoreFileVersion: {
    args: { id: string; contentRevision: number; ifMatchContentRevision: number }
    result: DriveFileFull | null
  }
}

export type DriveMethod = keyof DriveMethods
export type DriveArgs<M extends DriveMethod> = DriveMethods[M]['args']
export type DriveValue<M extends DriveMethod> = DriveMethods[M]['result']

export const DRIVE_METHODS = [
  'listAllFolders',
  'listChildren',
  'getFile',
  'listTrash',
  'search',
  'getDriveStats',
  'recentFiles',
  'createFolder',
  'updateFolder',
  'deleteFolder',
  'restoreFolder',
  'purgeFolder',
  'reorderSibling',
  'createEditableFile',
  'updateFile',
  'adoptConvertedContent',
  'moveFile',
  'deleteFile',
  'restoreFile',
  'purgeFile',
  'finalizeUpload',
  'storeNotebookAsset',
  'deleteNotebookAsset',
  'listFileVersions',
  'restoreFileVersion',
] as const satisfies readonly DriveMethod[]

export const isDriveMethod = (value: unknown): value is DriveMethod =>
  typeof value === 'string' && (DRIVE_METHODS as readonly string[]).includes(value)

export type DriveErrorCode =
  | 'not-found'
  | 'invalid'
  | 'name-taken'
  | 'cycle'
  | 'parent-missing'
  | 'stale-revision'
  | 'not-a-notebook'
  | 'staging-missing'
  | 'internal'

export type DriveResult<M extends DriveMethod> =
  | { readonly ok: true; readonly value: DriveValue<M> }
  | {
      readonly ok: false
      readonly code: DriveErrorCode
      readonly message: string
      readonly current?: DriveFileFull
    }

export interface DriveCallRequest {
  readonly method: DriveMethod
  readonly args: unknown
}

export type DriveEvent =
  | { type: 'drive.folder.created'; data: DriveFolder }
  | { type: 'drive.folder.updated'; data: DriveFolder }
  | { type: 'drive.folder.deleted'; data: { id: string } }
  | { type: 'drive.file.created'; data: DriveFile }
  | { type: 'drive.file.updated'; data: DriveFile & { contentChanged: boolean } }
  | { type: 'drive.file.moved'; data: DriveFile }
  | { type: 'drive.file.deleted'; data: { id: string } }

export type DriveEventType = DriveEvent['type']

export interface ResolvedFileContent {
  path: string
  mimeType: string
  name: string
  sizeBytes: number
}

export interface ResolvedNotebookAsset {
  path: string
  contentType: string
  sizeBytes: number
}

export type DriveResolveRequest =
  | { readonly kind: 'file'; readonly id: string }
  | { readonly kind: 'notebook-asset'; readonly notebookId: string; readonly assetId: string }

export type DriveResolveResult = ResolvedFileContent | ResolvedNotebookAsset | null

export interface ChorusDriveBridge {
  call<M extends DriveMethod>(method: M, args: DriveArgs<M>): Promise<DriveResult<M>>
  stage(bytes: Uint8Array): Promise<StagedBlob>
  onChanged(listener: (event: DriveEvent) => void): () => void
}
