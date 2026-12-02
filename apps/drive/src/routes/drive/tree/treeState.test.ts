import { afterEach, describe, expect, it } from 'vitest'
import { expandPath, readExpanded, toggleExpanded, writeExpanded } from './treeState'

const KEY = 'flowdrive.tree.expanded'
const ID_A = 'a'.repeat(24)
const ID_B = 'b'.repeat(24)

const memoryStorage = (): Storage => {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => {
      map.clear()
    },
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k)
    },
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
  }
}

const install = (value: Storage | (() => never)): void => {
  Object.defineProperty(globalThis, 'localStorage', {
    ...(typeof value === 'function' ? { get: value } : { value }),
    configurable: true,
  })
}

const uninstall = (): void => {
  Reflect.deleteProperty(globalThis, 'localStorage')
}

afterEach(uninstall)

describe('readExpanded', () => {
  it('defaults to the root being open', () => {
    install(memoryStorage())
    expect([...readExpanded()]).toEqual(['root'])
  })

  it('restores persisted ids, always including the root', () => {
    const store = memoryStorage()
    store.setItem(KEY, JSON.stringify([ID_A, ID_B]))
    install(store)
    expect([...readExpanded()].sort()).toEqual([ID_A, ID_B, 'root'].sort())
  })

  it.each([
    ['not json', '{{{'],
    ['an object, not an array', '{"a":1}'],
    ['a bare number', '42'],
    ['null', 'null'],
  ])('falls back to the default when the payload is %s', (_label, raw) => {
    const store = memoryStorage()
    store.setItem(KEY, raw)
    install(store)
    expect([...readExpanded()]).toEqual(['root'])
  })

  it('drops entries that are not folder ids', () => {
    const store = memoryStorage()
    store.setItem(KEY, JSON.stringify([ID_A, 'nope', 42, null, '../../etc', '']))
    install(store)
    expect([...readExpanded()].sort()).toEqual([ID_A, 'root'].sort())
  })

  it('survives localStorage itself throwing', () => {
    install(() => {
      throw new Error('SecurityError')
    })
    expect(() => readExpanded()).not.toThrow()
    expect([...readExpanded()]).toEqual(['root'])
  })

  it('returns the default when there is no storage at all', () => {
    uninstall()
    expect([...readExpanded()]).toEqual(['root'])
  })
})

describe('writeExpanded', () => {
  it('persists the set', () => {
    const store = memoryStorage()
    install(store)
    writeExpanded(new Set(['root', ID_A]))
    expect(JSON.parse(store.getItem(KEY) ?? '[]')).toEqual(['root', ID_A])
  })

  it('caps how much it stores', () => {
    const store = memoryStorage()
    install(store)
    const many = new Set(Array.from({ length: 900 }, (_, i) => `id${String(i)}`))
    writeExpanded(many)
    const stored: unknown = JSON.parse(store.getItem(KEY) ?? '[]')
    expect(Array.isArray(stored) && stored.length).toBe(500)
  })

  it('is a no-op when storage is unavailable or full', () => {
    uninstall()
    expect(() => {
      writeExpanded(new Set(['root']))
    }).not.toThrow()

    const full = memoryStorage()
    full.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    install(full)
    expect(() => {
      writeExpanded(new Set(['root']))
    }).not.toThrow()
  })
})

describe('toggleExpanded', () => {
  it('adds a missing id and removes a present one', () => {
    const base: ReadonlySet<string> = new Set(['root'])
    const opened = toggleExpanded(base, ID_A)
    expect([...opened].sort()).toEqual([ID_A, 'root'].sort())
    expect([...toggleExpanded(opened, ID_A)]).toEqual(['root'])
  })

  it('never mutates the input', () => {
    const base = new Set(['root'])
    toggleExpanded(base, ID_A)
    expect([...base]).toEqual(['root'])
  })
})

describe('expandPath', () => {
  it('adds every missing ancestor', () => {
    const next = expandPath(new Set(['root']), ['root', ID_A, ID_B])
    expect([...next].sort()).toEqual([ID_A, ID_B, 'root'].sort())
  })

  it('returns the SAME set when nothing is missing', () => {
    const base: ReadonlySet<string> = new Set(['root', ID_A])
    expect(expandPath(base, ['root', ID_A])).toBe(base)
    expect(expandPath(base, [])).toBe(base)
  })

  it('returns a new set when something is missing', () => {
    const base: ReadonlySet<string> = new Set(['root'])
    expect(expandPath(base, ['root', ID_A])).not.toBe(base)
  })
})
