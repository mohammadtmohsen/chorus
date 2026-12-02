import { TranslatedError } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

export type DriveViewMode = 'cards' | 'table'
export type DriveSortKey = 'name' | 'modified' | 'size'
export type DriveSortDir = 'asc' | 'desc'

interface DriveViewValue {
  viewMode: DriveViewMode
  setViewMode: (next: DriveViewMode) => void
  sortBy: DriveSortKey
  setSortBy: (next: DriveSortKey) => void
  sortDir: DriveSortDir
  setSortDir: (next: DriveSortDir) => void
  trashOpen: boolean
  openTrash: () => void
  closeTrash: () => void
}

const KEY_VIEW = 'drive.viewMode'
const KEY_SORT_BY = 'drive.sortBy'
const KEY_SORT_DIR = 'drive.sortDir'

const read = (key: string): string | null => {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string): void => {
  if (typeof window === 'undefined') return undefined
  try {
    window.localStorage.setItem(key, value)
  } catch {
    return undefined
  }
}

const Ctx = createContext<DriveViewValue | null>(null)

export const DriveViewProvider = ({ children }: { children: ReactNode }) => {
  const [viewMode, setViewModeState] = useState<DriveViewMode>(() =>
    read(KEY_VIEW) === 'table' ? 'table' : 'cards'
  )
  const [sortBy, setSortByState] = useState<DriveSortKey>(() => {
    const v = read(KEY_SORT_BY)
    return v === 'modified' || v === 'size' ? v : 'name'
  })
  const [sortDir, setSortDirState] = useState<DriveSortDir>(() =>
    read(KEY_SORT_DIR) === 'desc' ? 'desc' : 'asc'
  )

  const setViewMode = useCallback((next: DriveViewMode) => {
    setViewModeState(next)
    write(KEY_VIEW, next)
  }, [])
  const setSortBy = useCallback((next: DriveSortKey) => {
    setSortByState(next)
    write(KEY_SORT_BY, next)
  }, [])
  const setSortDir = useCallback((next: DriveSortDir) => {
    setSortDirState(next)
    write(KEY_SORT_DIR, next)
  }, [])

  const [trashOpen, setTrashOpen] = useState(false)
  const openTrash = useCallback(() => {
    setTrashOpen(true)
  }, [])
  const closeTrash = useCallback(() => {
    setTrashOpen(false)
  }, [])

  const value = useMemo<DriveViewValue>(
    () => ({
      viewMode,
      setViewMode,
      sortBy,
      setSortBy,
      sortDir,
      setSortDir,
      trashOpen,
      openTrash,
      closeTrash,
    }),
    [
      viewMode,
      setViewMode,
      sortBy,
      setSortBy,
      sortDir,
      setSortDir,
      trashOpen,
      openTrash,
      closeTrash,
    ]
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useDriveView = (): DriveViewValue => {
  const { t: translate } = useTranslation()
  const ctx = useContext(Ctx)
  if (!ctx) throw new TranslatedError(translate('errors.driveViewProviderMissing'))
  return ctx
}
