import { errorMessage } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { useCallback, useMemo, useState } from 'react'
import { canLeaveDrive, useRouter } from '@/routing/navigation'
import { fileHref } from '@/routing/search'
import type { DriveEditableKind } from '@/types/drive'
import { listChildren } from '@/storage'
import {
  useCreateEditableFile,
  useCreateFolder,
  useDeleteFile,
  useDeleteFolder,
  useMoveFile,
  useReorderSibling,
  useUpdateFile,
  useUpdateFolder,
  useUploadFiles,
} from '@/queries/driveQueries/driveQueries'
import { useConfirm, toast } from '@/utils/toast/toast'
import type { DragItem } from './treeDnd'

export type TreeItemKind = 'folder' | 'file'

export interface RenameTarget {
  kind: TreeItemKind
  id: string
  original: string
}

export interface TreeActions {
  renaming: RenameTarget | null
  draft: string
  setDraft: (value: string) => void
  startRename: (kind: TreeItemKind, id: string, currentName: string) => void
  commitRename: () => void
  cancelRename: () => void
  remove: (kind: TreeItemKind, id: string, name: string) => void
  newFolder: (parentId: string) => void
  newFile: (parentId: string, kind: DriveEditableKind) => void
  move: (item: DragItem, targetFolderId: string) => void
  reorder: (
    item: DragItem,
    targetId: string,
    targetParentId: string,
    position: 'before' | 'after'
  ) => void
  upload: (targetFolderId: string, files: File[]) => void
}

const toFolderRef = (id: string): string | null => (id === 'root' ? null : id)

