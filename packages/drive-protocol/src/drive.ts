export type DriveSurface =
  'pdf' | 'image' | 'text' | 'word' | 'excel' | 'md' | 'json' | 'diagram' | 'notebook' | 'other'

export type NotebookTabType =
  'word' | 'excel' | 'diagram' | 'md' | 'json' | 'pdf' | 'image' | 'folder'

export interface NotebookAssetRef {
  assetId: string
  name: string
  sizeBytes: number
}

export type NotebookPdfRef = NotebookAssetRef

export interface NotebookTab {
  id: string
  title: string
  type: NotebookTabType
  content: unknown
  children?: NotebookTab[]
  collapsed?: boolean
}

export interface UploadNotebookAssetResponse {
  asset: NotebookAssetRef
}

export interface ConvertNotebookUploadResponse {
  surface: 'word' | 'excel' | 'md' | 'json' | 'diagram'
  inlineContent: unknown
}

export interface NotebookContent {
  v: 1
  tabs: NotebookTab[]
  activeTabId?: string
}

export interface DriveFolder {
  id: string
  parentId: string | null
  name: string
  createdAt: string
  updatedAt: string
  childCount?: number
  order?: number
}

export type DriveFilePreview =
  | {
      kind: 'word'
      text: string
      hasSheet: boolean
      hasDiagram: boolean
    }
  | {
      kind: 'sheet'
      cells: string[][]
    }
  | {
      kind: 'diagram'
      bounds: { w: number; h: number }
      count: number
      kinds: string[]
      elements: { type: string; x: number; y: number; w: number; h: number }[]
    }
  | { kind: 'md'; text: string }
  | { kind: 'json'; keys: string[] }
  | {
      kind: 'notebook'
      tabCount: number
      types: NotebookTabType[]
      text: string
    }
  | { kind: 'binary'; mime: string; ext: string }

export interface DriveFile {
  id: string
  folderId: string | null
  name: string
  mimeType: string
  sizeBytes: number
  surface: DriveSurface
  hasInlineContent?: boolean
  preview?: DriveFilePreview
  revision?: number
  contentRevision?: number
  order?: number
  createdAt: string
  updatedAt: string
}

export interface DriveFileFull extends DriveFile {
  inlineContent?: unknown
}

export type DriveEditableKind = 'word' | 'md' | 'json' | 'excel' | 'csv' | 'diagram' | 'notebook'

export interface GetDriveRootResponse {
  folder: DriveFolder
}

export interface ListAllDriveFoldersResponse {
  folders: DriveFolder[]
}

export interface ListDriveChildrenResponse {
  folder: DriveFolder
  breadcrumb: DriveFolder[]
  folders: DriveFolder[]
  files: DriveFile[]
}

export interface CreateDriveFolderRequest {
  parentId: string | null
  name: string
}

export interface CreateDriveFolderResponse {
  folder: DriveFolder
}

export interface UpdateDriveFolderRequest {
  name?: string
  parentId?: string | null
}

export interface UpdateDriveFolderResponse {
  folder: DriveFolder
}

export interface DeleteDriveFolderResponse {
  ok: true
  deletedId: string
  deletedFolders: number
  deletedFiles: number
}

export interface GetDriveFileResponse {
  file: DriveFileFull
}

export interface CreateDriveFileRequest {
  folderId: string | null
  name: string
  kind: DriveEditableKind
}

export interface CreateDriveFileResponse {
  file: DriveFileFull
}

export interface ConvertDriveFileResponse {
  file: DriveFileFull
}

export interface UploadDriveFilesResponse {
  files: DriveFile[]
}

export interface UpdateDriveFileRequest {
  name?: string
  inlineContent?: unknown
}

export interface UpdateDriveFileResponse {
  file: DriveFileFull
}

export interface MoveDriveFileRequest {
  folderId: string | null
}

export interface MoveDriveFileResponse {
  file: DriveFile
}

export interface DeleteDriveFileResponse {
  ok: true
  deletedId: string
}

export interface ListDriveTrashResponse {
  folders: DriveFolder[]
  files: DriveFile[]
}

export interface RestoreDriveFileResponse {
  ok: true
  file: DriveFile
  movedToRoot: boolean
}

export interface RestoreDriveFolderResponse {
  ok: true
  folder: DriveFolder
  restoredFolders: number
  restoredFiles: number
  movedToRoot: boolean
}

export interface PurgeDriveFileResponse {
  ok: true
  deletedId: string
}

export interface PurgeDriveFolderResponse {
  ok: true
  deletedId: string
  deletedFolders: number
  deletedFiles: number
}

export interface DriveSearchResultFile extends DriveFile {
  snippet?: string
}

export interface SearchDriveResponse {
  folders: DriveFolder[]
  files: DriveSearchResultFile[]
}

export interface DriveStatsResponse {
  totalSizeBytes: number
  totalFiles: number
  totalFolders: number
}

export interface RecentDriveFilesResponse {
  files: DriveFile[]
}
