# Active services in the Repositories box

## Status

| Unit                                                             | Result                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — the `npm` wrapper keeps Chorus's port                        | Implemented 2026-12-12; uncommitted in `~/agent-home`. Not exercised yet: Web and Online have no saved dev port, so no run has passed a port through it                                                                                                                                                                         |
| 1 — Active view at the top of the Repositories box               | Implemented 2026-12-12; covered by `GitOverview.test.tsx`; installed and seen in the app by the user                                                                                                                                                                                                                            |
| 2 — "starting" until the dev port answers, then "ready"          | Implemented 2026-12-12; covered by two tests in `project-run.test.ts`; Mobile seen as ready in the app; "starting" not yet seen                                                                                                                                                                                                 |
| 3 — the right action per app: Open, Device, a remote row         | Implemented 2026-12-12; the Active list and the remote row's **Open** covered by `GitOverview.test.tsx`; Mobile's **Device** button and the remote rows seen in the app; the QR panel and **Open** in a new tab not yet tried                                                                                                   |
| 4 — the rail's mark opens the waiting conversation, then returns | Implemented 2026-12-12; typechecked only, no test; not yet tried                                                                                                                                                                                                                                                                |
| 5 — one fixed **Start Web + Online + Mobile** button             | Implemented 2026-12-12; the button seen in the app; what it does has no test and is not yet tried                                                                                                                                                                                                                               |
| Amendment — no dev port, no "ready"                              | Approved by the user 2026-12-12: a run without a saved dev port shows "running, no port set" with **Set port**; the start set opens the settings of the first repository missing one instead of starting. Covered by `GitOverview.test.tsx`; Web and Online seen that way in the app                                            |
| Follow-up — the cards start at the top of the box                | Asked for by the user 2026-12-12: the toolbar, the Device panel and the read-only notice keep their own height in `styles.css`, so the list takes the rest. Installed, not yet seen                                                                                                                                             |
| Follow-up — each remote row names its apps                       | Asked for by the user 2026-12-12: "remote · used by tpa-web, tpa-online". Installed, not yet seen; no test checks the text                                                                                                                                                                                                      |
| Follow-up — one list, no Active / All tabs                       | Asked for by the user 2026-12-12, replacing unit 1's two views: a running card shows its state, address and Open / Device / Set port / Logs on a line at its foot; cards keep their order; the backend rows sit above the cards; the start button keeps its own row. Covered by `GitOverview.test.tsx`; installed, not yet seen |

Checks run 2026-12-12, before the follow-ups: the desktop typecheck is clean, and
`project-run`, `run-ipc`, `GitOverview` and `EditorPane` tests pass, 132 of 132. After all
three follow-ups: the desktop typecheck is clean again, and `GitOverview` and `EditorPane`
pass, 25 of 25; `project-run` and `run-ipc` were not rerun, as nothing they cover changed.
Installed with all three follow-ups the same day.

Decided with the user on 2026-12-12: the backend is remote only (a labelled address with
**Open**, nothing to start); one start set, Web + Online + Mobile, as a fixed button, not
editable sets; the wrapper keeps a `PORT` that is already set.

## Current / Issue

```mermaid
flowchart TD
  Run[Run on tpa-web] --> Shell["login shell -l -i -c 'export PORT=32001; npm run dev'"]
  Shell --> Wrapper["npm() in ~/bin/tpaDevPort.zsh → tpaDevPort.mjs 30010"]
  Wrapper -->|"env PORT = 30010 (line 98)"| Next[next dev on :30010]
  Run -->|"right after spawn (project-run.ts:603)"| Running[state 'running']
  Running --> Box[Repositories card: Run/Stop, no address]
  Rail[rail tile ▲ approval / ■ question] -->|click| Project[opens the project, not the conversation]
```

- Chorus's `PORT` never reaches `tpa-web`: the wrapper overwrites it, and its kill prompt would
  appear inside the run terminal (node-pty is a TTY).
- `running` means "a process exists", not "the app answers".
- A card shows Git and Run together and never where the app is.
- Nothing tells web, mobile and backend apart; there is no device link for Metro.

## Proposed

