import type {
  DriveFile,
  DriveFileFull,
  DriveFilePreview,
  DriveFolder,
} from '@chorus/drive-protocol'
import { mimeToSurface, walkNotebookTabs } from '@chorus/drive-protocol'
import { computePreview } from './preview.js'
import { computeSearchText } from './searchable.js'

export interface FolderRow {
  id: string
  parent_id: string | null
  parent_key: string
  name: string
  name_lower: string
  created_at: string
  updated_at: string
  sort_order: number | null
  deleted_at: string | null
}

export interface FileRow {
  id: string
  folder_id: string | null
  folder_key: string
  name: string
  name_lower: string
  mime_type: string
  size_bytes: number
  blob_sha256: string | null
  inline_content: string | null
  preview: string | null
  search_text: string
  revision: number
  content_revision: number
  created_at: string
  updated_at: string
  sort_order: number | null
  deleted_at: string | null
}

export interface VersionRow {
  file_id: string
  content_revision: number
  inline_content: string | null
  blob_sha256: string | null
  size_bytes: number
  written_by: 'person' | 'agent'
  agent_id: string | null
  conversation_id: string | null
  saved_at: string
}

export interface AssetRow {
  notebook_id: string
  asset_id: string
  blob_sha256: string
  size_bytes: number
  content_type: string
  pending_delete: number
}

export const ROOT_FOLDER: DriveFolder = {
  id: 'root',
  parentId: null,
  name: 'Drive',
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
}

export const toFolderWire = (doc: FolderRow): DriveFolder => ({
  id: doc.id,
  parentId: doc.parent_id,
  name: doc.name,
  createdAt: doc.created_at,
  updatedAt: doc.updated_at,
  ...(doc.sort_order !== null ? { order: doc.sort_order } : {}),
})

export const inlineOf = (doc: Pick<FileRow, 'inline_content'>): unknown =>
  doc.inline_content === null ? undefined : (JSON.parse(doc.inline_content) as unknown)

export const toFileWire = (doc: FileRow): DriveFile => ({
  id: doc.id,
  folderId: doc.folder_id,
  name: doc.name,
  mimeType: doc.mime_type,
  sizeBytes: doc.size_bytes,
  surface: mimeToSurface(doc.mime_type, doc.name),
  createdAt: doc.created_at,
  updatedAt: doc.updated_at,
  revision: doc.revision,
  contentRevision: doc.content_revision,
  ...(doc.inline_content !== null ? { hasInlineContent: true } : {}),
  ...(doc.preview !== null ? { preview: JSON.parse(doc.preview) as DriveFilePreview } : {}),
  ...(doc.sort_order !== null ? { order: doc.sort_order } : {}),
})

export const toFileFullWire = (doc: FileRow): DriveFileFull => ({
  ...toFileWire(doc),
  ...(doc.inline_content !== null ? { inlineContent: inlineOf(doc) } : {}),
})

export const computeInlineContentBytes = (inline: unknown): number => {
  if (inline === undefined) return 0
  if (typeof inline === 'string') return Buffer.byteLength(inline)
  let bytes = Buffer.byteLength(JSON.stringify(inline))
  for (const tab of walkNotebookTabs(inline)) {
    if (
      (tab.type === 'pdf' || tab.type === 'image') &&
      tab.content &&
      typeof tab.content === 'object'
    ) {
      const size = (tab.content as { sizeBytes?: unknown }).sizeBytes
      if (typeof size === 'number' && Number.isFinite(size) && size > 0) bytes += size
    }
  }
  return bytes
}

export const projectFile = (doc: FileRow): FileRow => {
  const inline = inlineOf(doc)
  const surface = mimeToSurface(doc.mime_type, doc.name)
  const preview = computePreview(surface, inline, doc.name, doc.mime_type)
  return {
    ...doc,
    preview: preview === undefined ? null : JSON.stringify(preview),
    search_text: computeSearchText(surface, inline, doc.name),
    size_bytes: doc.blob_sha256 === null ? computeInlineContentBytes(inline) : doc.size_bytes,
  }
}

export const orderable = <T extends { name_lower: string; sort_order: number | null }>(
  doc: T
): T & {
  nameLower: string
  order?: number
} => ({
  ...doc,
  nameLower: doc.name_lower,
  ...(doc.sort_order !== null ? { order: doc.sort_order } : {}),
})
