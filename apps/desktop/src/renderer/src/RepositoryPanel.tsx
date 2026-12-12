import { toDataURL } from 'qrcode'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitBoxState } from '../../shared/git-ipc.js'
import type { RunSnapshotShape, RunState } from '../../shared/run-ipc.js'
import { RepositoryStatus, useRepositoryGit, type RepositoryUnit } from './GitOverview.js'
import type { RepositorySettingsTab } from './RepositorySettingsDialog.js'
import { canStopRun, runPhase, runStatusText, type RunPhase } from './run-status.js'
import type { ProjectRuns } from './workspace/hooks.js'

function revealSelectedRow(button: HTMLButtonElement | null): void {
  const list = button?.closest('ul')
  if (button === null || list == null) return
  const viewport = list.getBoundingClientRect()
  const row = button.getBoundingClientRect()
  if (row.top < viewport.top) list.scrollTop += row.top - viewport.top
  else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom
}

interface RepositoryPanelProps {
  readonly projectId: string
  readonly units: readonly RepositoryUnit[]
  readonly width: number
  readonly selected: string | undefined
  readonly scopeName: string
  readonly selectable: boolean
  readonly ready: boolean
  readonly onSelect: (repo: string | undefined) => void
  readonly onGitUpdated: () => void
  readonly runs: ProjectRuns
  readonly savingSelected: boolean
  readonly onSettings: (repo: string | undefined, tab: RepositorySettingsTab) => void
  readonly onOpenAddress: (address: string) => void
  readonly onLogs: (repo: string | undefined) => void
}

const START_SET = ['tpa-web', 'tpa-online', 'tpa-mobile'] as const

const ACTIVE_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
  'starting',
  'ready',
  'noPort',
  'stopping',
  'failed',
])

