import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { readTopLevel, readWorktrees } from './git.js'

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
  readonly worktrees: readonly Repo[]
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

function inside(realRoot: string, real: string): boolean {
  return real.startsWith(realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`)
}

async function worktreesOf(
  checkout: string,
  realRoot: string,
  keyOf: (path: string) => string
): Promise<readonly Repo[]> {
  const listed = await readWorktrees({ cwd: checkout })
  if (listed === null || listed.length === 0) return []
  const [main, ...linked] = listed
  const mainReal = main === undefined || main.bare ? null : await realOrNull(main.path)
  const reals = await mapLimit(
    linked.filter((entry) => !entry.bare && !entry.prunable),
    DISCOVERY_CONCURRENCY,
    (entry) => realOrNull(entry.path)
  )
  return reals.flatMap((real) =>
    real === null || real === mainReal || !inside(realRoot, real)
      ? []
      : [
          {
            id: keyOf(real),
            root: real,
            name: basename(real),
            worktreeOf: mainReal === null ? null : keyOf(mainReal),
          },
        ]
  )
}

export function arrangeRepos(mains: readonly Repo[], worktrees: readonly Repo[]): readonly Repo[] {
  const linked = new Map(worktrees.map((repo) => [repo.id, repo]))
  const all = new Map<string, Repo>()
  for (const repo of mains) {
    const worktree = linked.get(repo.id)
    all.set(repo.id, worktree === undefined ? repo : { ...repo, worktreeOf: worktree.worktreeOf })
  }
  for (const repo of worktrees) if (!all.has(repo.id)) all.set(repo.id, repo)
  const groupOf = (repo: Repo): string => {
    const main = repo.worktreeOf === null ? undefined : all.get(repo.worktreeOf)
    return main?.name ?? repo.name
  }
  return [...all.values()].sort(
    (a, b) =>
      groupOf(a).localeCompare(groupOf(b)) ||
      Number(a.worktreeOf !== null && all.has(a.worktreeOf)) -
        Number(b.worktreeOf !== null && all.has(b.worktreeOf)) ||
      a.name.localeCompare(b.name)
  )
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
    return {
      shape: 'single',
      rootInWorkTree: false,
      root: null,
      checkouts: [],
      worktrees: [],
      repos: [],
    }
  }
  const repoAt = (real: string): Repo => ({
    id: keyOf(real),
    root: real,
    name: basename(real),
    worktreeOf: null,
  })
  const rootRepo = repoAt(realRoot)
  if ((await readTopLevel({ cwd: realRoot })) !== null) {
    const worktrees = await worktreesOf(realRoot, realRoot, keyOf)
    return {
      shape: 'single',
      rootInWorkTree: true,
      root: rootRepo,
      checkouts: [],
      worktrees,
      repos: arrangeRepos([rootRepo], worktrees),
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
  const listed = await mapLimit(checkouts, DISCOVERY_CONCURRENCY, (checkout) =>
    worktreesOf(checkout.root, realRoot, keyOf)
  )
  const worktrees = [...new Map(listed.flat().map((repo) => [repo.id, repo])).values()]
  return {
    shape,
    rootInWorkTree: false,
    root: rootRepo,
    checkouts,
    worktrees,
    repos: shape === 'multi' ? arrangeRepos(checkouts, worktrees) : [rootRepo],
  }
}
