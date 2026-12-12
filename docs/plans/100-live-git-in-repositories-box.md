# Live Git lines in the Repositories box

## Status

| Unit                                              | Result                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — Git box reads stop writing `.git/index`       | Implemented 2026-12-12 by codex, reviewed by claude; desktop and engine typecheck clean, `project-repos.test.ts` 29/29, installed; not yet seen live                                                                                                                                                        |
| 1 — the repository list carries ahead / behind    | Implemented 2026-12-12 by codex, reviewed by claude; desktop and engine typecheck clean, `project-repos.test.ts` 29/29, installed; not yet seen live                                                                                                                                                        |
| 2 — watch each repository's Git folder            | Implemented 2026-12-12 by codex, reviewed by claude. A watcher that errors removes itself so the next scan retries it. Desktop and engine typecheck clean, `project-repos.test.ts` 29/29, installed; not yet seen live                                                                                      |
| 3 — a 30-second re-read while the project is open | Implemented 2026-12-12 by codex, reviewed by claude. Review correction: the re-read runs whenever the project tracks repository info, not only while a watcher is open, so it also retries failed watchers. Desktop and engine typecheck clean, `project-repos.test.ts` 29/29, installed; not yet seen live |

Decided with the user on 2026-12-12: watch `.git` for instant updates, keep a re-read on window
focus (it already exists, `useProjectRepos` in `workspace/hooks.ts:504-507`), and add a
30-second re-read for edits that never touch `.git`.

## Current / Issue

```mermaid
sequenceDiagram
  actor User
  participant Terminal as Terminal or agent
  participant Git as tpa-web/.git
  participant Repos as ProjectRepos (engine)
  participant Box as Repositories box

  Box->>Repos: repos:state on open and on window focus
  Repos-->>Box: tpa-web · 7 changed
  User->>Terminal: git commit · git push
  Terminal->>Git: index, refs/heads, refs/remotes
  Note over Repos: watches only the project's top folder (watchTopLevel)
  Note over Box: GitOverview.tsx:22-37 reads Git on mount and after Fetch all only
  Box-->>User: still "7 changed" while the window keeps focus
```

- `ProjectRepos` already re-reads every repository without locks, waits 300 ms for changes to
  settle, and pushes `repos:changed` only when the list differs (`project-repos.ts:378-447`).
  Nothing calls it when a repository's own Git state moves.
- A push changes neither the branch nor the changed count, so even a re-read would find no
  difference: the list carries no ahead / behind.
- `GitBoxService.stateAt` runs `git status` with optional locks (`git-box.ts:156`), which may
  rewrite `.git/index` on every read.

## Proposed

```mermaid
flowchart TD
  Commit[commit · push · pull · fetch · checkout] --> GitDir[".git (common dir for a worktree)"]
  GitDir -->|"fs.watch recursive, objects/ ignored"| Changed["ProjectRepos.changed(projectId)"]
  Tick[every 30 s while the project is open] --> Changed
  Focus[window focus] -->|"existing: repos:state refresh"| Scan
  Changed -->|"existing 300 ms debounce"| Scan["scan: discover + readRepoStatus (no locks)"]
  Scan --> Differs{branch, changed, ahead or behind differ?}
  Differs -->|N| Quiet[no push]
  Differs -->|Y| Push["repos:changed"]
  Push --> Units["useProjectRepos → new units"]
  Units --> Reread["useRepositoryGit re-reads git:state (no locks)"]
  Reread --> Card[card's Git line current]
```

No renderer change: a new `units` array already re-runs `useRepositoryGit`'s read
(`GitOverview.tsx:37`).

## Code Changes

### `apps/desktop/src/main/git-box.ts`

```ts
const [status, branches, origin] = await Promise.all([
  readStatus({ cwd, optionalLocks: false }),
  readBranchInventory({ cwd }),
  readRemoteUrl({ cwd, remote: 'origin' }),
])
```

### `apps/desktop/src/shared/repos-ipc.ts`

```ts
export const RepoInfoShape = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().nullable(),
  changed: z.number().int().min(0).nullable(),
  ahead: z.number().int().min(0).nullable().optional(),
  behind: z.number().int().min(0).nullable().optional(),
  worktreeOf: z.string().min(1).nullable().optional(),
})
```

### `apps/desktop/src/main/project-repos.ts`

```ts
import { readFileSync, statSync, watch } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'

export interface RepoStatus {
  readonly branch: string | null
  readonly changed: number
  readonly ahead: number | null
  readonly behind: number | null
}

export interface ProjectReposDeps {
  readonly watchGit?: (root: string, onChange: () => void) => (() => void) | null
  readonly pollMs?: number
}

const POLL_MS = 30_000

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

export function gitDirOf(root: string): string | null {
  const dotGit = join(root, '.git')
  try {
    if (statSync(dotGit).isDirectory()) return dotGit
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (pointer === undefined) return null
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

export function watchGitDir(root: string, onChange: () => void): (() => void) | null {
  const dir = gitDirOf(root)
  if (dir === null) return null
  try {
    const watcher = watch(dir, { persistent: false, recursive: true }, (_event, name) => {
      if (name?.startsWith(`objects${sep}`) === true) return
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

const tracksInfos = (shape: 'single' | 'multi', repos: readonly Repo[]): boolean =>
  shape === 'multi' || repos.length >= 2
```

