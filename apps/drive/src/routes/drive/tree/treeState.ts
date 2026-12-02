const STORAGE_KEY = 'flowdrive.tree.expanded'

const MAX_STORED = 500

const VALID_ID = /^(root|[a-f\d]{24})$/i

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const readExpanded = (): Set<string> => {
  const store = storage()
  if (!store) return new Set(['root'])
  try {
    const raw = store.getItem(STORAGE_KEY)
    if (!raw) return new Set(['root'])
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set(['root'])
    const ids = parsed.filter((v): v is string => typeof v === 'string' && VALID_ID.test(v))
    return new Set(['root', ...ids])
  } catch {
    return new Set(['root'])
  }
}

export const writeExpanded = (ids: ReadonlySet<string>): void => {
  const store = storage()
  if (!store) return undefined
  try {
    store.setItem(STORAGE_KEY, JSON.stringify([...ids].slice(0, MAX_STORED)))
  } catch {
    return undefined
  }
}

export const toggleExpanded = (ids: ReadonlySet<string>, id: string): Set<string> => {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

export const expandPath = (
  ids: ReadonlySet<string>,
  path: readonly string[]
): ReadonlySet<string> => {
  const missing = path.filter((id) => !ids.has(id))
  if (missing.length === 0) return ids
  return new Set([...ids, ...missing])
}
