import i18n from '@/i18n'
import { TranslatedError } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { acceptFullFile } from './driveCache'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  CreateDriveFileRequest,
  CreateDriveFolderRequest,
  DeleteDriveFileResponse,
  DeleteDriveFolderResponse,
  DriveFile,
  DriveFileFull,
  DriveFolder,
  MoveDriveFileRequest,
  RestoreDriveFileResponse,
  RestoreDriveFolderResponse,
  UpdateDriveFileRequest,
  UpdateDriveFolderRequest,
} from '@/types/drive'
import {
  RevisionConflictError,
  convertFile,
  createEditableFile,
  createFolder,
  deleteFile,
  deleteFolder,
  finalizeUpload,
  getDriveStats,
  getFile,
  getRootFolder,
  listAllFolders,
  listChildren,
  listTrash,
  moveFile,
  purgeFile,
  purgeFolder,
  recentFiles,
  reorderSibling,
  restoreFile,
  restoreFolder,
  search,
  updateFile,
  updateFolder,
} from '@/storage'
import { driveKeys, type DriveSearchParams } from './driveQueries.keys'

const orThrow = <T>(value: T | null, what: 'file' | 'folder'): T => {
  if (value === null)
    throw new TranslatedError(
      what === 'folder' ? i18n.t('errors.folderNotFound') : i18n.t('errors.fileNotFoundLower')
    )
  return value
}

export const useAllDriveFolders = () =>
  useQuery({
    queryKey: driveKeys.allFolders(),
    queryFn: () => listAllFolders(),
  })

export const useDriveRoot = () =>
  useQuery({
    queryKey: driveKeys.folder('root'),
    queryFn: () => Promise.resolve(getRootFolder()),
  })

export const useDriveFile = (fileId: string) =>
  useQuery({
    queryKey: driveKeys.file(fileId),
    queryFn: async () => orThrow(await getFile(fileId), 'file'),
    enabled: !!fileId,
  })

export const useDriveChildren = (folderId: string, opts: { withCounts?: boolean } = {}) =>
  useQuery({
    queryKey: driveKeys.children(folderId, opts.withCounts ?? false),
    queryFn: async () =>
      orThrow(await listChildren(folderId, { withCounts: opts.withCounts ?? false }), 'folder'),
    enabled: !!folderId,
  })

export const useDriveRecent = (limit = 20) =>
  useQuery({
    queryKey: driveKeys.recent(limit),
    queryFn: () => recentFiles(limit),
  })

export const useDriveStats = () =>
  useQuery({
    queryKey: driveKeys.stats(),
    queryFn: () => getDriveStats(),
    staleTime: 30_000,
  })

export const useDriveSearch = (params: DriveSearchParams, enabled = true) =>
  useQuery({
    queryKey: driveKeys.search(params),
    queryFn: () => search(params.q, params.limit ?? 50),
    enabled: enabled && Boolean(params.q.trim()),
  })

export const useCreateFolder = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateDriveFolderRequest) => createFolder(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useUpdateFolder = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: UpdateDriveFolderRequest }) =>
      orThrow(await updateFolder(id, patch), 'folder'),
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useDeleteFolder = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<DeleteDriveFolderResponse> => {
      const res = orThrow(await deleteFolder(id), 'folder')
      return {
        ok: true,
        deletedId: id,
        deletedFolders: res.deletedFolders,
        deletedFiles: res.deletedFiles,
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export interface UploadDriveFilesArgs {
  folderId: string | null
  files: File[]
  onProgress?: (loaded: number, total: number) => void
}

export const useUploadFiles = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ folderId, files, onProgress }: UploadDriveFilesArgs) => {
      const total = files.reduce((sum, f) => sum + f.size, 0)
      let loaded = 0
      const out: DriveFile[] = []
      for (const f of files) {
        const created = await finalizeUpload({
          folderId,
          name: f.name,
          mimeType: f.type,
          blob: f,
          sizeBytes: f.size,
        })
        out.push(created)
        loaded += f.size
        onProgress?.(loaded, total)
      }
      return out
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useCreateEditableFile = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateDriveFileRequest): Promise<DriveFileFull> =>
      createEditableFile(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useConvertFile = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<DriveFileFull> =>
      orThrow(await convertFile(id), 'file'),
    onSuccess: (file, id) => {
      acceptFullFile(qc, file)
      void qc.invalidateQueries({ queryKey: driveKeys.file(id) })
    },
    onError: (error, id) => {
      if (error instanceof RevisionConflictError) {
        acceptFullFile(qc, error.current)
        void qc.invalidateQueries({ queryKey: driveKeys.file(id) })
      }
    },
  })
}

export const useUpdateFile = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      patch,
      contentRevision,
    }: {
      id: string
      patch: UpdateDriveFileRequest
      contentRevision?: number
    }) => {
      try {
        return orThrow(
          await updateFile(
            id,
            patch,
            contentRevision !== undefined ? { ifMatchContentRevision: contentRevision } : {}
          ),
          'file'
        )
      } catch (err) {
        if (err instanceof RevisionConflictError) {
          acceptFullFile(qc, err.current)
        }
        throw err
      }
    },
    onSuccess: (file, vars) => {
      if (vars.patch.name !== undefined) {
        void qc.invalidateQueries({ queryKey: driveKeys.all() })
      } else {
        acceptFullFile(qc, file)
      }
    },
  })
}

export const useMoveFile = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      folderId,
    }: {
      id: string
      folderId: MoveDriveFileRequest['folderId']
    }) => orThrow(await moveFile(id, folderId), 'file'),
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useReorderSibling = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      kind,
      parentId,
      id,
      targetId,
      position,
    }: {
      kind: 'folders' | 'files'
      parentId: string | null
      id: string
      targetId: string
      position: 'before' | 'after'
    }) => reorderSibling(kind, parentId, id, targetId, position),
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useDeleteFile = () => {
  const { t: translate } = useTranslation()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<DeleteDriveFileResponse['deletedId']> => {
      const ok = await deleteFile(id)
      if (!ok) throw new TranslatedError(translate('errors.fileNotFoundLower'))
      return id
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useTrash = () =>
  useQuery({
    queryKey: driveKeys.trash(),
    queryFn: () => listTrash(),
  })

export const useRestoreFile = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<RestoreDriveFileResponse> => {
      const res = orThrow(await restoreFile(id), 'file')
      return { ok: true, file: res.file, movedToRoot: res.movedToRoot }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const useRestoreFolder = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<RestoreDriveFolderResponse> => {
      const res = orThrow(await restoreFolder(id), 'folder')
      return {
        ok: true,
        folder: res.folder,
        restoredFolders: res.restoredFolders,
        restoredFiles: res.restoredFiles,
        movedToRoot: res.movedToRoot,
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const usePurgeFile = () => {
  const { t: translate } = useTranslation()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const ok = await purgeFile(id)
      if (!ok) throw new TranslatedError(translate('errors.fileNotFoundLower'))
      return id
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export const usePurgeFolder = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      orThrow(await purgeFolder(id), 'folder')
      return id
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: driveKeys.all() }),
  })
}

export type { DriveFile, DriveFolder }
