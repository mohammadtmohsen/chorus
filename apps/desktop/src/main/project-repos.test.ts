import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { DiscoveredRepos, Repo } from '@chorus/workspace'
import type { ReposState } from '../shared/repos-ipc.js'
import type { FolderHold } from '../shared/traffic-ipc.js'
import {
  FolderLeases,
  ProjectRepos,
  gitDirOf,
  unitKey,
  type HoldCheck,
  type ProjectReposDeps,
  type RepoStatus,
} from './project-repos.js'

const repo = (name: string): Repo => ({
  id: `/tpa/${name}`,
  root: `/tpa/${name}`,
  name,
  worktreeOf: null,
})

const rootRepo: Repo = { id: '/tpa', root: '/tpa', name: 'tpa', worktreeOf: null }

const multi = (...names: string[]): DiscoveredRepos => ({
  shape: 'multi',
  rootInWorkTree: false,
  root: rootRepo,
  checkouts: names.map(repo),
  worktrees: [],
  repos: names.map(repo),
})

const singleWith = (...names: string[]): DiscoveredRepos => ({
  shape: 'single',
  rootInWorkTree: false,
  root: rootRepo,
  checkouts: names.map(repo),
  worktrees: [],
  repos: [rootRepo],
})

const missing: DiscoveredRepos = {
  shape: 'single',
  rootInWorkTree: false,
  root: null,
  checkouts: [],
  worktrees: [],
  repos: [],
}

interface Harness {
  readonly repos: ProjectRepos
  readonly discover: ReturnType<typeof vi.fn>
  readonly stop: ReturnType<typeof vi.fn>
  readonly gitListeners: Map<string, () => void>
  readonly gitAttempts: readonly string[]
  readonly gitStop: ReturnType<typeof vi.fn>
  readonly fire: () => void
  readonly closed: Set<string>
  readonly pushes: ReposState[]
}

