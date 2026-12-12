import { readFileSync, statSync, watch } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { LOCAL_HOST } from '@chorus/event-store'
import {
  arrangeRepos,
  mapLimit,
  readStatus,
  type DiscoveredRepos,
  type Repo,
} from '@chorus/workspace'
import type { RepoInfo, ReposState } from '../shared/repos-ipc.js'
import type { FolderHold, FolderOwner } from '../shared/traffic-ipc.js'

export interface RepoStatus {
  readonly branch: string | null
  readonly changed: number
  readonly ahead: number | null
  readonly behind: number | null
}

export interface ProjectReposDeps {
  readonly project: (
    projectId: string
  ) => { readonly host: string; readonly canonicalRoot: string } | null
  readonly isClosed: (projectId: string) => boolean
  readonly keyOf: (path: string) => string
  readonly discover: (root: string) => Promise<DiscoveredRepos>
  readonly status: (root: string) => Promise<RepoStatus | null>
  readonly watch: (root: string, onChange: () => void) => (() => void) | null
  readonly watchGit?: (
    root: string,
    onChange: () => void,
    onError: () => void
  ) => (() => void) | null
  readonly setUp?: (projectId: string, worktree: Repo, main: Repo) => void
  readonly refreshDelayMs?: number
  readonly pollMs?: number
}

export type RepoResolution =
  | {
      readonly kind: 'repo'
      readonly repo: Repo
      readonly atRoot: boolean
      readonly projectRoot: string
    }
  | { readonly kind: 'repo-required' }
  | { readonly kind: 'unknown-repo' }

export type ReposListener = (projectId: string, state: ReposState) => void

export function unitKey(projectId: string, repo: string | undefined): string {
  return repo === undefined ? projectId : `${projectId}\u0000${repo}`
}

export type HoldCheck = () => FolderHold | null

const HOLD_ORDER: readonly FolderHold[] = ['proxy', 'run', 'capture']

export interface FolderLeaseOwner {
  readonly projectId: string
  readonly hold: FolderHold
  readonly listens: boolean
}

export interface FolderRefusal {
  readonly owner: FolderOwner | null
}

export const refusalOwner = (refusal: FolderRefusal | null): { readonly owner?: FolderOwner } => {
  const owner = refusal?.owner ?? null
  return owner === null ? {} : { owner }
}

export interface FolderLease {
  readonly acquire: (
    projectId: string,
    repo: string | undefined,
    check: HoldCheck
  ) => FolderRefusal | null
  readonly release: (projectId: string, repo: string | undefined) => void
}

export class FolderLeases {
  private readonly held = new Map<
    string,
    { readonly projectId: string; readonly holders: Map<string, HoldCheck> }
  >()

  acquire(
    folder: string,
    projectId: string,
    holder: string,
    check: HoldCheck
  ): FolderLeaseOwner | null {
    const owner = this.ownerOf(folder, projectId)
    if (owner !== null) return owner
    const lease = this.held.get(folder)
    if (lease === undefined) {
      this.held.set(folder, { projectId, holders: new Map([[holder, check]]) })
    } else {
      lease.holders.set(holder, check)
    }
    return null
  }

  release(projectId: string, holder: string): void {
    for (const [folder, lease] of [...this.held]) {
      if (lease.projectId !== projectId || !lease.holders.delete(holder)) continue
      if (lease.holders.size === 0) this.held.delete(folder)
    }
  }

  ownerOf(folder: string, projectId: string): FolderLeaseOwner | null {
    const lease = this.held.get(folder)
    if (lease === undefined || lease.projectId === projectId) return null
    const holds: FolderHold[] = []
    for (const [holder, check] of [...lease.holders]) {
      const hold = check()
      if (hold === null) lease.holders.delete(holder)
      else holds.push(hold)
    }
    const hold = HOLD_ORDER.find((each) => holds.includes(each))
    if (hold !== undefined) {
      return { projectId: lease.projectId, hold, listens: holds.some((each) => each !== 'run') }
    }
    this.held.delete(folder)
    return null
  }
}

interface Entry {
  readonly projectId: string
  readonly root: string
  readonly local: boolean
  readonly shape: 'single' | 'multi'
  readonly rootInWorkTree: boolean
  repos: readonly Repo[]
  infos: readonly RepoInfo[]
  reshaped: boolean
  stop: (() => void) | null
  readonly gitStops: Map<string, () => void>
  poll: ReturnType<typeof setInterval> | null
  refreshing: Promise<void> | null
  again: boolean
}