```mermaid
flowchart TD
  Header["Repositories  [Active 3] [All 12]  [Start Web + Online + Mobile]"]
  Header --> Active[Active view]
  Active --> W["● tpa-web ready · localhost:32001 · [Open] [Logs] [Stop]"]
  Active --> O["◐ tpa-online starting · :32002 · [Logs] [Stop]"]
  Active --> M["● tpa-mobile ready · Metro :32003 · [Device] [Logs] [Stop]"]
  Active --> B["○ backend remote · 88.99.104.107:30081 · [Open]"]
  Rail[rail ▲ mark] -->|click| Conv[the conversation waiting on you]
  Conv -->|decision made| Back[back to where you were]
```

```mermaid
stateDiagram-v2
  [*] --> starting: spawn
  starting --> ready: dev port answers
  starting --> exited: leader exits
  ready --> stopping: Stop
  stopping --> exited
  exited --> [*]
```

## Code Changes

### `~/agent-home/bin/tpaDevPort.mjs` (outside this repo)

```js
const [rawPort, ...command] = process.argv.slice(2)
const fixed = Number(rawPort)
const inherited = Number(process.env.PORT)
const port = Number.isInteger(inherited) && inherited >= 1 && inherited <= 65535 ? inherited : fixed

if (!Number.isInteger(fixed) || fixed < 1 || fixed > 65535 || command.length === 0) {
  console.error('usage: node tpaDevPort.mjs <port> <command> [args...]')
  process.exit(1)
}
```

`listeners()`, the prompt and `env: { ...process.env, PORT: String(port) }` already read `port`,
so the busy check and the child both use the effective port. A terminal with no `PORT` keeps 30010.

### `apps/desktop/src/shared/run-ipc.ts`

```ts
z.object({
  kind: z.literal('running'),
  token: z.number().int(),
  active: RunCommandShape,
  pgid: z.number().int(),
  ready: z.boolean(),
}),
```

```ts
export const RunAppShape = z.object({
  kind: z.enum(['web', 'mobile']),
  deviceUrl: z.string().nullable(),
})

export const RunStateShape = RunSnapshotShape.extend({
  commands: RunCommandsShape.nullable(),
  available: z.boolean(),
  devPort: z.number().int().nullable().optional(),
  devPortSuggestion: z.number().int().nullable().optional(),
  devPortRefused: DevPortRefusalShape.optional(),
  app: RunAppShape.nullable().optional(),
  origin: z.string().nullable().optional(),
})
```

### `apps/desktop/src/main/project-run.ts`

```ts
| {
    readonly kind: 'running'
    readonly token: number
    readonly active: ActiveCommand
    readonly pgid: number
    readonly ready: boolean
  }
```

```ts
export interface ProjectRunnerDeps {
  readonly probe?: (port: number) => Promise<boolean>
}

const READY_POLL_MS = 500

export function portAnswers(port: number): Promise<boolean> {
  const attempt = (host: string): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = connect({ host, port })
      const done = (open: boolean): void => {
        socket.destroy()
        resolve(open)
      }
      socket.setTimeout(400, () => {
        done(false)
      })
      socket.once('connect', () => {
        done(true)
      })
      socket.once('error', () => {
        done(false)
      })
    })
  return attempt('127.0.0.1').then((open) => open || attempt('::1'))
}
```

```ts
    this.publish(entry, {
      kind: 'running',
      token: run.token,
      active: run.active,
      pgid: pid,
      ready: prepared.devPort === null,
    })
    if (prepared.devPort !== null) this.awaitReady(entry, run, pid, prepared.devPort)
  }

  private awaitReady(entry: Entry, run: Run, pid: number, port: number): void {
    const probe = this.deps.probe ?? portAnswers
    const live = (): boolean => !isSuperseded(entry, run) && !run.exited && !isDisposed(entry)
    const attempt = (): void => {
      if (!live()) return
      void probe(port).then((open) => {
        if (!live()) return
        if (open) {
          this.publish(entry, { kind: 'running', token: run.token, active: run.active, pgid: pid, ready: true })
          return
        }
        run.readyTimer = setTimeout(attempt, READY_POLL_MS)
      })
    }
    attempt()
  }
```

`Run` gains `readyTimer: ReturnType<typeof setTimeout> | null`, cleared wherever the run is
cleared or stopped.

### `apps/desktop/src/main/project-scripts.ts`

