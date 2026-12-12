import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitBoxState } from '../../shared/git-ipc.js'
import type { RepoInfo } from '../../shared/repos-ipc.js'

export type RepositoryUnit = RepoInfo & { readonly repo: string | undefined }
type Work = 'fetch' | 'sync'
type States = Readonly<Record<string, GitBoxState | null | undefined>>

export function useRepositoryGit(
  projectId: string,
  units: readonly RepositoryUnit[],
  enabled: boolean,
  onUpdated: () => void
) {
  const [states, setStates] = useState<States>({})
  const [results, setResults] = useState<States>({})
  const [working, setWorking] = useState<Work | null>(null)
  const busy = useRef(false)
  const revision = useRef(0)

  useEffect(() => {
    if (!enabled || working !== null) return undefined
    const ticket = ++revision.current
    for (const unit of units) {
      const request = { projectId, ...(unit.repo === undefined ? {} : { repo: unit.repo }) }
      void window.chorus
        .readGitState(request)
        .catch(() => null)
        .then((state) => {
          if (ticket === revision.current) setStates((before) => ({ ...before, [unit.id]: state }))
        })
    }
    return () => {
      revision.current++
    }
  }, [enabled, projectId, units, working])

  const runAll = async (work: Work): Promise<void> => {
    if (!enabled || busy.current) return
    busy.current = true
    revision.current++
    setWorking(work)
    setResults({})
    try {
      for (const unit of units) {
        const request = { projectId, ...(unit.repo === undefined ? {} : { repo: unit.repo }) }
        const state = await (
          work === 'fetch' ? window.chorus.fetchGit(request) : window.chorus.syncGit(request)
        ).catch(() => null)
        setStates((before) => ({ ...before, [unit.id]: state }))
        setResults((before) => ({ ...before, [unit.id]: state }))
      }
    } finally {
      busy.current = false
      setWorking(null)
      onUpdated()
    }
  }

  return { states, results, working, runAll }
}

export function RepositoryStatus(props: {
  readonly unit: RepositoryUnit
  readonly state: GitBoxState | null | undefined
  readonly result: GitBoxState | null | undefined
}): React.JSX.Element {
  const { t } = useTranslation()
  const { unit, state, result } = props
  const branch = state?.available === true ? (state.branch ?? t('git.detached')) : unit.branch
  const changed = state?.dirtyCount ?? unit.changed
  const track = state?.available === true ? state.track : undefined
  const details: string[] = []
  if (track?.kind === 'tracking') {
    if (track.ahead > 0) details.push(t('git.ahead', { count: track.ahead }))
    if (track.behind > 0) details.push(t('git.behind', { count: track.behind }))
    if (details.length === 0) details.push(t('git.overview.even'))
  } else if (track?.kind === 'gone') {
    details.push(t('git.overview.gone'))
  } else if (track?.kind === 'none') {
    details.push(t('git.noUpstream'))
  }
  const outcome = result === undefined ? state : result
  let problem = outcome?.error ?? null
  if (outcome?.failure != null) {
    problem = t(`git.failure.${outcome.failure}`, { count: outcome.dirtyCount })
  } else if (
    problem === null &&
    (outcome === null || state === null || state?.available === false)
  ) {
    problem = t('git.overview.unreadable')
  }

  return (
    <span className="repository-status">
      {branch !== null && (
        <span className="repository-branch" title={branch}>
          {branch}
        </span>
      )}
      {details.map((detail) => (
        <span key={detail}>{detail}</span>
      ))}
      {changed !== null && changed > 0 && (
        <span className="repository-changed">{t('project.repos.changed', { count: changed })}</span>
      )}
      {outcome?.syncNote != null && <span>{t(`git.syncNote.${outcome.syncNote}`)}</span>}
      {problem !== null && <span className="repository-problem">{problem}</span>}
    </span>
  )
}