const EMPTY_STATE: ReposState = { shape: 'single', reshaped: false, repos: [] }
const STATUS_CONCURRENCY = 8
const POLL_MS = 30_000

const tracksInfos = (shape: 'single' | 'multi', repos: readonly Repo[]): boolean =>
  shape === 'multi' || repos.length >= 2

export async function readRepoStatus(root: string): Promise<RepoStatus | null> {
  const status = await readStatus({ cwd: root, optionalLocks: false })
  if (!status.ok) return null
  const { branch, upstream, ahead, behind, files } = status.value
  return {
    branch,
    changed: files.length,
    ahead: upstream === null ? null : ahead,
    behind: upstream === null ? null : behind,
  }
}

export function watchTopLevel(root: string, onChange: () => void): (() => void) | null {
  try {
    const watcher = watch(root, { persistent: false }, () => {
      onChange()
    })
    watcher.on('error', () => {
      watcher.close()
    })
    return () => {
      watcher.close()
    }
  } catch {
    return null
  }
}

export function gitDirOf(root: string): string | null {
  const dotGit = join(root, '.git')
  try {
    const stat = statSync(dotGit)
    if (stat.isDirectory()) return dotGit
    if (!stat.isFile()) return null
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (!pointer) return null
    const own = resolve(root, pointer)
    try {
      return resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim())
    } catch {
      return own
    }
  } catch {
    return null
  }
}

export function watchGitDir(
  root: string,
  onChange: () => void,
  onError?: () => void
): (() => void) | null {
  const dir = gitDirOf(root)
  if (dir === null) return null
  try {
    const watcher = watch(dir, { persistent: false, recursive: true }, (_event, name) => {
      if (name === 'objects' || name?.startsWith(`objects${sep}`) === true) return
      onChange()
    })
    watcher.on('error', () => {
      watcher.close()
      onError?.()
    })
    return () => {
      watcher.close()
    }
  } catch {
    return null
  }
}

export class ProjectRepos {
  private readonly entries = new Map<string, Entry>()
  private readonly opening = new Map<string, Promise<Entry | null>>()
  private readonly generations = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly dirty = new Set<string>()
  private readonly listeners = new Set<ReposListener>()
  private closed = false

  constructor(private readonly deps: ProjectReposDeps) {}

  async state(projectId: string, refresh = false): Promise<ReposState> {
    const entry = await this.open(projectId)
    if (entry === null) return EMPTY_STATE
    if (refresh) await this.refresh(entry)
    return this.isCurrent(entry) ? this.stateOf(entry) : EMPTY_STATE
  }

  resolve(projectId: string, repo: string | undefined): RepoResolution {
    const entry = this.entries.get(projectId)
    if (entry === undefined || !this.isCurrent(entry)) return { kind: 'unknown-repo' }
    if (repo === undefined) {
      if (entry.shape === 'multi') return { kind: 'repo-required' }
      const own = this.deps.keyOf(entry.root)
      const root = entry.repos.find((each) => each.id === own)
      return root === undefined ? { kind: 'unknown-repo' } : this.found(entry, root)
    }
    const found = entry.repos.find((each) => each.id === repo)
    return found === undefined ? { kind: 'unknown-repo' } : this.found(entry, found)
  }

  async resolveOpen(projectId: string, repo: string | undefined): Promise<RepoResolution> {
    await this.open(projectId)
    return this.resolve(projectId, repo)
  }

  resolvePath(projectId: string, repoPath: string): RepoResolution {
    if (repoPath === '') return this.resolve(projectId, undefined)
    const entry = this.entries.get(projectId)
    if (entry === undefined || !this.isCurrent(entry)) return { kind: 'unknown-repo' }
    const wanted = this.deps.keyOf(join(entry.root, repoPath))
    const found = entry.repos.find((each) => each.id === wanted)
    return found === undefined ? { kind: 'unknown-repo' } : this.found(entry, found)
  }

  async resolvePathOpen(projectId: string, repoPath: string): Promise<RepoResolution> {
    await this.open(projectId)
    return this.resolvePath(projectId, repoPath)
  }

  rootRepoOf(project: { readonly canonicalRoot: string }): Repo {
    const root = project.canonicalRoot
    return { id: this.deps.keyOf(root), root, name: basename(root), worktreeOf: null }
  }