```ts
function declaresDevClient(manifest: Record<string, unknown> | null): boolean {
  return ['dependencies', 'devDependencies'].some((field) => {
    const dependencies = manifest?.[field]
    return isRecord(dependencies) && Object.hasOwn(dependencies, 'expo-dev-client')
  })
}
```

`DetectedScripts` gains `devClient: boolean` and `scheme: string | null`, the latter read from
`app.json`'s `expo.scheme`.

### `apps/desktop/src/main/run-ipc.ts`

```ts
  private readonly apps = new Map<string, DetectedScripts>()

  private appOf(project: RunProject, devPort: number | null): RunApp | null {
    const detected = this.apps.get(project.canonicalRoot)
    if (detected === undefined) {
      void this.deps.detect(project.canonicalRoot).then((found) => {
        this.apps.set(project.canonicalRoot, found)
        this.announceRoot(project.canonicalRoot)
      })
      return null
    }
    if (!detected.expo) return { kind: 'web', deviceUrl: null }
    const address = lanAddress()
    if (devPort === null || address === null) return { kind: 'mobile', deviceUrl: null }
    const metro = `http://${address}:${String(devPort)}`
    return {
      kind: 'mobile',
      deviceUrl:
        detected.devClient && detected.scheme !== null
          ? `${detected.scheme}://expo-development-client/?url=${encodeURIComponent(metro)}`
          : `exp://${address}:${String(devPort)}`,
    }
  }

  private stateOf(projectId: string, repo: string | undefined): RunState {
    const project = this.deps.project(projectId, repo)
    const devPort = project?.devPort ?? null
    return {
      ...this.deps.runner.snapshot(projectId, repo),
      commands: project?.runCommands ?? null,
      available: project !== null && this.available(project),
      devPort,
      devPortSuggestion: this.deps.suggestDevPort(),
      app: project === null ? null : this.appOf(project, devPort),
      origin: project?.trafficOrigin ?? null,
    }
  }
```

```ts
export function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    const found = addresses?.find((each) => each.family === 'IPv4' && !each.internal)
    if (found !== undefined) return found.address
  }
  return null
}
```

### `apps/desktop/src/renderer/src/run-status.ts`

```ts
export type RunPhase = 'idle' | 'starting' | 'ready' | 'noPort' | 'stopping' | 'failed'

export function runPhase(run: RunState | null | undefined): RunPhase {
  const process = run?.process
  if (process === undefined) return 'idle'
  if (process.kind === 'starting') return 'starting'
  if (process.kind === 'running') {
    if (run?.devPort == null) return 'noPort'
    return process.ready ? 'ready' : 'starting'
  }
  if (process.kind === 'stopping') return 'stopping'
  if (process.kind === 'failed') return 'failed'
  if (process.kind === 'exited')
    return process.code === 0 || process.code === null ? 'idle' : 'failed'
  return 'idle'
}
```

`runStatusText` shows `run.starting` for a running process that is not ready yet.

**No dev port, no "ready" (amended 2026-12-12, the user's call).** A run in a folder with no saved
dev port is `noPort`: its row says "running, no port set" with a **Set port** action that opens the
repository's settings on Command, never "ready" and never **Open** — Chorus does not know where it
listens. `tpa-web` and `tpa-online` had no dev port saved that day.

### `apps/desktop/src/renderer/src/RepositoryPanel.tsx`

```tsx
const START_SET = ['tpa-web', 'tpa-online', 'tpa-mobile'] as const