`Entry` gains two fields; the remote entry in `build` starts them empty:

```ts
interface Entry {
  gitStops: Map<string, () => void>
  poll: ReturnType<typeof setInterval> | null
}
```

`infosOf` uses `tracksInfos` and carries the two new fields:

```ts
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
```

A new method, called after `this.setUpWorktrees(entry)` in both `build` and `scan`:

```ts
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
    const stop = this.deps.watchGit?.(root, () => {
      this.changed(entry.projectId)
    })
    if (stop != null) entry.gitStops.set(root, stop)
  }
  if (wanted.size === 0 && entry.poll !== null) {
    clearInterval(entry.poll)
    entry.poll = null
  } else if (wanted.size > 0 && entry.poll === null) {
    entry.poll = setInterval(() => {
      this.changed(entry.projectId)
    }, this.deps.pollMs ?? POLL_MS)
  }
}
```

`release` stops both, beside the existing `entry.stop?.()`:

```ts
entry.stop?.()
entry.stop = null
for (const stop of entry.gitStops.values()) stop()
entry.gitStops.clear()
if (entry.poll !== null) clearInterval(entry.poll)
entry.poll = null
this.entries.delete(projectId)
```

### `apps/engine/src/server.ts`

```ts
const repos = new ProjectRepos({
  project: (id) => runtime.projects.get(id),
  isClosed: (id) => runtime.isProjectClosed(id),
  keyOf: keyOfFolder,
  discover: (root) => discoverRepos(root, keyOfFolder),
  status: readRepoStatus,
  watch: watchTopLevel,
  watchGit: watchGitDir,
  setUp: (projectId, worktree, main) => {
    runtime.setUpWorktree(projectId, worktree, main)
  },
})
```

### `apps/desktop/src/main/project-repos.test.ts`

The harness records one listener per watched root and gives `status` the two new fields:

```ts
const gitListeners = new Map<string, () => void>()
const gitStop = vi.fn()
const deps: ProjectReposDeps = {
  status:
    options.status ??
    ((root) =>
      Promise.resolve({ branch: `branch-of-${root}`, changed: 2, ahead: null, behind: null })),
  watchGit: (root, listener) => {
    gitListeners.set(root, listener)
    return gitStop
  },
  pollMs: options.pollMs ?? 60_000,
}
```

```ts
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
  await repos.state('tpa')
  expect([...gitListeners.keys()]).toEqual(['/tpa/mobile', '/tpa/web'])
  gitListeners.get('/tpa/web')?.()
  await settle()
  expect(pushes.at(-1)?.repos.find((each) => each.name === 'web')?.changed).toBe(0)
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
  await repos.state('tpa')
  gitListeners.get('/tpa/web')?.()
  await settle()
  expect(pushes.at(-1)?.repos.find((each) => each.name === 'web')?.ahead).toBe(0)
})

it('re-reads on the 30-second tick and stops watching once released', async () => {
  vi.useFakeTimers()
  try {
    const { repos, discover, gitStop } = harness([multi('mobile', 'web')], { pollMs: 30_000 })
    await repos.state('tpa')
    const before = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(discover.mock.calls.length).toBe(before + 1)
    repos.release('tpa')
    expect(gitStop).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(before + 1)
  } finally {
    vi.useRealTimers()
  }
})

it('finds the shared Git folder of a worktree', () => {
  const base = mkdtempSync(join(tmpdir(), 'chorus-gitdir-'))
  const main = join(base, 'web', '.git')
  mkdirSync(join(main, 'worktrees', 'oilco'), { recursive: true })
  writeFileSync(join(main, 'worktrees', 'oilco', 'commondir'), '../..\n')
  mkdirSync(join(base, 'oilco'))
  writeFileSync(join(base, 'oilco', '.git'), `gitdir: ${join(main, 'worktrees', 'oilco')}\n`)
  expect(gitDirOf(join(base, 'web'))).toBe(main)
  expect(gitDirOf(join(base, 'oilco'))).toBe(main)
  expect(gitDirOf(base)).toBeNull()
})
```

Existing `status` fakes in this file gain `ahead: null, behind: null`.

## Final Flow

```mermaid
sequenceDiagram
  actor User
  participant Git as tpa-web/.git
  participant Watch as watchGitDir
  participant Repos as ProjectRepos
  participant Hook as useProjectRepos
  participant Box as useRepositoryGit

  User->>Git: git commit · git push
  Git-->>Watch: index / refs changed
  Watch->>Repos: changed('tpa')
  Note over Repos: 300 ms, then one scan however many events arrived
  Repos->>Repos: readRepoStatus per repository, no locks
  Repos-->>Hook: repos:changed — web changed 0, ahead 0
  Hook->>Box: new units
  Box->>Box: git:state per repository, no locks
  Box-->>User: "Up to date", no "7 changed"
```

- Cost while idle: one file watcher per repository and nothing else. The 30-second tick costs
  one `git status` per repository of each open multi-repository project.
- A project with a single repository has no Repositories box and is not watched.
- tpa-web and tpa-web-oilco share one Git folder; each gets its own watcher on it, and the
  300 ms wait folds both into one scan.
- Remote projects are not watched; their list is not read from Git today either.