export const freeFolderName = async (parentId: string): Promise<string> => {
  const base = i18n.t('defaults.newFolder')
  const res = await listChildren(parentId)
  const taken = new Set((res?.folders ?? []).map((f) => f.name.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; n < 1000; n += 1) {
    const candidate = i18n.t('defaults.numberedName', { name: base, number: n })
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return i18n.t('defaults.numberedName', { name: base, number: Date.now() })
}

const message = (err: unknown, fallback: string): string => errorMessage(err, fallback)

export const useTreeActions = (opts: { expand: (folderId: string) => void }): TreeActions => {
  const { t: translate } = useTranslation()
  const { expand } = opts
  const router = useRouter()
  const confirm = useConfirm()

  const createFolderMut = useCreateFolder()
  const updateFolderMut = useUpdateFolder()
  const deleteFolderMut = useDeleteFolder()
  const createFileMut = useCreateEditableFile()
  const updateFileMut = useUpdateFile()
  const deleteFileMut = useDeleteFile()
  const moveFileMut = useMoveFile()
  const uploadMut = useUploadFiles()

  const [renaming, setRenaming] = useState<RenameTarget | null>(null)
  const [draft, setDraft] = useState('')

  const startRename = useCallback((kind: TreeItemKind, id: string, currentName: string) => {
    setRenaming({ kind, id, original: currentName })
    setDraft(currentName)
  }, [])

  const cancelRename = useCallback(() => {
    setRenaming(null)
    setDraft('')
  }, [])

  const commitRename = useCallback(() => {
    if (!renaming) return undefined
    const name = draft.trim()
    const target = renaming
    cancelRename()
    if (!name || name === target.original) return undefined
    void (async () => {
      try {
        if (target.kind === 'folder') {
          await updateFolderMut.mutateAsync({ id: target.id, patch: { name } })
        } else {
          await updateFileMut.mutateAsync({ id: target.id, patch: { name } })
        }
      } catch (err) {
        toast.error(message(err, translate('errors.renameFailed')))
      }
    })()
  }, [renaming, draft, cancelRename, updateFolderMut, updateFileMut, translate])

  const remove = useCallback(
    (kind: TreeItemKind, id: string, name: string) => {
      void (async () => {
        if (!canLeaveDrive()) return
        const ok = await confirm(
          kind === 'folder'
            ? {
                title: translate('tree.moveFolderToTrash'),
                message: translate('drive.trashFolderConfirm', { name }),
                confirmLabel: translate('tree.moveToTrash'),
                variant: 'danger',
              }
            : {
                title: translate('tree.moveFileToTrash'),
                message: translate('drive.trashFileConfirm', { name }),
                confirmLabel: translate('tree.moveToTrash'),
                variant: 'danger',
              }
        )
        if (!ok || !canLeaveDrive()) return undefined
        try {
          if (kind === 'folder') await deleteFolderMut.mutateAsync(id)
          else await deleteFileMut.mutateAsync(id)
        } catch (err) {
          toast.error(message(err, translate('errors.deleteFailed')))
        }
      })()
    },
    [confirm, deleteFolderMut, deleteFileMut, translate]
  )

  const newFolder = useCallback(
    (parentId: string) => {
      void (async () => {
        try {
          const name = await freeFolderName(parentId)
          const folder = await createFolderMut.mutateAsync({
            parentId: toFolderRef(parentId),
            name,
          })
          expand(parentId)
          startRename('folder', folder.id, folder.name)
        } catch (err) {
          toast.error(message(err, translate('errors.createFolderFailed')))
        }
      })()
    },
    [createFolderMut, expand, startRename, translate]
  )

  const newFile = useCallback(
    (parentId: string, kind: DriveEditableKind) => {
      void (async () => {
        try {
          const file = await createFileMut.mutateAsync({
            folderId: toFolderRef(parentId),
            name: translate('defaults.untitled'),
            kind,
          })
          expand(parentId)
          router.push(fileHref(file.id))
        } catch (err) {
          toast.error(message(err, translate('errors.createFileFailed')))
        }
      })()
    },
    [createFileMut, expand, router, translate]
  )

  const move = useCallback(
    (item: DragItem, targetFolderId: string) => {
      void (async () => {
        try {
          if (item.kind === 'folder') {
            await updateFolderMut.mutateAsync({
              id: item.id,
              patch: { parentId: toFolderRef(targetFolderId) },
            })
          } else {
            await moveFileMut.mutateAsync({
              id: item.id,
              folderId: toFolderRef(targetFolderId),
            })
          }
          expand(targetFolderId)
        } catch (err) {
          toast.error(message(err, translate('errors.moveFailed')))
        }
      })()
    },
    [updateFolderMut, moveFileMut, expand, translate]
  )

  const reorderMut = useReorderSibling()

  const reorder = useCallback(
    (item: DragItem, targetId: string, targetParentId: string, position: 'before' | 'after') => {
      void (async () => {
        try {
          if (item.parentId !== targetParentId) {
            if (item.kind === 'folder') {
              await updateFolderMut.mutateAsync({
                id: item.id,
                patch: { parentId: toFolderRef(targetParentId) },
              })
            } else {
              await moveFileMut.mutateAsync({
                id: item.id,
                folderId: toFolderRef(targetParentId),
              })
            }
          }
          await reorderMut.mutateAsync({
            kind: item.kind === 'folder' ? 'folders' : 'files',
            parentId: toFolderRef(targetParentId),
            id: item.id,
            targetId,
            position,
          })
          expand(targetParentId)
        } catch (err) {
          toast.error(message(err, translate('errors.reorderFailed')))
        }
      })()
    },
    [updateFolderMut, moveFileMut, reorderMut, expand, translate]
  )

  const upload = useCallback(
    (targetFolderId: string, files: File[]) => {
      if (files.length === 0) return undefined
      void (async () => {
        try {
          const created = await uploadMut.mutateAsync({
            folderId: toFolderRef(targetFolderId),
            files,
          })
          expand(targetFolderId)
          toast.success(
            created.length === 1
              ? translate('drive.uploadedFile', {
                  name: created[0]?.name ?? translate('common.fileCount', { count: 1 }),
                })
              : translate('drive.uploadedFiles', { count: created.length })
          )
        } catch (err) {
          toast.error(message(err, translate('errors.partialUpload')))
        }
      })()
    },
    [uploadMut, expand, translate]
  )

  return useMemo(
    () => ({
      renaming,
      draft,
      setDraft,
      startRename,
      commitRename,
      cancelRename,
      remove,
      newFolder,
      newFile,
      move,
      reorder,
      upload,
    }),
    [
      renaming,
      draft,
      startRename,
      commitRename,
      cancelRename,
      remove,
      newFolder,
      newFile,
      move,
      reorder,
      upload,
    ]
  )
}
