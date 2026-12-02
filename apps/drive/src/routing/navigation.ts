import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { useMemo, useSyncExternalStore } from 'react'

export interface DriveLocation {
  pathname: string
  search: string
  id: string
}

export const parseDriveLocation = (href: string): DriveLocation => {
  const url = new URL(href)
  const pathname = url.pathname === '/' ? '/drive' : url.pathname
  const match = /^\/drive\/([^/]+)\/?$/.exec(pathname)
  let id: string
  try {
    id = match?.[1] ? decodeURIComponent(match[1]) : ''
  } catch {
    id = ''
  }
  return { pathname, search: url.search, id }
}

export const resolveDriveHref = (href: string, current: string): string => {
  const from = new URL(current)
  const url = new URL(href, from)
  if (
    url.protocol !== from.protocol ||
    url.host !== from.host ||
    !/^\/drive(?:\/[^/]+)?\/?$/.test(url.pathname)
  ) {
    throw new TranslatedError(i18n.t('errors.navigationOutsideDrive'))
  }
  return `${url.pathname}${url.search}${url.hash}`
}

const changed = new EventTarget()
const blockers = new Set<() => boolean>()
const HISTORY_KEY = '__chorusDriveHistory'
interface HistoryPosition {
  owner: string
  position: number
}
interface HistorySurface extends HistoryPosition {
  href: string
  restoring: number | null
}
const surfaces = new WeakMap<Window, HistorySurface>()

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const historyPosition = (state: unknown): HistoryPosition | null => {
  if (!isRecord(state)) return null
  const value = state[HISTORY_KEY]
  if (
    !isRecord(value) ||
    typeof value['owner'] !== 'string' ||
    value['owner'] === '' ||
    typeof value['position'] !== 'number' ||
    !Number.isSafeInteger(value['position']) ||
    value['position'] < 0
  )
    return null
  return { owner: value['owner'], position: value['position'] }
}
const claimHistoryEntry = (surface: Window): HistoryPosition => {
  const existingState: unknown = surface.history.state
  const position = { owner: crypto.randomUUID(), position: 0 }
  surface.history.replaceState(
    { ...(isRecord(existingState) ? existingState : {}), [HISTORY_KEY]: position },
    '',
    surface.location.href
  )
  return position
}

export const registerNavigationBlocker = (canLeave: () => boolean): (() => void) => {
  blockers.add(canLeave)
  return () => {
    blockers.delete(canLeave)
  }
}

export const canLeaveDrive = (): boolean => {
  for (const canLeave of blockers) if (!canLeave()) return false
  return true
}

const historySurface = (): HistorySurface => {
  const surface = window
  const existing = surfaces.get(surface)
  if (existing) return existing
  const initial = historyPosition(surface.history.state) ?? claimHistoryEntry(surface)
  const current: HistorySurface = { ...initial, href: surface.location.href, restoring: null }
  surfaces.set(surface, current)
  surface.addEventListener('beforeunload', (event) => {
    if (canLeaveDrive()) return
    event.preventDefault()
  })
  surface.addEventListener('popstate', () => {
    const target = historyPosition(surface.history.state)
    const owned = target?.owner === current.owner ? target : null
    if (current.restoring !== null) {
      if (owned?.position === current.restoring) {
        current.restoring = null
        current.href = surface.location.href
      } else if (owned) {
        surface.history.go(current.restoring - owned.position)
      }
      return
    }
    if (!canLeaveDrive()) {
      if (owned && owned.position !== current.position) {
        current.restoring = current.position
        surface.history.go(current.position - owned.position)
      }
      return
    }
    const next = owned ?? claimHistoryEntry(surface)
    current.owner = next.owner
    current.position = next.position
    current.href = surface.location.href
    changed.dispatchEvent(new Event('change'))
  })
  return current
}

const subscribe = (listener: () => void): (() => void) => {
  historySurface()
  changed.addEventListener('change', listener)
  return () => {
    changed.removeEventListener('change', listener)
  }
}
const snapshot = (): string => historySurface().href
const useLocation = (): DriveLocation => {
  const href = useSyncExternalStore(subscribe, snapshot)
  return useMemo(() => parseDriveLocation(href), [href])
}

export const navigateDrive = (href: string): void => {
  const current = historySurface()
  const target = resolveDriveHref(href, current.href)
  if (current.restoring !== null || !canLeaveDrive()) return
  const nextPosition = current.position + 1
  window.history.pushState(
    { [HISTORY_KEY]: { owner: current.owner, position: nextPosition } },
    '',
    target
  )
  current.position = nextPosition
  current.href = window.location.href
  changed.dispatchEvent(new Event('change'))
}
const router = { push: navigateDrive }
export const useRouter = () => router
export const useParams = (): { id: string } => ({ id: useLocation().id })
export const usePathname = (): string => useLocation().pathname
export const useSearchParams = (): URLSearchParams => {
  const search = useLocation().search
  return useMemo(() => new URLSearchParams(search), [search])
}