const [view, setView] = useState<'active' | 'all'>('active')
const [started, setStarted] = useState<readonly string[]>([])
const active = targets.filter((target) => {
  const phase = runPhase(runs.get(target.repo))
  return phase === 'starting' || phase === 'ready' || phase === 'stopping' || phase === 'failed'
})
const origins = [
  ...new Set([...runs.values()].flatMap((run) => (run?.origin == null ? [] : [run.origin]))),
]
const setTargets = START_SET.map((name) => targets.find((target) => target.name === name))
const startSet = async (): Promise<void> => {
  const missing = setTargets.find(
    (target) => target !== undefined && runs.get(target.repo)?.devPort == null
  )
  if (missing !== undefined) {
    onSettings(missing.repo, 'command')
    return
  }
  const launched: string[] = []
  for (const target of setTargets) {
    const run = target === undefined ? undefined : runs.get(target.repo)
    const command = run?.commands?.commands.find((item) => item.id === run.commands?.defaultId)
    if (target?.repo === undefined || command === undefined || canStopRun(run)) continue
    const reply = await window.chorus.startRun({
      projectId: repos.projectId,
      repo: target.repo,
      commandId: command.id,
    })
    if (reply.process.kind !== 'failed') launched.push(target.repo)
  }
  setStarted(launched)
  setView('active')
}
const stopSet = async (): Promise<void> => {
  for (const repo of started) {
    if (canStopRun(runs.get(repo)))
      await window.chorus.stopRun({ projectId: repos.projectId, repo })
  }
  setStarted([])
}
```

```tsx
;<div className="repository-view-switch" role="tablist" aria-label={t('project.repos.views')}>
  <button
    type="button"
    role="tab"
    aria-selected={view === 'active'}
    onClick={() => setView('active')}
  >
    {t('project.repos.activeView', { count: active.length + origins.length })}
  </button>
  <button type="button" role="tab" aria-selected={view === 'all'} onClick={() => setView('all')}>
    {t('project.repos.allView', { count: repos.units.length })}
  </button>
</div>
{
  setTargets.every((target) => target !== undefined) &&
    (started.length === 0 ? (
      <button type="button" className="traffic-action" onClick={() => void startSet()}>
        {t('project.repos.startSet')}
      </button>
    ) : (
      <button type="button" className="traffic-action" onClick={() => void stopSet()}>
        {t('project.repos.stopSet')}
      </button>
    ))
}
```

An Active row renders the state dot, the name, the address and the actions for its kind:

```tsx
const phase = runPhase(run)
const address = run?.devPort == null ? null : `localhost:${String(run.devPort)}`
<li className="repository-active" data-phase={phase}>
  <span className="repository-active-name">{target.name}</span>
  <span className="repository-active-state">{t(`project.repos.phase.${phase}`)}</span>
  {address !== null && <code className="repository-active-address">{address}</code>}
  {run?.app?.kind === 'web' && phase === 'ready' && address !== null && (
    <button type="button" className="traffic-action" onClick={() => props.onOpenAddress(`http://${address}`)}>
      {t('project.repos.open')}
    </button>
  )}
  {run?.app?.kind === 'mobile' && run.app.deviceUrl !== null && phase === 'ready' && (
    <button type="button" className="traffic-action" onClick={() => setDevice(run.app?.deviceUrl ?? null)}>
      {t('project.repos.device')}
    </button>
  )}
  <button type="button" className="traffic-action" onClick={() => props.onLogs(target.repo)}>
    {t('project.repos.logs')}
  </button>
</li>
```

The remote row renders each distinct `origin` with **Open** only. **Device** opens a small
popover with the link as a QR code (`qrcode`'s `toString(url, { type: 'svg' })`, a NEW
dependency) and the link as copyable text. A refused start shows the existing "Running in
MOBILE → Open" refusal on that row.

### `apps/desktop/src/renderer/src/workspace/EditorPane.tsx`

```tsx
onOpenAddress={(address) => {
  const tab = openBrowserTab(projectId)
  if (tab === null) return
  setPendingAddresses((current) => ({ ...current, [tab]: address }))
  commitLayout()
}}
onLogs={(target) => {
  chooseRepo(projectId, target ?? null)
  if (terminalCollapsed) revealInRow(terminalBox.current)
}}
```

`BrowserPanel` gains `pendingAddress?: string`; after its attach replies it calls
`navigateBrowser({ browserId, address })` once, the way `web-pages.ts` does for app web tabs.

### `apps/desktop/src/renderer/src/workspace/QuickRail.tsx`

```tsx
const waiting = useWaitingConversation(props.conversationIds)
<li …>
  <button type="button" className="rail-project" …>…</button>
  {waiting !== null && (
    <button
      type="button"
      className="rail-project-decision"
      data-state={waiting.state}
      aria-label={t(`rail.openDecision.${waiting.state}`, { project: props.project.name })}
      onClick={() => props.onOpenDecision(props.project.id, waiting.conversationId)}
    />
  )}