  knownReposOf(projectId: string): readonly Repo[] | null {
    const entry = this.entries.get(projectId)
    return entry !== undefined && entry.local && this.isCurrent(entry) ? entry.repos : null
  }

  projectsContaining(repoId: string): readonly string[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          entry.local && this.isCurrent(entry) && entry.repos.some((repo) => repo.id === repoId)
      )
      .map((entry) => entry.projectId)
  }

  subscribe(listener: ReposListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  release(projectId: string): void {
    this.generations.set(projectId, this.generationOf(projectId) + 1)
    this.opening.delete(projectId)
    this.dirty.delete(projectId)
    const timer = this.timers.get(projectId)
    if (timer !== undefined) clearTimeout(timer)
    this.timers.delete(projectId)
    const entry = this.entries.get(projectId)
    if (entry === undefined) return
    entry.stop?.()
    entry.stop = null
    for (const stop of entry.gitStops.values()) stop()
    entry.gitStops.clear()
    if (entry.poll !== null) clearInterval(entry.poll)
    entry.poll = null
    this.entries.delete(projectId)
  }

  close(): void {
    this.closed = true
    for (const projectId of new Set([...this.entries.keys(), ...this.timers.keys()])) {
      this.release(projectId)
    }
    this.listeners.clear()
  }

  private found(entry: Entry, repo: Repo): RepoResolution {
    return {
      kind: 'repo',
      repo,
      atRoot: repo.id === this.deps.keyOf(entry.root),
      projectRoot: entry.root,
    }
  }

  private generationOf(projectId: string): number {
    return this.generations.get(projectId) ?? 0
  }

  private isCurrent(entry: Entry): boolean {
    return (
      !this.closed &&
      this.entries.get(entry.projectId) === entry &&
      !this.deps.isClosed(entry.projectId)
    )
  }

  private stillWanted(projectId: string, generation: number): boolean {
    return (
      !this.closed && this.generationOf(projectId) === generation && !this.deps.isClosed(projectId)
    )
  }

  private open(projectId: string): Promise<Entry | null> {
    if (this.closed || this.deps.isClosed(projectId)) return Promise.resolve(null)
    const existing = this.entries.get(projectId)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = this.opening.get(projectId)
    if (pending !== undefined) return pending
    const generation = this.generationOf(projectId)
    const opening = this.build(projectId, generation).finally(() => {
      if (this.opening.get(projectId) === opening) this.opening.delete(projectId)
    })
    this.opening.set(projectId, opening)
    return opening
  }

  private async build(projectId: string, generation: number): Promise<Entry | null> {
    const project = this.deps.project(projectId)
    if (project === null) return null
    const root = project.canonicalRoot
    if (project.host !== LOCAL_HOST) {
      const remote: Entry = {
        projectId,
        root,
        local: false,
        shape: 'single',
        rootInWorkTree: true,
        repos: [{ id: this.deps.keyOf(root), root, name: basename(root), worktreeOf: null }],
        infos: [],
        reshaped: false,
        stop: null,
        gitStops: new Map(),
        poll: null,
        refreshing: null,
        again: false,
      }
      this.entries.set(projectId, remote)
      return remote
    }
    const stop = this.deps.watch(root, () => {
      this.changed(projectId)
    })
    const found = await this.deps.discover(root)
    const infos = await this.infosOf(found.shape, found.repos)
    if (!this.stillWanted(projectId, generation)) {
      stop?.()
      return null
    }
    if (found.rootInWorkTree) stop?.()
    const entry: Entry = {
      projectId,
      root,
      local: true,
      shape: found.shape,
      rootInWorkTree: found.rootInWorkTree,
      repos: found.repos,
      infos,
      reshaped: false,
      stop: found.rootInWorkTree ? null : stop,
      gitStops: new Map(),
      poll: null,
      refreshing: null,
      again: false,
    }
    this.entries.set(projectId, entry)
    this.setUpWorktrees(entry)
    this.watchGits(entry)
    if (this.dirty.delete(projectId)) this.schedule(projectId)
    return entry
  }

  private setUpWorktrees(entry: Entry): void {
    const setUp = this.deps.setUp
    if (setUp === undefined || !entry.local) return
    for (const repo of entry.repos) {
      if (repo.worktreeOf === null) continue
      const main = entry.repos.find((each) => each.id === repo.worktreeOf)
      if (main !== undefined) setUp(entry.projectId, repo, main)
    }
  }

  private watchGits(entry: Entry): void {
    const wanted = new Set(
      entry.local && tracksInfos(entry.shape, entry.repos)
        ? entry.repos.map((repo) => repo.root)
        : []
    )
    for (const [root, stop] of entry.gitStops) {
      if (wanted.has(root)) continue
      stop()
      entry.gitStops.delete(root)
    }
    for (const root of wanted) {
      if (entry.gitStops.has(root)) continue
      const stop = this.deps.watchGit?.(
        root,
        () => {
          if (this.isCurrent(entry)) this.changed(entry.projectId)
        },
        () => {
          if (entry.gitStops.get(root) !== stop) return
          entry.gitStops.delete(root)
        }
      )
      if (stop != null) entry.gitStops.set(root, stop)
    }
    this.updateGitPoll(entry)
  }

  private updateGitPoll(entry: Entry): void {
    const shouldPoll = entry.local && tracksInfos(entry.shape, entry.repos)
    if (!shouldPoll && entry.poll !== null) {
      clearInterval(entry.poll)
      entry.poll = null
    } else if (shouldPoll && entry.poll === null) {
      entry.poll = setInterval(() => {
        this.changed(entry.projectId)
      }, this.deps.pollMs ?? POLL_MS)
    }
  }

  private async infosOf(
    shape: 'single' | 'multi',
    repos: readonly Repo[]
  ): Promise<readonly RepoInfo[]> {
    if (!tracksInfos(shape, repos)) return []
    return mapLimit(repos, STATUS_CONCURRENCY, async (repo) => {
      const status = await this.deps.status(repo.root)
      return {
        id: repo.id,
        name: repo.name,
        branch: status?.branch ?? null,
        changed: status?.changed ?? null,
        ahead: status?.ahead ?? null,
        behind: status?.behind ?? null,
        worktreeOf: repo.worktreeOf,
      }
    })
  }

  private changed(projectId: string): void {
    const entry = this.entries.get(projectId)
    if (entry === undefined) {
      this.dirty.add(projectId)
      return
    }
    if (entry.refreshing !== null) {
      entry.again = true
      return
    }
    this.schedule(projectId)
  }

  private schedule(projectId: string): void {
    const previous = this.timers.get(projectId)
    if (previous !== undefined) clearTimeout(previous)
    this.timers.set(
      projectId,
      setTimeout(() => {
        this.timers.delete(projectId)
        const entry = this.entries.get(projectId)
        if (entry !== undefined) void this.refresh(entry)
      }, this.deps.refreshDelayMs ?? 300)
    )
  }

  private async refresh(entry: Entry): Promise<void> {
    if (entry.refreshing !== null) {
      entry.again = true
      await entry.refreshing
      return
    }
    if (!entry.local || !this.isCurrent(entry)) return
    entry.refreshing = this.scan(entry, this.generationOf(entry.projectId)).finally(() => {
      entry.refreshing = null
      if (entry.again && this.isCurrent(entry)) {
        entry.again = false
        this.schedule(entry.projectId)
      }
    })
    await entry.refreshing
  }

  private async scan(entry: Entry, generation: number): Promise<void> {
    if (entry.stop === null && !entry.rootInWorkTree) {
      entry.stop = this.deps.watch(entry.root, () => {
        this.changed(entry.projectId)
      })
    }
    const found = await this.deps.discover(entry.root)
    const repos =
      entry.shape === 'multi'
        ? arrangeRepos(found.checkouts, found.worktrees)
        : found.root === null
          ? []
          : found.shape === 'single'
            ? found.repos
            : [found.root]
    const infos = await this.infosOf(entry.shape, repos)
    if (!this.stillWanted(entry.projectId, generation) || !this.isCurrent(entry)) return
    const reshaped = found.shape !== entry.shape
    const before = JSON.stringify(this.stateOf(entry))
    entry.repos = repos
    entry.infos = infos
    entry.reshaped = reshaped
    this.setUpWorktrees(entry)
    this.watchGits(entry)
    const after = this.stateOf(entry)
    if (JSON.stringify(after) === before) return
    for (const listener of this.listeners) listener(entry.projectId, after)
  }

  private stateOf(entry: Entry): ReposState {
    return { shape: entry.shape, reshaped: entry.reshaped, repos: [...entry.infos] }
  }
}
