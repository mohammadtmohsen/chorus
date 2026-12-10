import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readTopLevel } from './git.js'

export interface Repo {
  readonly id: string
  readonly root: string
  readonly name: string
  readonly worktreeOf: string | null
}

export interface DiscoveredRepos {
  readonly shape: 'single' | 'multi'
  readonly rootInWorkTree: boolean
  readonly root: Repo | null
  readonly checkouts: readonly Repo[]
  readonly repos: readonly Repo[]
}

const DISCOVERY_CONCURRENCY = 8

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  each: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await each(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function directChildren(realRoot: string): Promise<readonly string[]> {
  let names: string[]
  try {
    names = (await readdir(realRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const reals = await mapLimit(names, DISCOVERY_CONCURRENCY, (name) =>
    realOrNull(join(realRoot, name))
  )
  const inside = reals.filter((real): real is string => real !== null && dirname(real) === realRoot)
  return [...new Set(inside)]
}

async function isOwnCheckout(real: string): Promise<boolean> {
  if (!(await exists(join(real, '.git')))) return false
  const top = await readTopLevel({ cwd: real })
  return top !== null && (await realOrNull(top)) === real
}

export async function discoverRepos(
  root: string,
  keyOf: (path: string) => string
): Promise<DiscoveredRepos> {
  const realRoot = await realOrNull(root)
  if (realRoot === null) {
    return { shape: 'single', rootInWorkTree: false, root: null, checkouts: [], repos: [] }
  }
  const repoAt = (real: string): Repo => ({
    id: keyOf(real),
    root: real,
    name: basename(real),
    worktreeOf: null,
  })
  const rootRepo = repoAt(realRoot)
  if ((await readTopLevel({ cwd: realRoot })) !== null) {
    return {
      shape: 'single',
      rootInWorkTree: true,
      root: rootRepo,
      checkouts: [],
      repos: [rootRepo],
    }
  }

  const candidates = await directChildren(realRoot)
  const verified = await mapLimit(candidates, DISCOVERY_CONCURRENCY, async (real) =>
    (await isOwnCheckout(real)) ? real : null
  )
  const found = new Map<string, Repo>()
  for (const real of verified) {
    if (real === null) continue
    const repo = repoAt(real)
    if (!found.has(repo.id)) found.set(repo.id, repo)
  }
  const checkouts = [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  const shape = checkouts.length >= 2 ? 'multi' : 'single'
  return {
    shape,
    rootInWorkTree: false,
    root: rootRepo,
    checkouts,
    repos: shape === 'multi' ? checkouts : [rootRepo],
  }
}