const defaultCommandOf = (run: RunState | null | undefined) => {
  const saved = run?.commands
  return saved == null ? undefined : saved.commands.find((item) => item.id === saved.defaultId)
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

interface RowTarget {
  readonly repo: string | undefined
  readonly name: string
  readonly path?: string
  readonly worktree?: boolean
  readonly missing?: boolean
  readonly unit?: RepositoryUnit
}

function RepositoryRow(props: {
  readonly projectId: string
  readonly target: RowTarget
  readonly run: RunState | null | undefined
  readonly gitState: GitBoxState | null | undefined
  readonly gitResult: GitBoxState | null | undefined
  readonly selected: boolean
  readonly selectable: boolean
  readonly saving: boolean
  readonly onSelect: RepositoryPanelProps['onSelect']
  readonly onSettings: RepositoryPanelProps['onSettings']
  readonly onOpenAddress: RepositoryPanelProps['onOpenAddress']
  readonly onLogs: RepositoryPanelProps['onLogs']
  readonly onDevice: (name: string, url: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { projectId, target, run, selected } = props
  const phase = runPhase(run)
  const port = run?.devPort ?? null
  const address = port === null ? null : `localhost:${String(port)}`
  const kind = run?.app?.kind
  const deviceUrl = run?.app?.deviceUrl ?? null
  const nameId = useId()
  const actionId = useId()
  const editLabel = t('project.repos.editSettingsFor', { repo: target.name })
  const [pending, setPending] = useState<'run' | 'stop' | null>(null)
  const request = useRef<{ readonly action: 'run' | 'stop' } | null>(null)
  const [refusal, setRefusal] = useState<{ state: RunState; message: string } | null>(null)
  const saved = run?.commands
  const command =
    saved == null ? undefined : saved.commands.find((item) => item.id === saved.defaultId)
  const stop = canStopRun(run)
  const active = stop && run && 'active' in run.process ? run.process.active : null
  const displayCommand = active ?? command
  const needsSetup = run?.available === true && command === undefined
  const action = stop ? 'stop' : needsSetup ? 'setup' : 'run'
  const stopping = run?.process.kind === 'stopping'
  const disabled =
    (!props.selectable && target.repo !== undefined) ||
    run == null ||
    (!stop && (!run.available || target.missing === true || props.saving)) ||
    stopping ||
    pending === action

  const act = async (): Promise<void> => {
    if (disabled) return
    if (action === 'setup') {
      props.onSettings(target.repo, 'command')
      return
    }
    if (request.current?.action === action) return
    const ticket = { action } as const
    request.current = ticket
    setPending(action)
    setRefusal(null)
    const place = target.repo === undefined ? { projectId } : { projectId, repo: target.repo }
    try {
      let reply: RunSnapshotShape
      if (action === 'stop') {
        reply = await window.chorus.stopRun(place)
      } else {
        if (command === undefined) return
        reply = await window.chorus.startRun({ ...place, commandId: command.id })
      }
      if (request.current === ticket && reply.process.kind === 'failed') {
        setRefusal({ state: run, message: runStatusText(reply, t) })
      }
    } catch {
      if (request.current === ticket) setRefusal({ state: run, message: t('run.actionFailed') })
    } finally {
      if (request.current === ticket) {
        request.current = null
        setPending(null)
      }
    }
  }

  const live = run?.process.kind === 'starting' || run?.process.kind === 'running'
  let label = t('run.run', { label: command?.label ?? '' })
  if (stopping) label = t('run.stopping')
  else if (stop) label = t(run?.process.kind === 'failed' ? 'run.retryStop' : 'run.stop')
  else if (needsSetup) label = t('run.setUp')
  const failure =
    run?.process.kind === 'failed'
      ? runStatusText(run, t)
      : refusal !== null && refusal.state === run
        ? refusal.message
        : null

  return (
    <li className="repository-item" aria-labelledby={nameId} data-selected={selected}>
      <button
        type="button"
        className="repository-row"
        aria-pressed={selected}
        disabled={!props.selectable || target.missing === true}
        ref={selected ? revealSelectedRow : undefined}
        data-worktree={target.worktree === true}
        title={target.path ?? target.name}
        onClick={() => {
          if (!selected) props.onSelect(target.repo)
        }}
      >
        <span className="repository-row-name" id={nameId}>
          {target.worktree === true && <span aria-hidden="true">↳ </span>}
          {target.name}
        </span>
        {selected && (
          <span className="repository-row-check" aria-hidden="true">
            ✓
          </span>
        )}
        {displayCommand != null && (
          <code className="repository-command" title={displayCommand.label}>
            {displayCommand.command}
          </code>
        )}
        {target.missing === true ? (
          <span className="repository-command-hint">{t('project.repos.missing')}</span>
        ) : displayCommand == null && !needsSetup ? (
          <span className="repository-command-hint">
            {run === undefined && props.selectable
              ? t('project.repos.loadingCommand')
              : t('project.repos.commandUnavailable')}
          </span>
        ) : null}
        {target.unit !== undefined && (
          <RepositoryStatus unit={target.unit} state={props.gitState} result={props.gitResult} />
        )}
      </button>
      <button
        type="button"
        className="traffic-action run-primary repository-run-action"
        aria-labelledby={`${actionId} ${nameId}`}
        data-run-action={action}
        data-live={live}
        aria-haspopup={action === 'setup' ? 'dialog' : undefined}
        disabled={disabled}
        onClick={() => {
          void act()
        }}
      >
        <span className="run-capture-icon" aria-hidden="true">
          ⇄
        </span>
        {live && <span className="traffic-live-dot" aria-hidden="true" />}
        <span id={actionId} className="run-primary-label">
          {label}
        </span>
      </button>
      <button
        type="button"
        className="traffic-action repository-edit"
        data-run-action="edit"
        aria-haspopup="dialog"
        aria-label={editLabel}
        title={editLabel}
        disabled={target.missing === true || (!props.selectable && target.repo !== undefined)}
        onClick={() => {
          props.onSettings(target.repo, 'capture')
        }}
      >
        {t('project.repos.edit')}
      </button>
      {ACTIVE_PHASES.has(phase) && (
        <div className="repository-service" data-phase={phase}>
          <span className="repository-active-dot" aria-hidden="true" />
          <span className="repository-active-state">{t(`project.repos.phase.${phase}`)}</span>
          {address !== null && phase !== 'noPort' && (
            <code className="repository-active-address">
              {kind === 'mobile' ? t('project.repos.metro', { address }) : address}
            </code>
          )}
          <span className="repository-service-actions">
            {phase === 'ready' && kind === 'web' && address !== null && (
              <button
                type="button"
                className="traffic-action"
                onClick={() => {
                  props.onOpenAddress(`http://${address}`)
                }}
              >
                {t('project.repos.open')}
              </button>
            )}
            {phase === 'ready' && kind === 'mobile' && deviceUrl !== null && (
              <button
                type="button"
                className="traffic-action"
                onClick={() => {
                  props.onDevice(target.name, deviceUrl)
                }}
              >
                {t('project.repos.device')}
              </button>
            )}
            {phase === 'noPort' && (
              <button
                type="button"
                className="traffic-action"
                aria-haspopup="dialog"
                onClick={() => {
                  props.onSettings(target.repo, 'command')
                }}
              >
                {t('project.repos.setPort')}
              </button>
            )}
            <button
              type="button"
              className="traffic-action"
              onClick={() => {
                props.onLogs(target.repo)
              }}
            >
              {t('project.repos.logs')}
            </button>
          </span>
        </div>
      )}
      {failure !== null && (
        <span className="repository-run-error" role="alert">
          {failure}
        </span>
      )}
    </li>
  )
}

export function RepositoryPanel({
  runs,
  savingSelected,
  onSettings,
  onOpenAddress,
  onLogs,
  ...repos
}: RepositoryPanelProps): React.JSX.Element {
  const { t } = useTranslation()
  const titleId = useId()
  const [started, setStarted] = useState<readonly string[]>([])
  const [device, setDevice] = useState<{
    readonly name: string
    readonly url: string
    readonly image: string | null
  } | null>(null)
  const git = useRepositoryGit(repos.projectId, repos.units, repos.selectable, repos.onGitUpdated)
  const targets: RowTarget[] = repos.units.map((unit) => ({
    repo: unit.repo,
    name: unit.name,
    path: unit.id,
    worktree: unit.worktreeOf != null,
    unit,
  }))
  const listed = new Set(targets.map((target) => target.repo))
  const missing = new Set<string>()
  for (const [repo, run] of runs) {
    if (repo !== undefined && !listed.has(repo) && canStopRun(run)) missing.add(repo)
  }
  if (repos.ready && repos.selected !== undefined && !listed.has(repos.selected)) {
    missing.add(repos.selected)
  }
  for (const repo of missing) {
    targets.push({
      repo,
      name: repo === repos.selected ? repos.scopeName : repo,
      path: repo,
      missing: true,
    })
  }
  const placeOf = (repo: string | undefined) =>
    repo === undefined ? { projectId: repos.projectId } : { projectId: repos.projectId, repo }
  const origins = new Map<string, string[]>()
  for (const [repo, run] of runs) {
    if (run?.origin == null) continue
    const users = origins.get(run.origin) ?? []
    const name = targets.find((target) => target.repo === repo)?.name
    if (name !== undefined) users.push(name)
    origins.set(run.origin, users)
  }
  const setTargets = START_SET.map((name) =>
    targets.find((target) => target.name === name && target.missing !== true)
  )
  const setAvailable = repos.selectable && setTargets.every((target) => target !== undefined)
  const setLive = started.some((repo) => canStopRun(runs.get(repo)))
  const startSet = async (): Promise<void> => {
    const unready = setTargets.find((target) => {
      const run = target === undefined ? undefined : runs.get(target.repo)
      return target !== undefined && (run?.devPort == null || defaultCommandOf(run) === undefined)
    })
    if (unready !== undefined) {
      onSettings(unready.repo, 'command')
      return
    }
    const launched: string[] = []
    for (const target of setTargets) {
      if (target?.repo === undefined) continue
      const run = runs.get(target.repo)
      const command = defaultCommandOf(run)
      if (command === undefined || canStopRun(run)) continue
      const reply = await window.chorus
        .startRun({ ...placeOf(target.repo), commandId: command.id })
        .catch(() => null)
      if (reply !== null && reply.process.kind !== 'failed') launched.push(target.repo)
    }
    setStarted(launched)
  }
  const stopSet = async (): Promise<void> => {
    for (const repo of started) {
      if (canStopRun(runs.get(repo))) {
        await window.chorus.stopRun(placeOf(repo)).catch(() => null)
      }
    }
    setStarted([])
  }
  const showDevice = (name: string, url: string): void => {
    setDevice({ name, url, image: null })
    void toDataURL(url, { margin: 1, width: 192 }).then(
      (image) => {
        setDevice((current) => (current?.url === url ? { ...current, image } : current))
      },
      () => undefined
    )
  }
  return (
    <section
      className="repository-box"
      aria-labelledby={titleId}
      style={{ flex: `0 0 ${String(repos.width)}px` }}
    >
      <div className="conversation-dock">
        <div className="conversation-dock-tabs">
          <div className="conversation-dock-tab" data-active="true">
            <h2 id={titleId} className="conversation-dock-tab-main repository-box-title">
              {t('project.repos.title')}
              <span className="repository-count" aria-hidden="true">
                {repos.units.length}
              </span>
            </h2>
          </div>
        </div>
        {repos.selectable && repos.units.length > 0 && (
          <div className="repository-git-actions" role="group" aria-label={t('git.overview.title')}>
            <button
              type="button"
              className="traffic-action"
              disabled={!repos.ready || git.working !== null}
              onClick={() => {
                void git.runAll('fetch')
              }}
            >
              {git.working === 'fetch'
                ? t('git.fetching')
                : t('git.overview.fetchAll', { count: repos.units.length })}
            </button>
            <button
              type="button"
              className="traffic-action"
              disabled={!repos.ready || git.working !== null}
              title={t('git.overview.syncAllHint')}
              onClick={() => {
                void git.runAll('sync')
              }}
            >
              {git.working === 'sync'
                ? t('git.syncing')
                : t('git.overview.syncAll', { count: repos.units.length })}
            </button>
          </div>
        )}
      </div>
      <div className="conversation-body">
        {!repos.selectable && <p className="repository-readonly">{t('project.repos.readOnly')}</p>}
        {setAvailable && (
          <div className="repository-toolbar">
            <button
              type="button"
              className="traffic-action"
              onClick={() => {
                void (setLive ? stopSet() : startSet())
              }}
            >
              {setLive ? t('project.repos.stopSet') : t('project.repos.startSet')}
            </button>
          </div>
        )}
        {device !== null && (
          <div
            className="repository-device"
            role="group"
            aria-label={t('project.repos.deviceFor', { repo: device.name })}
          >
            {device.image !== null && (
              <img
                src={device.image}
                alt={t('project.repos.deviceQr', { repo: device.name })}
                width={192}
                height={192}
              />
            )}
            <code className="repository-device-url">{device.url}</code>
            <button
              type="button"
              className="traffic-action"
              onClick={() => {
                setDevice(null)
              }}
            >
              {t('project.repos.closeDevice')}
            </button>
          </div>
        )}
        <ul className="repository-rows">
          {[...origins].map(([origin, users]) => (
            <li key={origin} className="repository-active" data-phase="remote">
              <span className="repository-active-dot" aria-hidden="true" />
              <span className="repository-active-name">{t('project.repos.backend')}</span>
              <span className="repository-active-state">
                {users.length === 0
                  ? t('project.repos.remote')
                  : t('project.repos.remoteFor', { names: users.join(', ') })}
              </span>
              <code className="repository-active-address">{hostOf(origin)}</code>
              <span className="repository-active-actions">
                <button
                  type="button"
                  className="traffic-action"
                  onClick={() => {
                    onOpenAddress(origin)
                  }}
                >
                  {t('project.repos.open')}
                </button>
              </span>
            </li>
          ))}
          {targets.map((target) => (
            <RepositoryRow
              key={target.repo ?? ''}
              projectId={repos.projectId}
              target={target}
              run={runs.get(target.repo)}
              gitState={target.unit === undefined ? undefined : git.states[target.unit.id]}
              gitResult={target.unit === undefined ? undefined : git.results[target.unit.id]}
              selected={repos.selected === target.repo}
              selectable={repos.selectable}
              saving={savingSelected && repos.selected === target.repo}
              onSelect={repos.onSelect}
              onSettings={onSettings}
              onOpenAddress={onOpenAddress}
              onLogs={onLogs}
              onDevice={showDevice}
            />
          ))}
        </ul>
      </div>
    </section>
  )
}
