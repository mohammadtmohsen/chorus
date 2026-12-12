import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { onHostReconnected } from './host-actions.js'
import type { TrafficRowShape } from '../../shared/ipc.js'
import type { TrafficPush } from '../../shared/traffic-ipc.js'
import { TrafficRequestInspector } from './TrafficRequestInspector.js'
import {
  applySnapshot,
  pendingUntilAttached,
  reduceTraffic,
  type TrafficStream,
} from './traffic-stream.js'

export interface TrafficAllUnit {
  readonly repo: string | undefined
  readonly name: string
}

type HttpRow = Extract<TrafficRowShape, { source: 'http' }>

interface Listed {
  readonly key: string
  readonly unit: TrafficAllUnit
  readonly stream: TrafficStream
  readonly row: HttpRow
  readonly order: number
}

const QUEUE_MAX = 500

const unitOf = (repo: string | undefined): string => repo ?? ''

const placed = (repo: string | undefined): { readonly repo?: string } =>
  repo === undefined ? {} : { repo }

function pathOf(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

export function TrafficAll(props: {
  readonly projectId: string
  readonly units: readonly TrafficAllUnit[]
  readonly shownRepo: string | undefined
  readonly shown: { readonly repo: string | undefined; readonly stream: TrafficStream } | null
}): React.JSX.Element {
  const { projectId, units, shownRepo, shown } = props
  const shownStream =
    shown !== null && shown.repo === shownRepo && shown.stream.projectId === projectId
      ? shown.stream
      : null
  const { t } = useTranslation()
  const [streams, setStreams] = useState<Readonly<Record<string, TrafficStream>>>({})
  const [picked, setPicked] = useState<string | null>(null)
  const [reconnect, setReconnect] = useState(0)
  const seen = useRef(new Map<string, number>())
  const counter = useRef(0)

  useEffect(
    () =>
      onHostReconnected(() => {
        setReconnect((current) => current + 1)
      }),
    []
  )
  const snapshotting = useRef(new Set<string>())
  const others = units.filter((unit) => unit.repo !== shownRepo)
  const othersKey = others.map((unit) => unitOf(unit.repo)).join('\u0000')

  useEffect(() => {
    let cancelled = false
    const attached = new Map<string, { readonly unit: string; readonly seq: number }>()
    let queued: TrafficPush[] = []
    const stop = window.chorus.onTraffic((push) => {
      if (push.projectId !== projectId) return
      const owner = attached.get(push.subscriptionId)
      if (owner === undefined) {
        queued = [...queued, push].slice(-QUEUE_MAX)
        return
      }
      setStreams((before) => {
        const current = before[owner.unit]
        return current === undefined
          ? before
          : { ...before, [owner.unit]: reduceTraffic(current, push) }
      })
      void window.chorus.ackTraffic({
        projectId,
        subscriptionId: push.subscriptionId,
        seq: push.kind === 'rows' ? push.seq : owner.seq,
      })
    })
    for (const unit of others) {
      void window.chorus
        .attachTraffic({ projectId, ...placed(unit.repo) })
        .then((opened) => {
          if (cancelled) {
            void window.chorus
              .detachTraffic({ projectId, subscriptionId: opened.subscriptionId })
              .catch(() => undefined)
            return
          }
          const key = unitOf(unit.repo)
          attached.set(opened.subscriptionId, { unit: key, seq: opened.seq })
          const mine = queued.filter((push) => push.subscriptionId === opened.subscriptionId)
          queued = queued.filter((push) => push.subscriptionId !== opened.subscriptionId)
          setStreams((before) => ({
            ...before,
            [key]: pendingUntilAttached(mine, {
              projectId,
              subscriptionId: opened.subscriptionId,
              captureId: opened.captureId,
              seq: opened.seq,
              rows: opened.rows,
            }),
          }))
          void window.chorus.ackTraffic({
            projectId,
            subscriptionId: opened.subscriptionId,
            seq: opened.seq,
          })
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
      stop()
      setStreams({})
      for (const subscriptionId of attached.keys()) {
        void window.chorus.detachTraffic({ projectId, subscriptionId }).catch(() => undefined)
      }
    }
  }, [projectId, othersKey, reconnect])

  useEffect(() => {
    for (const [unit, stream] of Object.entries(streams)) {
      if (!stream.needsSnapshot || snapshotting.current.has(unit)) continue
      snapshotting.current.add(unit)
      void window.chorus
        .snapshotTraffic({ projectId, subscriptionId: stream.subscriptionId, seq: stream.seq })
        .then((page) => {
          setStreams((before) => {
            const current = before[unit]
            return current?.subscriptionId === stream.subscriptionId
              ? { ...before, [unit]: applySnapshot(current, page) }
              : before
          })
        })
        .catch(() => undefined)
        .finally(() => {
          snapshotting.current.delete(unit)
        })
    }
  }, [projectId, streams])

  const rows = useMemo((): readonly Listed[] => {
    const sources = units.flatMap((unit) => {
      const stream = unit.repo === shownRepo ? shownStream : streams[unitOf(unit.repo)]
      return stream === undefined || stream === null ? [] : [{ unit, stream }]
    })
    const kept = new Map<string, number>()
    const listed = sources.flatMap(({ unit, stream }) =>
      [...stream.rows]
        .sort((left, right) => left.seq - right.seq)
        .flatMap((row): Listed[] => {
          if (row.source !== 'http') return []
          const key = `${unitOf(unit.repo)}\u0000${stream.captureId}\u0000${String(row.seq)}`
          let order = seen.current.get(key)
          if (order === undefined) {
            counter.current += 1
            order = counter.current
          }
          kept.set(key, order)
          return [{ key, unit, stream, row, order }]
        })
    )
    seen.current = kept
    return listed.sort((left, right) => right.order - left.order)
  }, [units, shownRepo, shownStream, streams])

  const selected = rows.find((listed) => listed.key === picked) ?? null

  return (
    <section className="traffic-all" aria-label={t('traffic.allLabel')}>
      {rows.length === 0 ? (
        <p className="traffic-all-empty">{t('traffic.allEmpty')}</p>
      ) : (
        <ul className="traffic-all-list">
          {rows.map((listed) => (
            <li key={listed.key} className="traffic-all-row" data-selected={listed.key === picked}>
              <button
                type="button"
                className="traffic-all-pick"
                aria-pressed={listed.key === picked}
                onClick={() => {
                  setPicked(listed.key === picked ? null : listed.key)
                }}
              >
                <span className="traffic-all-repo">{listed.unit.name}</span>
                <span className="traffic-all-method">{listed.row.m}</span>
                <span className="traffic-all-path">{pathOf(listed.row.u)}</span>
                <span className="traffic-all-status">
                  {listed.row.status === null ? t('traffic.pending') : String(listed.row.status)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected !== null && (
        <TrafficRequestInspector
          key={selected.key}
          projectId={projectId}
          {...placed(selected.unit.repo)}
          subscriptionId={selected.stream.subscriptionId}
          captureId={selected.stream.captureId}
          row={selected.row}
        />
      )}
    </section>
  )
}