</li>
```

### `apps/desktop/src/renderer/src/workspace/hooks.ts`

```ts
export function useWaitingConversation(
  conversationIds: readonly string[]
): { readonly conversationId: string; readonly state: 'approval' | 'question' } | null {
  return useWorkspaceStore(
    useShallow((state) => {
      const approval = conversationIds.find((id) => (state.pulses[id]?.approvalIds.length ?? 0) > 0)
      if (approval !== undefined) return { conversationId: approval, state: 'approval' as const }
      const question = conversationIds.find((id) => (state.pulses[id]?.questionIds.length ?? 0) > 0)
      return question === undefined
        ? null
        : { conversationId: question, state: 'question' as const }
    })
  )
}
```

### `apps/desktop/src/renderer/src/App.tsx`

```tsx
const returnTo = useRef<{ projectId: string; conversationId: string | null } | null>(null)
const openDecision = (projectId: string, conversationId: string): void => {
  const store = useWorkspaceStore.getState()
  const current = store.activeProjectId
  returnTo.current =
    current === null ? null : { projectId: current, conversationId: focusedConversationOf(store) }
  store.openProject(projectId)
  store.adoptConversation(projectId, conversationId)
  store.showConversation(projectId, conversationId)
  pendingReturn.current = conversationId
}
useEffect(
  () =>
    useWorkspaceStore.subscribe((state) => {
      const target = pendingReturn.current
      const back = returnTo.current
      if (target === null || back === null) return
      const pulse = state.pulses[target]
      if ((pulse?.approvalIds.length ?? 0) > 0 || (pulse?.questionIds.length ?? 0) > 0) return
      pendingReturn.current = null
      returnTo.current = null
      if (focusedConversationOf(state) !== target) return
      state.openProject(back.projectId)
      if (back.conversationId !== null) state.showConversation(back.projectId, back.conversationId)
    }),
  []
)
```

The card itself needs no scroll: approvals and questions sit in the conversation's dock, and
`ApprovalCard` and `QuestionCard` already focus their first control once shown.

### `apps/desktop/src/renderer/src/i18n/en.json`

`project.repos.views`, `activeView`, `allView`, `startSet` ("Start Web + Online + Mobile"),
`stopSet`, `open`, `device`, `logs`, `phase.{idle,starting,ready,stopping,failed}`, `remote`,
and `rail.openDecision.{approval,question}`.

### Tests

```ts
it('reports ready only once the dev port answers', async () => {
  const answers = [false, false, true]
  const { runner, published } = build({ probe: () => Promise.resolve(answers.shift() ?? true) })
  await runner.run('p1', 'dev')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(
    published()
      .filter((state) => state.process.kind === 'running')
      .map((state) => state.process.ready)
  ).toEqual([false, true])
})
```

```tsx
it('lists only live services and the remote backend in the Active view', () => {
  render(
    <RepositoryPanel
      {...props}
      runs={
        new Map([
          [web, readyWeb],
          [mobile, null],
        ])
      }
    />
  )
  const active = within(screen.getByRole('list', { name: 'project.repos.activeView' }))
  expect(active.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringContaining('tpa-web'),
    expect.stringContaining('88.99.104.107:30081'),
  ])
})
```

Plus: `startSet` starts the three and `stopSet` stops only those it started; a row refused
because another project owns the folder shows that owner; the rail's decision button opens the
waiting conversation and returns once its decision is made.

## Final Flow

```mermaid
sequenceDiagram
  actor You
  participant Box as Repositories box
  participant Main as Chorus main
  participant App as tpa-web
  participant Rail
  You->>Box: Start Web + Online + Mobile
  Box->>Main: startRun × 3
  Main->>App: export PORT=32001; npm run dev
  Note over App: wrapper keeps PORT 32001
  Main-->>Box: running (ready: false) — "starting"
  Main->>App: probe :32001 every 500 ms
  Main-->>Box: running (ready: true) — "ready", Open on
  You->>Box: Open
  Box->>Box: new Browser tab at http://localhost:32001
  Rail-->>You: ▲ on MOBILE
  You->>Rail: click ▲
  Rail->>You: the MOBILE conversation, Allow focused
  You->>Rail: Allow
  Rail->>You: back to the tpa-web conversation
```
