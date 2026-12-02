import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canLeaveDrive,
  navigateDrive,
  parseDriveLocation,
  registerNavigationBlocker,
  resolveDriveHref,
} from './navigation'

interface HistoryEntry {
  url: string
  state: unknown
}
interface HistoryPort {
  readonly state: unknown
  pushState: (state: unknown, title: string, href: string) => void
  replaceState: (state: unknown, title: string, href: string) => void
  go: (delta: number) => void
}
class BrowserSurface extends EventTarget {
  readonly location: { href: string }
  readonly history: HistoryPort
  readonly entries: HistoryEntry[]
  readonly goCalls: number[] = []
  index = 0
  pushes = 0

  constructor(href: string, initialState: unknown = null) {
    super()
    this.location = { href }
    this.entries = [{ url: href, state: initialState }]
    const readState = (): unknown => this.entries[this.index]?.state
    this.history = {
      get state() {
        return readState()
      },
      pushState: (state, _title, next) => {
        const url = new URL(next, this.location.href).href
        this.entries.splice(this.index + 1, Number.POSITIVE_INFINITY, {
          url,
          state: structuredClone(state),
        })
        this.index += 1
        this.location.href = url
        this.pushes += 1
      },
      replaceState: (state, _title, next) => {
        const url = new URL(next, this.location.href).href
        this.entries[this.index] = { url, state: structuredClone(state) }
        this.location.href = url
      },
      go: (delta) => {
        this.goCalls.push(delta)
        this.traverse(delta)
      },
    }
  }

  traverse(delta: number): void {
    const nextIndex = this.index + delta
    const entry = this.entries[nextIndex]
    if (!entry) return
    this.index = nextIndex
    this.location.href = entry.url
    this.dispatchEvent(new Event('popstate'))
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('Drive history routing', () => {
  it('preserves deep file routes and folder search on reload', () => {
    expect(parseDriveLocation('chorus-drive://app/drive/a%20b?q=word')).toEqual({
      pathname: '/drive/a%20b',
      search: '?q=word',
      id: 'a b',
    })
    expect(parseDriveLocation('chorus-drive://app/').pathname).toBe('/drive')
    expect(resolveDriveHref('/drive?folder=abc&q=word', 'chorus-drive://app/drive/id')).toBe(
      '/drive?folder=abc&q=word'
    )
  })
  it('refuses navigation outside the Drive origin and route tree', () => {
    expect(() => resolveDriveHref('https://example.com', 'chorus-drive://app/drive')).toThrow()
    expect(() => resolveDriveHref('/other', 'chorus-drive://app/drive')).toThrow()
  })
  it('keeps invalid drafts mounted on clicks, local trash guards, and unload until corrected', () => {
    const surface = new BrowserSurface('chorus-drive://app/drive/notebook', {
      foreign: 'preserved',
    })
    vi.stubGlobal('window', surface)
    let valid = false
    const stop = registerNavigationBlocker(() => valid)
    try {
      navigateDrive('/drive')
      expect(surface.location.href).toBe('chorus-drive://app/drive/notebook')
      expect(surface.pushes).toBe(0)
      expect(surface.entries[0]?.state).toMatchObject({ foreign: 'preserved' })
      expect(canLeaveDrive()).toBe(false)
      const blockedUnload = new Event('beforeunload', { cancelable: true })
      surface.dispatchEvent(blockedUnload)
      expect(blockedUnload.defaultPrevented).toBe(true)
      valid = true
      const allowedUnload = new Event('beforeunload', { cancelable: true })
      surface.dispatchEvent(allowedUnload)
      expect(allowedUnload.defaultPrevented).toBe(false)
      navigateDrive('/drive')
      expect(surface.location.href).toBe('chorus-drive://app/drive')
    } finally {
      stop()
    }
  })
  it('reverses denied multi-entry back and forward traversals without changing the stack', () => {
    const surface = new BrowserSurface('chorus-drive://app/drive')
    vi.stubGlobal('window', surface)
    navigateDrive('/drive/first')
    navigateDrive('/drive/second')
    navigateDrive('/drive/third')
    const entries = structuredClone(surface.entries)
    const pushes = surface.pushes
    let valid = false
    let checks = 0
    const stop = registerNavigationBlocker(() => {
      checks += 1
      return valid
    })
    try {
      surface.traverse(-2)
      expect(surface.index).toBe(3)
      expect(surface.goCalls).toEqual([2])
      expect(checks).toBe(1)
      expect(surface.entries).toEqual(entries)
      expect(surface.pushes).toBe(pushes)
      valid = true
      surface.traverse(-2)
      expect(surface.index).toBe(1)
      valid = false
      surface.traverse(2)
      expect(surface.index).toBe(1)
      expect(surface.goCalls).toEqual([2, -2])
      expect(surface.entries).toEqual(entries)
      expect(surface.pushes).toBe(pushes)
    } finally {
      stop()
    }
  })
})
