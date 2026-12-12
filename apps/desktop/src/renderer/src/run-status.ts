import type { TFunction } from 'i18next'
import type { RunFailureShape, RunSnapshotShape, RunState } from '../../shared/run-ipc.js'
import type { FolderHold, FolderOwner } from '../../shared/traffic-ipc.js'

export const RUN_FAILURE_KEYS: Record<RunFailureShape, string> = {
  'not-local': 'run.failedNotLocal',
  'unsupported-platform': 'run.failedPlatform',
  'unsupported-shell': 'run.failedShell',
  'no-command': 'run.failedNoCommand',
  'no-origin': 'run.failedNoOrigin',
  'no-variable': 'run.failedNoVariable',
  'capture-failed': 'run.failedCapture',
  'no-redirect': 'run.failedRedirect',
  'spawn-failed': 'run.failedSpawn',
  cancelled: 'run.failedCancelled',
  'stop-incomplete': 'run.failedStopIncomplete',
  'owned-elsewhere': 'run.failedOwnedElsewhere',
}

const OWNER_KEYS: Record<FolderHold, string> = {
  proxy: 'project.ownedByProxy',
  run: 'project.ownedByRun',
  capture: 'project.ownedByCapture',
}

export const ownerText = (owner: FolderOwner, t: TFunction): string =>
  t(OWNER_KEYS[owner.hold], { project: owner.project })

export function runBusy(run: RunSnapshotShape | null | undefined): boolean {
  const kind = run?.process.kind
  return kind === 'starting' || kind === 'running' || kind === 'stopping'
}

export function canStopRun(run: RunSnapshotShape | null | undefined): boolean {
  return run?.cleanupPending === true || runBusy(run)
}

export type RunPhase = 'idle' | 'starting' | 'ready' | 'noPort' | 'stopping' | 'failed'

export function runPhase(run: RunState | null | undefined): RunPhase {
  const current = run?.process
  if (current === undefined) return 'idle'
  switch (current.kind) {
    case 'starting':
      return 'starting'
    case 'running':
      if (run?.devPort == null) return 'noPort'
      return current.ready === false ? 'starting' : 'ready'
    case 'stopping':
      return 'stopping'
    case 'failed':
      return 'failed'
    case 'exited':
      return current.code === null || current.code === 0 ? 'idle' : 'failed'
    case 'idle':
      return 'idle'
  }
}

export function runStatusText(run: RunSnapshotShape | null | undefined, t: TFunction): string {
  const current = run?.process ?? { kind: 'idle' as const }
  switch (current.kind) {
    case 'idle':
      return t('run.notStarted')
    case 'starting':
      return t('run.starting', { label: current.active.label })
    case 'running':
      return current.ready === false
        ? t('run.starting', { label: current.active.label })
        : t('run.running', { label: current.active.label })
    case 'stopping':
      return t('run.stopping')
    case 'exited':
      return current.code === null
        ? t('run.exitedUnknown', { label: current.active.label })
        : t('run.exited', { label: current.active.label, code: current.code })
    case 'failed':
      return current.owner === undefined
        ? t(RUN_FAILURE_KEYS[current.reason])
        : ownerText(current.owner, t)
  }
}