function harness(
  scans: (DiscoveredRepos | Promise<DiscoveredRepos>)[],
  options: {
    readonly host?: string
    readonly status?: (root: string) => Promise<RepoStatus | null>
    readonly setUp?: ProjectReposDeps['setUp']
    readonly gitOpens?: boolean
    readonly pollMs?: number
  } = {}
): Harness {
  const queue = [...scans]
  let onChange: (() => void) | null = null
  const stop = vi.fn()
  const gitListeners = new Map<string, () => void>()
  const gitAttempts: string[] = []
  const gitStop = vi.fn()
  const closed = new Set<string>()
  const pushes: ReposState[] = []
  const discover = vi.fn(() =>
    Promise.resolve((queue.length > 1 ? queue.shift() : queue[0]) ?? missing)
  )
  const deps: ProjectReposDeps = {
    project: (id) => (id === 'tpa' ? { host: options.host ?? '', canonicalRoot: '/tpa' } : null),
    isClosed: (id) => closed.has(id),
    keyOf: (path) => path.replace(/\\/g, '/'),
    discover,
    status:
      options.status ??
      ((root) =>
        Promise.resolve({ branch: `branch-of-${root}`, changed: 2, ahead: null, behind: null })),
    watch: (_root, listener) => {
      onChange = listener
      return stop
    },
    watchGit: (root, listener) => {
      gitAttempts.push(root)
      if (options.gitOpens === false) return null
      gitListeners.set(root, listener)
      return () => {
        gitListeners.delete(root)
        gitStop(root)
      }
    },
    refreshDelayMs: 0,
    pollMs: options.pollMs ?? 60_000,
    ...(options.setUp === undefined ? {} : { setUp: options.setUp }),
  }
  const repos = new ProjectRepos(deps)
  onTestFinished(() => {
    repos.close()
  })
  repos.subscribe((_projectId, state) => {
    pushes.push(state)
  })
  return {
    repos,
    discover,
    stop,
    gitListeners,
    gitAttempts,
    gitStop,
    fire: () => onChange?.(),
    closed,
    pushes,
  }
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

describe('ProjectRepos', () => {
  it('reports a multi-repo project with each repo’s branch and changed count', async () => {
    const { repos } = harness([multi('mobile', 'web')])
    expect(await repos.state('tpa')).toEqual({
      shape: 'multi',
      reshaped: false,
      repos: [
        {
          id: '/tpa/mobile',
          name: 'mobile',
          branch: 'branch-of-/tpa/mobile',
          changed: 2,
          ahead: null,
          behind: null,
          worktreeOf: null,
        },
        {
          id: '/tpa/web',
          name: 'web',
          branch: 'branch-of-/tpa/web',
          changed: 2,
          ahead: null,
          behind: null,
          worktreeOf: null,
        },
      ],
    })
  })

  it('marks a repo whose status cannot be read as unknown, not clean', async () => {
    const { repos } = harness([multi('mobile', 'web')], {
      status: (root) =>
        Promise.resolve(
          root === '/tpa/web' ? null : { branch: 'main', changed: 0, ahead: null, behind: null }
        ),
    })
    const state = await repos.state('tpa')
    expect(state.repos.find((each) => each.name === 'web')).toEqual({
      id: '/tpa/web',
      name: 'web',
      branch: null,
      changed: null,
      ahead: null,
      behind: null,
      worktreeOf: null,
    })
  })

  it('lists a single checkout with its worktree, still answering an omitted repo with the checkout', async () => {
    const feature: Repo = {
      id: '/tpa/.wt/feature',
      root: '/tpa/.wt/feature',
      name: 'feature',
      worktreeOf: '/tpa',
    }
    const setUp = vi.fn<NonNullable<ProjectReposDeps['setUp']>>()
    const { repos } = harness(
      [
        {
          shape: 'single',
          rootInWorkTree: true,
          root: rootRepo,
          checkouts: [],
          worktrees: [feature],
          repos: [rootRepo, feature],
        },
      ],
      { setUp }
    )
    const state = await repos.state('tpa')
    expect(state.repos.map((each) => [each.name, each.worktreeOf])).toEqual([
      ['tpa', null],
      ['feature', '/tpa'],
    ])
    expect(repos.resolve('tpa', undefined)).toMatchObject({ kind: 'repo', atRoot: true })
    expect(repos.resolve('tpa', feature.id)).toMatchObject({ kind: 'repo', atRoot: false })
    expect(setUp).toHaveBeenCalledWith('tpa', feature, rootRepo)
  })

  it('lists no chips for a single-repo project and answers an unknown project empty', async () => {
    const { repos } = harness([singleWith()])
    expect(await repos.state('tpa')).toEqual({ shape: 'single', reshaped: false, repos: [] })
    expect(await repos.state('gone')).toEqual({ shape: 'single', reshaped: false, repos: [] })
  })

  it('resolves an omitted repo only in a single-repo project', async () => {
    const one = harness([singleWith()])
    await one.repos.state('tpa')
    expect(one.repos.resolve('tpa', undefined)).toEqual({
      kind: 'repo',
      repo: rootRepo,
      atRoot: true,
      projectRoot: '/tpa',
    })

    const many = harness([multi('mobile', 'web')])
    await many.repos.state('tpa')
    expect(many.repos.resolve('tpa', undefined)).toEqual({ kind: 'repo-required' })
    expect(many.repos.resolve('tpa', '/tpa/web')).toEqual({
      kind: 'repo',
      repo: repo('web'),
      atRoot: false,
      projectRoot: '/tpa',
    })
    expect(many.repos.resolve('tpa', '/elsewhere')).toEqual({ kind: 'unknown-repo' })
    expect(many.repos.resolve('other', '/tpa/web')).toEqual({ kind: 'unknown-repo' })
  })

  it('opens a project before resolving, and lists only repos already known', async () => {
    const { repos, discover } = harness([multi('mobile', 'web')])
    expect(repos.knownReposOf('tpa')).toBeNull()
    expect(discover).not.toHaveBeenCalled()
    expect(await repos.resolveOpen('tpa', '/tpa/mobile')).toEqual({
      kind: 'repo',
      repo: repo('mobile'),
      atRoot: false,
      projectRoot: '/tpa',
    })
    expect(repos.knownReposOf('tpa')?.map((each) => each.name)).toEqual(['mobile', 'web'])
    expect(repos.knownReposOf('gone')).toBeNull()
  })

  it('resolves a repo by its place in the project, and the empty place as the project’s own', async () => {
    const one = harness([singleWith()])
    expect(await one.repos.resolvePathOpen('tpa', '')).toEqual({
      kind: 'repo',
      repo: rootRepo,
      atRoot: true,
      projectRoot: '/tpa',
    })

    const many = harness([multi('mobile', 'web')])
    expect(await many.repos.resolvePathOpen('tpa', 'web')).toEqual({
      kind: 'repo',
      repo: repo('web'),
      atRoot: false,
      projectRoot: '/tpa',
    })
    expect(many.repos.resolvePath('tpa', '')).toEqual({ kind: 'repo-required' })
    expect(many.repos.resolvePath('tpa', 'online')).toEqual({ kind: 'unknown-repo' })
    expect(many.repos.resolvePath('gone', 'web')).toEqual({ kind: 'unknown-repo' })
  })

  it('never resolves a missing root as a usable repo', async () => {
    const { repos } = harness([missing])
    expect(await repos.state('tpa')).toEqual({ shape: 'single', reshaped: false, repos: [] })
    expect(repos.resolve('tpa', undefined)).toEqual({ kind: 'unknown-repo' })
  })

  it('adds and removes repos within a multi-repo project, and a removed one stops resolving', async () => {
    const { repos, gitListeners, gitStop } = harness([
      multi('mobile', 'web'),
      multi('mobile', 'online', 'web'),
      multi('online', 'web'),
    ])
    await repos.state('tpa')
    expect((await repos.state('tpa', true)).repos.map((each) => each.name)).toEqual([
      'mobile',
      'online',
      'web',
    ])
    expect((await repos.state('tpa', true)).repos.map((each) => each.name)).toEqual([
      'online',
      'web',
    ])
    expect(repos.resolve('tpa', '/tpa/mobile')).toEqual({ kind: 'unknown-repo' })
    expect(gitStop).toHaveBeenCalledExactlyOnceWith('/tpa/mobile')
    expect([...gitListeners.keys()].sort()).toEqual(['/tpa/online', '/tpa/web'])
  })

  it('keeps the shape when a multi-repo project drops below two, lists only what remains', async () => {
    const { repos } = harness([multi('mobile', 'web'), singleWith('web')])
    await repos.state('tpa')
    const after = await repos.state('tpa', true)
    expect(after.shape).toBe('multi')
    expect(after.reshaped).toBe(true)
    expect(after.repos.map((each) => each.name)).toEqual(['web'])
    expect(repos.resolve('tpa', '/tpa/mobile')).toEqual({ kind: 'unknown-repo' })
    expect(repos.resolve('tpa', '/tpa/web')).toEqual({
      kind: 'repo',
      repo: repo('web'),
      atRoot: false,
      projectRoot: '/tpa',
    })
  })

  it('clears reshaped when the original shape returns', async () => {
    const { repos } = harness([singleWith(), multi('mobile', 'web'), singleWith('web')])
    await repos.state('tpa')
    expect((await repos.state('tpa', true)).reshaped).toBe(true)
    expect((await repos.state('tpa', true)).reshaped).toBe(false)
    expect(repos.resolve('tpa', undefined).kind).toBe('repo')
  })

  it('publishes a change from the watcher with the committed state', async () => {
    const { repos, fire, pushes } = harness([
      multi('mobile', 'web'),
      multi('mobile', 'online', 'web'),
    ])
    await repos.state('tpa')
    fire()
    await settle()
    expect(pushes).toHaveLength(1)
    expect(pushes[0]?.repos.map((each) => each.name)).toEqual(['mobile', 'online', 'web'])
  })

  it('publishes a commit seen in a repository’s Git folder', async () => {
    const changed = [7, 0]
    const { repos, gitListeners, pushes } = harness([multi('mobile', 'web')], {
      status: (root) =>
        Promise.resolve({
          branch: 'main',
          changed: root === '/tpa/web' ? (changed.shift() ?? 0) : 0,
          ahead: 0,
          behind: 0,
        }),
    })
    const before = await repos.state('tpa')
    expect(before.repos.find((each) => each.name === 'web')?.changed).toBe(7)
    expect([...gitListeners.keys()]).toEqual(['/tpa/mobile', '/tpa/web'])
    gitListeners.get('/tpa/web')?.()
    await settle()
    expect(pushes).toHaveLength(1)
    expect(pushes[0]?.repos.find((each) => each.name === 'web')?.changed).toBe(0)
  })

  it('publishes a push that moved only the ahead count', async () => {
    const ahead = [1, 0]
    const { repos, gitListeners, pushes } = harness([multi('mobile', 'web')], {
      status: (root) =>
        Promise.resolve({
          branch: 'main',
          changed: 0,
          ahead: root === '/tpa/web' ? (ahead.shift() ?? 0) : 0,
          behind: 0,
        }),
    })
    const before = await repos.state('tpa')
    expect(before.repos.find((each) => each.name === 'web')?.ahead).toBe(1)
    gitListeners.get('/tpa/web')?.()
    await settle()
    expect(pushes).toHaveLength(1)
    expect(pushes[0]?.repos.find((each) => each.name === 'web')?.ahead).toBe(0)
  })

  it('re-reads on the 30-second tick and stops watching once released', async () => {
    vi.useFakeTimers()
    try {
      const { repos, discover, gitListeners, gitStop } = harness([multi('mobile', 'web')], {
        pollMs: 30_000,
      })
      await repos.state('tpa')
      const before = discover.mock.calls.length
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.advanceTimersByTimeAsync(1)
      expect(discover).toHaveBeenCalledTimes(before + 1)
      repos.release('tpa')
      expect(gitStop).toHaveBeenCalledTimes(2)
      expect(gitListeners.size).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(discover).toHaveBeenCalledTimes(before + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the 30-second re-read and retries a Git watcher that failed to open', async () => {
    const { repos, discover, gitAttempts } = harness([multi('mobile', 'web')], {
      pollMs: 30_000,
      gitOpens: false,
    })
    const roots = ['/tpa/mobile', '/tpa/web']
    vi.useFakeTimers()
    try {
      await repos.state('tpa')
      expect(gitAttempts).toEqual(roots)
      const before = discover.mock.calls.length
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.advanceTimersByTimeAsync(1)
      expect(discover).toHaveBeenCalledTimes(before + 1)
      expect(gitAttempts).toEqual([...roots, ...roots])
    } finally {
      repos.release('tpa')
      vi.useRealTimers()
    }
  })

  it('finds the shared Git folder of a worktree', () => {
    const base = mkdtempSync(join(tmpdir(), 'chorus-gitdir-'))
    onTestFinished(() => {
      rmSync(base, { recursive: true, force: true })
    })
    const main = join(base, 'web', '.git')
    const own = join(main, 'worktrees', 'oilco')
    const worktree = join(base, 'oilco')
    mkdirSync(own, { recursive: true })
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), `gitdir: ${own}\n`)
    expect(gitDirOf(worktree)).toBe(own)
    writeFileSync(join(own, 'commondir'), '../..\n')
    expect(gitDirOf(join(base, 'web'))).toBe(main)
    expect(gitDirOf(worktree)).toBe(main)
    expect(gitDirOf(base)).toBeNull()
  })

  it('does not publish a refresh that changed nothing', async () => {
    const { repos, pushes } = harness([multi('mobile', 'web')])
    await repos.state('tpa')
    await repos.state('tpa', true)
    expect(pushes).toHaveLength(0)
  })

  it('scans again when the root changes during a scan', async () => {
    const late = deferred<DiscoveredRepos>()
    const { repos, fire, discover, pushes } = harness([
      multi('mobile', 'web'),
      late.promise,
      multi('mobile', 'online', 'web'),
    ])
    await repos.state('tpa')
    const refreshing = repos.state('tpa', true)
    await settle()
    fire()
    late.resolve(multi('mobile', 'web'))
    await refreshing
    await settle()
    expect(discover).toHaveBeenCalledTimes(3)
    expect(pushes.at(-1)?.repos.map((each) => each.name)).toEqual(['mobile', 'online', 'web'])
  })

  it('keeps a change that lands during the first scan', async () => {
    const first = deferred<DiscoveredRepos>()
    const { repos, fire, discover } = harness([first.promise, multi('mobile', 'online', 'web')])
    const opening = repos.state('tpa')
    await settle()
    fire()
    first.resolve(multi('mobile', 'web'))
    await opening
    await settle()
    expect(discover).toHaveBeenCalledTimes(2)
    expect((await repos.state('tpa')).repos).toHaveLength(3)
  })

  it('answers empty and publishes nothing when released during a refresh', async () => {
    const late = deferred<DiscoveredRepos>()
    const { repos, pushes, stop } = harness([multi('mobile', 'web'), late.promise])
    await repos.state('tpa')
    const refreshing = repos.state('tpa', true)
    await settle()
    repos.release('tpa')
    late.resolve(multi('mobile', 'online', 'web'))
    expect(await refreshing).toEqual({ shape: 'single', reshaped: false, repos: [] })
    expect(pushes).toHaveLength(0)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('does not discover a closed project until it opens again', async () => {
    const { repos, discover, closed } = harness([singleWith(), multi('mobile', 'web')])
    await repos.state('tpa')
    repos.release('tpa')
    closed.add('tpa')
    expect(await repos.state('tpa', true)).toEqual({ shape: 'single', reshaped: false, repos: [] })
    expect(discover).toHaveBeenCalledTimes(1)
    closed.delete('tpa')
    expect((await repos.state('tpa')).shape).toBe('multi')
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('lists only open local projects that contain a repo', async () => {
    const local = harness([multi('mobile', 'web')])
    await local.repos.state('tpa')
    expect(local.repos.projectsContaining('/tpa/web')).toEqual(['tpa'])
    expect(local.repos.projectsContaining('/elsewhere')).toEqual([])

    const remote = harness([multi('mobile', 'web')], { host: 'remote-host' })
    expect(await remote.repos.state('tpa')).toEqual({ shape: 'single', reshaped: false, repos: [] })
    expect(remote.discover).not.toHaveBeenCalled()
    expect(remote.repos.resolve('tpa', undefined).kind).toBe('repo')
    expect(remote.repos.projectsContaining('/tpa')).toEqual([])
  })
})

describe('FolderLeases', () => {
  const holding =
    (hold: FolderHold): HoldCheck =>
    () =>
      hold

  it('gives a folder to one project at a time, shared by that project’s own holders', () => {
    const leases = new FolderLeases()
    expect(leases.acquire('/tpa/mobile', 'tpa', 'run', holding('run'))).toBeNull()
    expect(leases.acquire('/tpa/mobile', 'tpa', 'traffic', holding('capture'))).toBeNull()
    expect(leases.acquire('/tpa/mobile', 'mobile', 'run', holding('run'))).toEqual({
      projectId: 'tpa',
      hold: 'run',
      listens: true,
    })
    leases.release('tpa', 'run')
    expect(leases.acquire('/tpa/mobile', 'mobile', 'run', holding('run'))).toEqual({
      projectId: 'tpa',
      hold: 'capture',
      listens: true,
    })
    leases.release('tpa', 'traffic')
    expect(leases.acquire('/tpa/mobile', 'mobile', 'run', holding('run'))).toBeNull()
  })

  it('ignores a release from a project that does not hold the folder', () => {
    const leases = new FolderLeases()
    expect(leases.acquire('/tpa/web', 'tpa', 'run', holding('run'))).toBeNull()
    leases.release('other', 'run')
    expect(leases.acquire('/tpa/web', 'other', 'run', holding('run'))).not.toBeNull()
  })

  it('names a forwarding proxy before a run, and a run before a capture', () => {
    const capturing = new FolderLeases()
    capturing.acquire('/tpa/mobile', 'tpa', 'traffic', holding('capture'))
    capturing.acquire('/tpa/mobile', 'tpa', 'run', holding('run'))
    expect(capturing.ownerOf('/tpa/mobile', 'mobile')).toEqual({
      projectId: 'tpa',
      hold: 'run',
      listens: true,
    })
    const forwarding = new FolderLeases()
    forwarding.acquire('/tpa/mobile', 'tpa', 'run', holding('run'))
    forwarding.acquire('/tpa/mobile', 'tpa', 'traffic', holding('proxy'))
    expect(forwarding.ownerOf('/tpa/mobile', 'mobile')?.hold).toBe('proxy')
  })

  it('drops a holder that has gone before refusing, and hands the folder over', () => {
    const leases = new FolderLeases()
    let alive = true
    leases.acquire('/tpa/mobile', 'tpa', 'run', () => (alive ? 'run' : null))
    expect(leases.acquire('/tpa/mobile', 'mobile', 'run', holding('run'))).not.toBeNull()
    alive = false
    expect(leases.acquire('/tpa/mobile', 'mobile', 'run', holding('run'))).toBeNull()
    expect(leases.ownerOf('/tpa/mobile', 'tpa')).toEqual({
      projectId: 'mobile',
      hold: 'run',
      listens: false,
    })
  })

  it('asks no holder when its own project takes the folder again', () => {
    const leases = new FolderLeases()
    let asked = 0
    leases.acquire('/tpa/mobile', 'tpa', 'run', () => {
      asked += 1
      return 'run'
    })
    expect(leases.acquire('/tpa/mobile', 'tpa', 'traffic', holding('capture'))).toBeNull()
    expect(leases.ownerOf('/tpa/mobile', 'tpa')).toBeNull()
    expect(asked).toBe(0)
  })

  it('keys a project’s own folder by its id alone', () => {
    expect(unitKey('tpa', undefined)).toBe('tpa')
    expect(unitKey('tpa', '/tpa/mobile')).not.toBe(unitKey('tpa', undefined))
  })
})
