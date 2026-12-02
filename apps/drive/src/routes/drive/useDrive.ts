import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import { canLeaveDrive, useRouter, useSearchParams } from '@/routing/navigation'
import { driveHref, fileHref, parseFolder } from '@/routing/search'
import type { DriveFile, DriveFolder } from '@/types/drive'
import {
  useCreateEditableFile,
  useCreateFolder,
  useDeleteFile,
  useDeleteFolder,
  useDriveChildren,
  useMoveFile,
  useUpdateFile,
  useUpdateFolder,
  useUploadFiles,
} from '@/queries/driveQueries/driveQueries'
import { useConfirm } from '@/utils/toast/toast'
import { downloadFile } from '@/utils/blobUrl'
import { ROOT_FOLDER_STUB } from './constants'
import { useDriveView } from './driveView'

interface RenameTarget {
  kind: 'folder' | 'file'
  id: string
  name: string
}

interface MoveSource {
  kind: 'folder' | 'file'
  id: string
  name: string
}

interface MoveTarget {
  sources: MoveSource[]
  currentParentId: string | null
}

export const useDrive = () => {
  const { t: translate } = useTranslation()
  const router = useRouter()
  const confirm = useConfirm()

  const searchParams = useSearchParams()
  const urlFolderId = parseFolder(searchParams) ?? 'root'

  const [folderId, setFolderId] = useState<string>(urlFolderId)
  useEffect(() => {
    setFolderId(urlFolderId)
  }, [urlFolderId])
  const [error, setError] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [createDraft, setCreateDraft] = useState('')
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set())
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(() => new Set())
  const { viewMode, setViewMode, sortBy, setSortBy, sortDir, setSortDir } = useDriveView()
  const dragCounterRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const ensureInput = useCallback((): HTMLInputElement => {
    if (fileInputRef.current) return fileInputRef.current
    const el = document.createElement('input')
    el.type = 'file'
    el.multiple = true
    el.style.display = 'none'
    document.body.appendChild(el)
    fileInputRef.current = el
    return el
  }, [])

  const childrenQuery = useDriveChildren(folderId, {
    withCounts: viewMode === 'cards',
  })
  const createFolder = useCreateFolder()
  const createEditableFile = useCreateEditableFile()
  const updateFolder = useUpdateFolder()
  const deleteFolderMut = useDeleteFolder()
  const uploadMut = useUploadFiles()
  const updateFileMut = useUpdateFile()
  const moveFileMut = useMoveFile()
  const deleteFileMut = useDeleteFile()

  const handleOpenFolder = useCallback(
    (id: string) => {
      setError(null)
      router.push(driveHref(id))
    },
    [router]
  )

  const uploadFiles = useCallback(
    async (files: File[]): Promise<void> => {
      if (files.length === 0) return undefined
      setError(null)
      setUploadProgress(0)
      try {
        await uploadMut.mutateAsync({
          folderId: folderId === 'root' ? null : folderId,
          files,
          onProgress: (loaded, total) => {
            setUploadProgress(loaded / total)
          },
        })
      } catch (err) {
        setError(errorMessage(err, translate('errors.uploadFailed')))
      } finally {
        setUploadProgress(null)
      }
    },
    [folderId, uploadMut, translate]
  )

  const pickFiles = useCallback(() => {
    const input = ensureInput()
    input.onchange = () => {
      const list = input.files ? Array.from(input.files) : []
      input.value = ''
      void uploadFiles(list)
    }
    input.click()
  }, [ensureInput, uploadFiles])

  useEffect(() => {
    const isFileDrag = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'))

    const onEnter = (e: DragEvent): void => {
      if (!isFileDrag(e)) return undefined
      e.preventDefault()
      dragCounterRef.current += 1
      setDragActive(true)
    }
    const onLeave = (e: DragEvent): void => {
      if (!isFileDrag(e)) return undefined
      dragCounterRef.current -= 1
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0
        setDragActive(false)
      }
    }
    const onOver = (e: DragEvent): void => {
      if (!isFileDrag(e)) return undefined
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onDropWindow = (e: DragEvent): void => {
      if (!isFileDrag(e)) return undefined
      e.preventDefault()
      dragCounterRef.current = 0
      setDragActive(false)
      const list = e.dataTransfer ? Array.from(e.dataTransfer.files) : []
      if (list.length > 0) void uploadFiles(list)
    }

    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDropWindow)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDropWindow)
      dragCounterRef.current = 0
      setDragActive(false)
    }
  }, [uploadFiles])

  const createAndOpen = useCallback(
    async (
      kind: 'word' | 'diagram' | 'excel' | 'json' | 'md' | 'notebook',
      failureMessage: string
    ) => {
      setError(null)
      try {
        const file = await createEditableFile.mutateAsync({
          folderId: folderId === 'root' ? null : folderId,
          name: translate('defaults.untitled'),
          kind,
        })
        router.push(fileHref(file.id))
      } catch (err) {
        setError(errorMessage(err, failureMessage))
      }
    },
    [folderId, createEditableFile, router, translate]
  )

  const handleNewDocument = useCallback(
    () => createAndOpen('word', translate('errors.createDocumentFailed')),
    [createAndOpen, translate]
  )
  const handleNewDiagram = useCallback(
    () => createAndOpen('diagram', translate('errors.createDiagramFailed')),
    [createAndOpen, translate]
  )
  const handleNewSheet = useCallback(
    () => createAndOpen('excel', translate('errors.createSheetFailed')),
    [createAndOpen, translate]
  )
  const handleNewJson = useCallback(
    () => createAndOpen('json', translate('errors.createJsonFailed')),
    [createAndOpen, translate]
  )
  const handleNewMd = useCallback(
    () => createAndOpen('md', translate('errors.createMarkdownFailed')),
    [createAndOpen, translate]
  )
  const handleNewNotebook = useCallback(
    () => createAndOpen('notebook', translate('errors.createNotebookFailed')),
    [createAndOpen, translate]
  )

  const handleStartCreate = useCallback(() => {
    setError(null)
    setCreateDraft('')
    setCreating(true)
  }, [])

  const handleCancelCreate = useCallback(() => {
    setCreating(false)
    setCreateDraft('')
  }, [])

  const handleCommitCreate = useCallback(async () => {
    const name = createDraft.trim()
    if (!name) {
      handleCancelCreate()
      return undefined
    }
    setError(null)
    try {
      await createFolder.mutateAsync({
        parentId: folderId === 'root' ? null : folderId,
        name,
      })
      handleCancelCreate()
    } catch (err) {
      setError(errorMessage(err, translate('errors.createFolderFailure')))
    }
  }, [createDraft, folderId, createFolder, handleCancelCreate, translate])

  const handleStartRename = useCallback((target: RenameTarget) => {
    setRenameTarget(target)
    setDraft(target.name)
  }, [])

  const cancelRename = useCallback(() => {
    setRenameTarget(null)
    setDraft('')
  }, [])

  const commitRename = useCallback(async () => {
    if (!renameTarget) return undefined
    const next = draft.trim()
    if (!next || next === renameTarget.name) {
      cancelRename()
      return undefined
    }
    setError(null)
    try {
      if (renameTarget.kind === 'folder') {
        await updateFolder.mutateAsync({
          id: renameTarget.id,
          patch: { name: next },
        })
      } else {
        await updateFileMut.mutateAsync({
          id: renameTarget.id,
          patch: { name: next },
        })
      }
    } catch (err) {
      setError(errorMessage(err, translate('errors.renameFailed')))
    } finally {
      cancelRename()
    }
  }, [renameTarget, draft, cancelRename, updateFolder, updateFileMut, translate])

  const renameItem = useCallback(
    async (kind: 'folder' | 'file', id: string, name: string) => {
      const next = name.trim()
      if (!next) return undefined
      setError(null)
      try {
        if (kind === 'folder') {
          await updateFolder.mutateAsync({ id, patch: { name: next } })
        } else {
          await updateFileMut.mutateAsync({ id, patch: { name: next } })
        }
      } catch (err) {
        setError(errorMessage(err, translate('errors.renameFailed')))
      }
    },
    [updateFolder, updateFileMut, translate]
  )

  const handleMoveFolder = useCallback((folder: DriveFolder) => {
    setError(null)
    setMoveTarget({
      sources: [{ kind: 'folder', id: folder.id, name: folder.name }],
      currentParentId: folder.parentId,
    })
  }, [])

  const handleMoveFile = useCallback((file: DriveFile) => {
    setError(null)
    setMoveTarget({
      sources: [{ kind: 'file', id: file.id, name: file.name }],
      currentParentId: file.folderId,
    })
  }, [])

  const handleCancelMove = useCallback(() => {
    setMoveTarget(null)
  }, [])

  const toggleFolderSelection = useCallback((id: string) => {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleFileSelection = useCallback((id: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const clearSelection = useCallback(() => {
    setSelectedFolderIds(new Set())
    setSelectedFileIds(new Set())
  }, [])

  const handleConfirmMove = useCallback(
    async (destinationId: string | null) => {
      if (!moveTarget) return undefined
      setError(null)
      try {
        await Promise.all(
          moveTarget.sources.map((s) =>
            s.kind === 'folder'
              ? updateFolder.mutateAsync({
                  id: s.id,
                  patch: { parentId: destinationId },
                })
              : moveFileMut.mutateAsync({ id: s.id, folderId: destinationId })
          )
        )
        setMoveTarget(null)
        clearSelection()
      } catch (err) {
        setError(errorMessage(err, translate('errors.moveFailed')))
      }
    },
    [moveTarget, updateFolder, moveFileMut, clearSelection, translate]
  )

  const handleDeleteFolder = useCallback(
    async (folder: DriveFolder) => {
      if (!canLeaveDrive()) return
      const ok = await confirm({
        title: translate('drive.moveFolderToTrash'),
        message: translate('drive.trashFolderConfirm', { name: folder.name }),
        confirmLabel: translate('drive.moveToTrash'),
        variant: 'danger',
      })
      if (!ok || !canLeaveDrive()) return undefined
      setError(null)
      try {
        await deleteFolderMut.mutateAsync(folder.id)
      } catch (err) {
        setError(errorMessage(err, translate('errors.deleteFailed')))
      }
    },
    [deleteFolderMut, confirm, translate]
  )

  const handleDeleteFile = useCallback(
    async (file: DriveFile) => {
      if (!canLeaveDrive()) return
      const ok = await confirm({
        title: translate('drive.moveFileToTrash'),
        message: translate('drive.trashFileConfirm', { name: file.name }),
        confirmLabel: translate('drive.moveToTrash'),
        variant: 'danger',
      })
      if (!ok || !canLeaveDrive()) return undefined
      setError(null)
      try {
        await deleteFileMut.mutateAsync(file.id)
      } catch (err) {
        setError(errorMessage(err, translate('errors.deleteFailed')))
      }
    },
    [deleteFileMut, confirm, translate]
  )

  const handleBulkDelete = useCallback(async () => {
    if (!canLeaveDrive()) return
    const folderIds = Array.from(selectedFolderIds)
    const fileIds = Array.from(selectedFileIds)
    const total = folderIds.length + fileIds.length
    if (total === 0) return undefined
    const parts: string[] = []
    if (folderIds.length > 0)
      parts.push(translate('common.folderCount', { count: folderIds.length }))
    if (fileIds.length > 0) parts.push(translate('common.fileCount', { count: fileIds.length }))
    const ok = await confirm({
      title: translate('drive.moveSelectionToTrash'),
      message: translate('drive.trashSelectionConfirm', { items: parts.join(' + ') }),
      confirmLabel: translate('drive.moveToTrash'),
      variant: 'danger',
    })
    if (!ok || !canLeaveDrive()) return undefined
    setError(null)
    try {
      await Promise.all(folderIds.map((id) => deleteFolderMut.mutateAsync(id)))
      await Promise.all(fileIds.map((id) => deleteFileMut.mutateAsync(id)))
      clearSelection()
    } catch (err) {
      setError(errorMessage(err, translate('errors.bulkDeleteFailed')))
    }
  }, [
    selectedFolderIds,
    selectedFileIds,
    deleteFolderMut,
    deleteFileMut,
    confirm,
    clearSelection,
    translate,
  ])

  const handleBulkMove = useCallback(() => {
    const folderIds = Array.from(selectedFolderIds)
    const fileIds = Array.from(selectedFileIds)
    if (folderIds.length + fileIds.length === 0) return undefined
    const data = childrenQuery.data
    const folderById = new Map((data?.folders ?? []).map((f) => [f.id, f]))
    const fileById = new Map((data?.files ?? []).map((f) => [f.id, f]))
    const sources: MoveSource[] = []
    for (const id of folderIds) {
      const f = folderById.get(id)
      if (f) sources.push({ kind: 'folder', id, name: f.name })
    }
    for (const id of fileIds) {
      const f = fileById.get(id)
      if (f) sources.push({ kind: 'file', id, name: f.name })
    }
    if (sources.length === 0) return undefined
    const currentId = data?.folder.id ?? 'root'
    const currentParentId = currentId === 'root' ? null : currentId
    setError(null)
    setMoveTarget({ sources, currentParentId })
  }, [selectedFolderIds, selectedFileIds, childrenQuery.data])

  const handleBulkDownload = useCallback(() => {
    const fileIds = Array.from(selectedFileIds)
    fileIds.forEach((id, i) => {
      window.setTimeout(() => {
        void downloadFile(id)
      }, i * 80)
    })
  }, [selectedFileIds])

  useEffect(() => {
    clearSelection()
  }, [folderId, clearSelection])

  const data = childrenQuery.data
  const folder = data?.folder ?? ROOT_FOLDER_STUB
  const breadcrumb = data?.breadcrumb ?? [ROOT_FOLDER_STUB]
  const foldersRaw = data?.folders ?? []
  const filesRaw = data?.files ?? []
  const folders = [...foldersRaw].sort((a, b) => {
    if (sortBy === 'modified') {
      const cmp = a.updatedAt.localeCompare(b.updatedAt)
      return sortDir === 'asc' ? cmp : -cmp
    }
    const cmp = a.name.localeCompare(b.name)
    return sortDir === 'asc' ? cmp : -cmp
  })
  const files = [...filesRaw].sort((a, b) => {
    let cmp: number
    if (sortBy === 'modified') {
      cmp = a.updatedAt.localeCompare(b.updatedAt)
    } else if (sortBy === 'size') {
      cmp = a.sizeBytes - b.sizeBytes
    } else {
      cmp = a.name.localeCompare(b.name)
    }
    return sortDir === 'asc' ? cmp : -cmp
  })

  return {
    folder,
    breadcrumb,
    folders,
    files,
    loading: childrenQuery.isLoading,
    error: error ?? (childrenQuery.error ? errorMessage(childrenQuery.error) : null),
    busy:
      createFolder.isPending ||
      createEditableFile.isPending ||
      updateFolder.isPending ||
      deleteFolderMut.isPending ||
      uploadMut.isPending ||
      updateFileMut.isPending ||
      moveFileMut.isPending ||
      deleteFileMut.isPending,
    dragActive,
    uploadProgress,
    renaming: renameTarget?.id ?? null,
    draft,
    setDraft,
    creating,
    createDraft,
    setCreateDraft,
    handleNewDocument,
    handleNewSheet,
    handleNewDiagram,
    handleNewJson,
    handleNewMd,
    handleNewNotebook,
    handleStartCreate,
    handleCancelCreate,
    handleCommitCreate,
    moveTarget,
    handleCancelMove,
    handleConfirmMove,
    pickFiles,
    handleOpenFolder,
    handleStartRename,
    commitRename,
    cancelRename,
    renameItem,
    handleMoveFolder,
    handleMoveFile,
    handleDeleteFolder,
    handleDeleteFile,
    viewMode,
    setViewMode,
    sortBy,
    sortDir,
    setSortBy,
    setSortDir,
    selectedFolderIds,
    selectedFileIds,
    toggleFolderSelection,
    toggleFileSelection,
    clearSelection,
    handleBulkDelete,
    handleBulkDownload,
    handleBulkMove,
  }
}
