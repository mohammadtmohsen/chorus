import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { IpcResponse } from '../../shared/ipc.js'
import { ComposerMenu, type MenuItem } from './ComposerMenu.js'
import type { ContextReading } from './workspace/store.js'

type ContextAgent = 'claude' | 'codex'

export interface AgentContextState {
  readonly id: ContextAgent
  readonly reading: ContextReading | undefined
  readonly unavailable: boolean
  readonly working: boolean
  readonly pendingDecision: boolean
}

type CompactResult = IpcResponse<'conversation:compactAgent'>

function resultLabel(t: TFunction, result: CompactResult, before: number | null): string {
  switch (result.status) {
    case 'compacted':
      if (result.percent === null) return t('contextMeter.notMeasured')
      return before === null
        ? t('contextMeter.measured', { after: result.percent })
        : t('contextMeter.result', { before, after: result.percent })
    case 'refused':
      return t(`contextAction.refusal.${result.reason}`)
    case 'interrupted':
      return t('contextMeter.interrupted')
    case 'unconfirmed':
      return t('notice.code.compactionUnconfirmed')
    case 'failed':
      return result.message === ''
        ? t('notice.code.compactionFailed')
        : t('contextMeter.failed', { message: result.message })
  }
}

export function ContextMeter({
  conversationId,
  agents,
  preparing,
  menu,
  onOpen,
  onClose,
}: {
  readonly conversationId: string
  readonly agents: readonly AgentContextState[]
  readonly preparing: boolean
  readonly menu: { readonly anchor: DOMRect; readonly trigger: HTMLElement | null } | null
  readonly onOpen: (trigger: HTMLElement) => void
  readonly onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const inFlight = useRef(new Set<ContextAgent>())
  const [feedback, setFeedback] = useState<
    Partial<Record<ContextAgent, { pending: boolean; detail: string }>>
  >({})
  const [announcement, setAnnouncement] = useState('')

  const compact = async (agent: AgentContextState): Promise<void> => {
    const { id, reading } = agent
    if (preparing || agent.working || agent.pendingDecision || inFlight.current.has(id)) return
    inFlight.current.add(id)
    const before = agent.unavailable ? null : (reading?.percent ?? null)
    const name = t(`actor.${id}`)
    const report = (detail: string, pending = false): void => {
      setFeedback((previous) => ({ ...previous, [id]: { pending, detail } }))
      setAnnouncement(t('contextMeter.announcement', { agent: name, detail }))
    }
    report(t('contextMeter.compacting'), true)
    try {
      const result = await window.chorus.compactAgent({ conversationId, agentId: id })
      report(resultLabel(t, result, before))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(t('contextMeter.missingResult', { message }))
    } finally {
      inFlight.current.delete(id)
    }
  }

  let fullest: AgentContextState | undefined
  for (const agent of agents) {
    if (agent.reading === undefined) continue
    const best = fullest?.reading?.percent ?? -1
    if (agent.reading.percent > best || (agent.reading.percent === best && !agent.unavailable)) {
      fullest = agent
    }
  }
  const percent = fullest?.reading?.percent
  const busy = agents.some((agent) => feedback[agent.id]?.pending === true)
  const lastKnown = fullest?.unavailable === true
  const label = busy
    ? t('contextMeter.compacting')
    : percent === undefined
      ? t('contextMeter.empty')
      : t(lastKnown ? 'contextMeter.stale' : 'contextMeter.percent', { percent })

  const items: MenuItem[] = agents.map((agent) => {
    const { id, reading, unavailable } = agent
    const percentLabel =
      reading === undefined
        ? t('contextMeter.unavailable')
        : t(unavailable ? 'contextMeter.lastKnown' : 'contextMeter.usage', {
            percent: reading.percent,
          })
    const mark = reading?.markPercent
    const detail = [percentLabel]
    if (mark !== undefined && mark !== null) detail.push(t('contextMeter.mark', { percent: mark }))
    const outcome = feedback[id]
    if (outcome !== undefined) detail.push(outcome.detail)
    if (outcome?.pending !== true) {
      if (agent.pendingDecision) detail.push(t('contextAction.refusal.pendingDecision'))
      else if (agent.working) detail.push(t('contextAction.refusal.busy'))
    }
    return {
      key: id,
      label: t('contextMeter.compactAgent', { agent: t(`actor.${id}`) }),
      detail: detail.join(t('contextMeter.separator')),
      disabled: preparing || agent.working || agent.pendingDecision || outcome?.pending === true,
      onChoose: () => {
        void compact(agent)
      },
    }
  })

  return (
    <>
      <button
        type="button"
        className="composer-live-mode composer-context-trigger"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        data-full={percent !== undefined && percent >= 90 ? 'true' : undefined}
        data-stale={lastKnown || undefined}
        title={t('contextMeter.menu')}
        onPointerDown={(event) => {
          if (menu !== null) event.stopPropagation()
        }}
        onClick={(event) => {
          if (menu === null) onOpen(event.currentTarget)
          else onClose()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            onOpen(event.currentTarget)
          }
        }}
      >
        <span>{label}</span>
        <i aria-hidden="true" />
      </button>
      <span className="sr-only" role="status">
        {announcement}
      </span>
      {menu !== null && (
        <ComposerMenu
          items={items}
          anchor={menu.anchor}
          trigger={menu.trigger}
          label={t('contextMeter.menu')}
          onClose={onClose}
        />
      )}
    </>
  )
}
