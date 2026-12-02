import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from '@/routing/navigation'
import { driveHref, fileHref, parseFolder } from '@/routing/search'
import {
  useAllDriveFolders,
  useCreateEditableFile,
  useCreateFolder,
  useDriveRecent,
  useDriveSearch,
  useUploadFiles,
} from '@/queries/driveQueries/driveQueries'
import { toast } from '@/utils/toast/toast'
import { useDriveView } from '../driveView'
import { freeFolderName } from '../tree/useTreeActions'
import {
  ACTION_COLUMNS,
  actionStartOf,
  buildActions,
  buildItems,
  moveIndex,
  tokenize,
  type PaletteItem,
  type PaletteMove,
  type PaletteRun,
} from './paletteItems'

const SEARCH_LIMIT = 50
const RECENT_LIMIT = 12
const DEBOUNCE_MS = 120

const toFolderRef = (id: string): string | null => (id === 'root' ? null : id)

const message = (err: unknown, fallback: string): string => errorMessage(err, fallback)

const pickFiles = (onPick: (files: File[]) => void): void => {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    if (files.length > 0) onPick(files)
  })
  input.click()
}

export interface CommandPaletteState {
  query: string
  setQuery: (next: string) => void
  items: PaletteItem[]
  activeIndex: number
  setActiveIndex: (next: number) => void
  move: (dir: PaletteMove) => void
  run: (item: PaletteItem) => void
  searching: boolean
  loading: boolean
}

export const useCommandPalette = (onClose: () => void): CommandPaletteState => {
  const { t: translate } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const targetFolderId = parseFolder(searchParams) ?? 'root'
  const { openTrash } = useDriveView()

  const [query, setQuery] = useState('')
  const [committed, setCommitted] = useState('')

  useEffect(() => {
    const id = window.setTimeout(() => {
      setCommitted(query.trim())
    }, DEBOUNCE_MS)
    return () => {
      window.clearTimeout(id)
    }
  }, [query])

  const searching = committed.length > 0
  const results = useDriveSearch({ q: committed, limit: SEARCH_LIMIT }, searching)
  const recent = useDriveRecent(RECENT_LIMIT)
  const allFolders = useAllDriveFolders()

  const createFolderMut = useCreateFolder()
  const createFileMut = useCreateEditableFile()
  const uploadMut = useUploadFiles()

  const tokens = useMemo(() => tokenize(committed), [committed])
  const actions = useMemo(() => buildActions(), [])

  const items = useMemo(
    () =>
      buildItems({
        tokens,
        actions,
        allFolders: allFolders.data ?? [],
        matchedFolders: results.data?.folders ?? [],
        matchedFiles: results.data?.files ?? [],
        recent: recent.data ?? [],
      }),
    [tokens, actions, allFolders.data, results.data, recent.data]
  )

  const [activeIndex, setActiveIndex] = useState(0)
  useEffect(() => {
    setActiveIndex(0)
  }, [items])

  const actionStart = useMemo(() => actionStartOf(items), [items])

  const move = useCallback(
    (dir: PaletteMove) => {
      setActiveIndex((i) =>
        moveIndex(i, dir, {
          length: items.length,
          actionStart,
          columns: ACTION_COLUMNS,
        })
      )
    },
    [items.length, actionStart]
  )

  const runAction = useCallback(
    (action: PaletteRun) => {
      switch (action.type) {
        case 'newFolder':
          onClose()
          void (async () => {
            try {
              const name = await freeFolderName(targetFolderId)
              const folder = await createFolderMut.mutateAsync({
                parentId: toFolderRef(targetFolderId),
                name,
              })
              router.push(driveHref(folder.id))
            } catch (err) {
              toast.error(message(err, translate('errors.createFolderFailed')))
            }
          })()
          return undefined
        case 'newFile':
          onClose()
          void (async () => {
            try {
              const file = await createFileMut.mutateAsync({
                folderId: toFolderRef(targetFolderId),
                name: translate('defaults.untitled'),
                kind: action.kind,
              })
              router.push(fileHref(file.id))
            } catch (err) {
              toast.error(message(err, translate('errors.createFileFailed')))
            }
          })()
          return undefined
        case 'upload':
          onClose()
          pickFiles((files) => {
            void (async () => {
              try {
                const created = await uploadMut.mutateAsync({
                  folderId: toFolderRef(targetFolderId),
                  files,
                })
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
          })
          return undefined
        case 'goDrive':
          onClose()
          router.push(driveHref(null))
          return undefined
        case 'openTrash':
          onClose()
          openTrash()
          return undefined
      }
    },
    [
      onClose,
      targetFolderId,
      createFolderMut,
      createFileMut,
      uploadMut,
      router,
      openTrash,
      translate,
    ]
  )

  const run = useCallback(
    (item: PaletteItem) => {
      if (item.kind === 'action') {
        runAction(item.action.run)
        return undefined
      }
      onClose()
      router.push(item.kind === 'file' ? fileHref(item.id) : driveHref(item.id))
    },
    [runAction, onClose, router]
  )

  return {
    query,
    setQuery,
    items,
    activeIndex,
    setActiveIndex,
    move,
    run,
    searching,
    loading: searching && results.isFetching,
  }
}
