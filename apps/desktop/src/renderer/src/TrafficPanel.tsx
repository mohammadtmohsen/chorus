import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  DEFAULT_LOGCAT_FILTER,
  DEFAULT_TRAFFIC_PORT,
  terminalRefKey,
  type TerminalRefShape,
  type TrafficRowShape,
  type TrafficSourceShape,
} from '../../shared/ipc.js'
import type {
  DetectedScriptsShape,
  DevPortRefusal,
  RunCommandsShape,
  RunState,
} from '../../shared/run-ipc.js'
import {
  TRAFFIC_ENV_NAME,
  isTrafficHost,
  type TrafficFailure,
  type TrafficLegacy,
  type TrafficPush,
  type TrafficState,
} from '../../shared/traffic-ipc.js'
import { canStopRun, ownerText, runBusy, runStatusText } from './run-status.js'
import { RepositorySettingsDialog, type RepositorySettingsTab } from './RepositorySettingsDialog.js'
import { TrafficEndpoint } from './TrafficEndpoint.js'
import { TrafficRequestInspector } from './TrafficRequestInspector.js'
import { filterRows, isPending, pathOf, statusClassOf } from './traffic-filter.js'
import { onHostReconnected } from './host-actions.js'
import {
  applySnapshot,
  EMPTY_TRAFFIC,
  pendingUntilAttached,
  reduceTraffic,
  type TrafficAttachment,
  type TrafficStream,
} from './traffic-stream.js'
import { useTrafficPanel, useWorkspaceActions } from './workspace/hooks.js'

export { RUN_FAILURE_KEYS, runBusy, runStatusText } from './run-status.js'

export interface TrafficTerminalOption {
  readonly ref: TerminalRefShape
  readonly label: string
}

type HttpRow = Extract<TrafficRowShape, { source: 'http' }>

const sourceValue = (source: TrafficSourceShape): string =>
  source.kind === 'off' ? '' : source.kind === 'logcat' ? 'logcat' : terminalRefKey(source.ref)

const hostOf = (state: TrafficState): string => state.host ?? state.address?.split(':')[0] ?? ''

const idle: TrafficState = {
  capturing: false,
  port: null,
  wantedPort: null,
  address: null,
  origin: null,
  access: 'lan',
  envVar: null,
  source: { kind: 'off' },
  failure: null,
  forwardedDevices: 0,
}

export const FAILURE_KEYS: Record<TrafficFailure, string> = {
  'in-use': 'traffic.portInUse',
  failed: 'traffic.startFailed',
  'source-busy': 'traffic.sourceBusy',
  'unknown-project': 'traffic.unknownProject',
  capturing: 'traffic.capturingChange',
  'no-port': 'traffic.noPort',
  'no-origin': 'traffic.noOrigin',
  'ownership-unknown': 'traffic.ownershipUnknown',
  unresolved: 'traffic.unresolved',
  'invalid-host': 'traffic.hostInvalid',
  'owned-elsewhere': 'traffic.ownedElsewhere',
}

const COMMAND_LIMIT = 500
const LABEL_LIMIT = 40
const ID_LIMIT = 64
const VARIABLE_LIMIT = 64

interface RunChoice {
  readonly id: string
  readonly label: string
  readonly command: string
  readonly fits: boolean
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const bounded = base.slice(0, ID_LIMIT)
  if (!taken.has(bounded)) return bounded
  for (let next = 2; ; next += 1) {
    const suffix = `~${String(next)}`
    const candidate = `${base.slice(0, ID_LIMIT - suffix.length)}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

function savedChoices(saved: RunCommandsShape | null): RunChoice[] {
  return (saved?.commands ?? []).map((each) => ({ ...each, fits: true }))
}

function withOffered(
  current: readonly RunChoice[],
  found: DetectedScriptsShape | null
): RunChoice[] {
  const known = new Set(current.map((each) => each.command))
  const taken = new Set(current.map((each) => each.id))
  const offered: RunChoice[] = []
  for (const script of found?.scripts ?? []) {
    if (known.has(script.command)) continue
    known.add(script.command)
    const id = uniqueId(`script:${script.name}`, taken)
    taken.add(id)
    offered.push({
      id,
      label: script.name.slice(0, LABEL_LIMIT),
      command: script.command,
      fits: script.command.length <= COMMAND_LIMIT,
    })
  }
  return [...current, ...offered]
}

function suggestedId(choices: readonly RunChoice[]): string | null {
  const usable = choices.filter((each) => each.fits)
  const preferred = ['dev', 'start']
    .map((name) => usable.find((each) => each.label === name))
    .find((each) => each !== undefined)
  return (preferred ?? usable[0])?.id ?? null
}

export function TrafficPanel(props: {
  readonly projectId: string
  readonly repo?: string | undefined
  readonly terminals: readonly TrafficTerminalOption[]
  readonly run?: RunState | null
  readonly scopeName?: string
  readonly runHost?: HTMLElement | null
  readonly settingsRef?: Ref<(tab: RepositorySettingsTab) => void>
  readonly onCommandSaving?: (saving: boolean) => void
  readonly collapsed?: boolean | undefined
  readonly onLive?: ((live: boolean) => void) | undefined
  readonly onStream?: ((stream: TrafficStream) => void) | undefined
  readonly hidden?: boolean | undefined
}): React.JSX.Element {
  const { t } = useTranslation()
  const { projectId, onLive, onStream } = props
  const repo = props.repo
  const placed = useMemo(() => (repo === undefined ? {} : { repo }), [repo])
  const hiddenPathPrefix = useTrafficPanel(projectId).hiddenPathPrefix ?? ''
  const { setTrafficHiddenPathPrefix } = useWorkspaceActions()
  const collapsed = props.collapsed === true
  /*
   * One base for the setup fields' ids. Two panels can be mounted at once — a
   * pane split puts the traffic tab in each — and `htmlFor` takes a string, so
   * the labels would point at whichever field was rendered last.
   */
  const fields = useId()
  const [stream, setStream] = useState<TrafficStream>(EMPTY_TRAFFIC)
  const [reconnect, setReconnect] = useState(0)
  const [capture, setCapture] = useState<TrafficState>(idle)
  const [legacy, setLegacy] = useState<TrafficLegacy | null>(null)
  const [portDraft, setPortDraft] = useState(String(DEFAULT_TRAFFIC_PORT))
  const [originDraft, setOriginDraft] = useState('')
  const [envVarDraft, setEnvVarDraft] = useState('')
  const touched = useRef({ origin: false, port: false, envVar: false })
  const edits = useRef({ origin: 0, port: 0, envVar: 0 })
  const [hostDraft, setHostDraft] = useState('')
  const [hostSaving, setHostSaving] = useState(false)
  const [addressChanged, setAddressChanged] = useState(false)
  const [filters, setFilters] = useState(DEFAULT_LOGCAT_FILTER)
  const [failure, setFailure] = useState<TrafficFailure | 'action' | 'origin' | null>(null)
  /*
   * Which field the last refusal belongs to.
   *
   * The message is a fact about one control, and it used to render at the foot
   * of the panel — far enough away that a person whose correction had just been
   * refused went on reading their own text in the box as though it had been
   * taken. Naming the field is what lets it appear under the control it is
   * about, in the hint slot that is already there.
   */
  const [refusedAt, setRefusedAt] = useState<'origin' | 'port' | 'envVar' | 'host' | null>(null)
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null)
  const [settingsTab, setSettingsTab] = useState<RepositorySettingsTab | null>(null)
  const setupOpen = settingsTab === 'command'
  const [streamFailed, setStreamFailed] = useState(false)
  const [detected, setDetected] = useState<DetectedScriptsShape | null>(null)
  const [choices, setChoicesState] = useState<readonly RunChoice[]>([])
  const [chosenCommand, setChosenCommand] = useState<string | null>(null)
  const [customDraft, setCustomDraft] = useState<{ label: string; command: string } | null>(null)
  const selectedChoice = choices.find((each) => each.id === chosenCommand)
  const customLabel = customDraft?.label ?? selectedChoice?.label ?? ''
  const customCommand = customDraft?.command ?? selectedChoice?.command ?? ''
  const [setupError, setSetupError] = useState<string | null>(null)
  const [devPortDraft, setDevPortDraft] = useState<string | null>(null)
  const [devPortRefusal, setDevPortRefusal] = useState<string | null>(null)
  const devPortSending = useRef<{ readonly lifetime: object; readonly text: string } | null>(null)
  const [runRefused, setRunRefused] = useState(false)
  const [savingChoice, setSavingChoice] = useState<RunChoice | null>(null)
  const commandSaving = savingChoice !== null
  const reportSaving = props.onCommandSaving
  useLayoutEffect(() => {
    reportSaving?.(commandSaving)
    return () => {
      if (commandSaving) reportSaving?.(false)
    }
  }, [commandSaving, reportSaving])
  const [choiceRefused, setChoiceRefused] = useState(false)
  const [confirmed, setConfirmed] = useState<RunCommandsShape | null>(props.run?.commands ?? null)
  const actingFor = useRef<object | null>(null)
  const setupSession = useRef(0)
  const choicesNow = useRef<readonly RunChoice[]>([])
  const selectedNow = useRef<string | null>(null)
  const hostRequest = useRef<object | null>(null)
  const advertised = useRef<{ projectId: string; address: string | null; token: number | null }>({
    projectId,
    address: null,
    token: null,
  })
  const wantedChoice = useRef<RunChoice | null>(null)
  const sendingFor = useRef<object | null>(null)
  const confirmedNow = useRef<RunCommandsShape | null>(props.run?.commands ?? null)
  const variableEdited = useRef(false)
  const [search, setSearch] = useState('')

  const rowsList = useRef<HTMLUListElement>(null)
  const httpRows = useMemo(
    () => stream.rows.filter((row): row is HttpRow => row.source === 'http'),
    [stream.rows]
  )
  const filtered = filterRows(httpRows, search)
  const newestSeq = filtered.at(-1)?.seq ?? null
  const currentProcess = props.run?.process
  const runToken = currentProcess && 'token' in currentProcess ? currentProcess.token : null
  const runIsBusy = runBusy(props.run ?? null)
  const advertisedHost = hostOf(capture)

  useEffect(() => {
    const previous = advertised.current
    advertised.current = { projectId, address: capture.address, token: runToken }
    if (previous.projectId !== projectId || previous.token !== runToken || !runIsBusy) {
      setAddressChanged(false)
    } else if (
      previous.address !== null &&
      capture.address !== null &&
      previous.address !== capture.address
    ) {
      setAddressChanged(true)
    }
  }, [projectId, capture.address, runToken, runIsBusy])

  useEffect(() => {
    setHostDraft(advertisedHost)
  }, [projectId, advertisedHost])

  useEffect(() => {
    setSelectedSeq(null)
  }, [projectId, stream.projectId, stream.captureId])

  useEffect(() => {
    setupSession.current += 1
    wantedChoice.current = null
    setSettingsTab(null)
    setCustomDraft(null)
    setDetected(null)
    setSetupError(null)
    setDevPortDraft(null)
    setDevPortRefusal(null)
    devPortSending.current = null
    setRunRefused(false)
    setSavingChoice(null)
    setChoiceRefused(false)
    hostRequest.current = null
    setHostSaving(false)
    confirmedNow.current = props.run?.commands ?? null
    setConfirmed(confirmedNow.current)
  }, [projectId])

  useEffect(() => {
    const lifetime = {}
    actingFor.current = lifetime
    return () => {
      actingFor.current = null
      setupSession.current += 1
    }
  }, [projectId])

  useLayoutEffect(() => {
    const list = rowsList.current
    if (list === null || collapsed || stream.projectId !== projectId) return
    list.scrollTop = list.scrollHeight
  }, [newestSeq, search, projectId, stream.projectId, stream.captureId, collapsed])

  useEffect(() => {
    return onHostReconnected(() => {
      setReconnect((current) => current + 1)
    })
  }, [])

  useEffect(() => {
    setStreamFailed(false)
    let attachment: TrafficAttachment | null = null
    let queued: TrafficPush[] = []
    let cancelled = false

    const stopListening = window.chorus.onTraffic((push) => {
      if (push.projectId !== projectId) return
      if (attachment === null) {
        queued.push(push)
        return
      }
      if (push.subscriptionId !== attachment.subscriptionId) return
      setStream((previous) => reduceTraffic(previous, push))
      /*
       * Every kind, and that is the fix rather than a tidy-up.
       *
       * The credit model holds one delivery outstanding until it is
       * acknowledged, so a kind this handler did not name — `resync`, which is
       * sent when a stalled view's queue overflows — left main holding a push
       * forever and every later row queued behind it, with nothing on screen to
       * say so.
       */
      void window.chorus.ackTraffic({
        projectId,
        subscriptionId: attachment.subscriptionId,
        seq: push.kind === 'rows' ? push.seq : attachment.seq,
      })
      if (push.kind === 'state' && push.projectId === projectId) {
        setCapture(push.state)
        if (push.state.failure !== 'capturing') setFailure(push.state.failure)
      }
    })

    void window.chorus
      .attachTraffic({ projectId, ...placed })
      .then((opened) => {
        if (cancelled) {
          void window.chorus
            .detachTraffic({
              projectId,
              subscriptionId: opened.subscriptionId,
            })
            .catch(() => undefined)
          return
        }
        attachment = {
          projectId,
          subscriptionId: opened.subscriptionId,
          captureId: opened.captureId,
          seq: opened.seq,
          rows: opened.rows,
        }
        setStream(pendingUntilAttached(queued, attachment))
        queued = []
        /*
         * Anything main sent between this listener being registered and the
         * attachment arriving was queued above and could not be acknowledged —
         * there was no subscription id to name yet. Main is holding its one
         * outstanding delivery on it, so the credit is released here or the
         * stream never starts.
         */
        void window.chorus.ackTraffic({
          projectId,
          subscriptionId: opened.subscriptionId,
          seq: opened.seq,
        })
        setCapture(opened.state)
        setStreamFailed(false)
        setFailure(opened.state.failure === 'capturing' ? null : opened.state.failure)
        touched.current = { origin: false, port: false, envVar: false }
        setPortDraft(String(opened.state.wantedPort ?? DEFAULT_TRAFFIC_PORT))
        setOriginDraft(opened.state.origin ?? '')
        setEnvVarDraft(opened.state.envVar ?? '')
        setHostDraft(hostOf(opened.state))
        if (opened.state.source.kind === 'logcat') setFilters(opened.state.source.filters)
      })
      .catch(() => {
        if (!cancelled) setStreamFailed(true)
      })

    return () => {
      cancelled = true
      stopListening()
      if (attachment !== null) {
        void window.chorus
          .detachTraffic({ projectId, subscriptionId: attachment.subscriptionId })
          .catch(() => undefined)
      }
    }
  }, [projectId, reconnect])

  useEffect(() => {
    if (!touched.current.port) setPortDraft(String(capture.wantedPort ?? DEFAULT_TRAFFIC_PORT))
  }, [capture.wantedPort])

  useEffect(() => {
    if (!touched.current.origin) setOriginDraft(capture.origin ?? '')
  }, [capture.origin])

  useEffect(() => {
    if (!touched.current.envVar) setEnvVarDraft(capture.envVar ?? '')
  }, [capture.envVar])

  useEffect(() => {
    onLive?.(capture.capturing)
  }, [onLive, capture.capturing])

  useEffect(() => {
    onStream?.(stream)
  }, [onStream, stream])

  useEffect(() => {
    void window.chorus
      .readTrafficLegacy({})
      .then(setLegacy)
      .catch(() => {
        setLegacy(null)
      })
  }, [])

  /** A paused view asks for one snapshot rather than retrying by itself. */
  const resume = useCallback((): void => {
    if (stream.subscriptionId === '') return
    setStreamFailed(false)
    void window.chorus
      .snapshotTraffic({ projectId, subscriptionId: stream.subscriptionId, seq: stream.seq })
      .then((page) => {
        setStream((previous) => applySnapshot(previous, page))
      })
      .catch(() => {
        setStreamFailed(true)
      })
  }, [projectId, stream.subscriptionId, stream.seq])

  const select = useCallback(
    (next: TrafficSourceShape): void => {
      void window.chorus
        .selectTrafficSource({ projectId, ...placed, source: next })
        .then(({ state }) => {
          setCapture(state)
          setFailure(state.failure)
        })
        .catch(() => {
          setFailure('action')
        })
    },
    [projectId]
  )

  const choose = useCallback(
    (value: string): void => {
      if (value === '') {
        select({ kind: 'off' })
        return
      }
      if (value === 'logcat') {
        select({ kind: 'logcat', filters })
        return
      }
      const ref = props.terminals.find((option) => terminalRefKey(option.ref) === value)?.ref
      select(ref === undefined ? { kind: 'off' } : { kind: 'terminal', ref })
    },
    [props.terminals, filters, select]
  )

  const commitFilters = useCallback((): void => {
    const next = filters.trim() === '' ? DEFAULT_LOGCAT_FILTER : filters.trim()
    setFilters(next)
    if (capture.source.kind === 'logcat') select({ kind: 'logcat', filters: next })
  }, [filters, capture.source, select])

  /*
   * **All three of these put the field back from `state`, taken or refused.**
   *
   * The two used to disagree, and the disagreement was the defect: `commitPort`
   * restored the field only when the change was *refused*, `commitOrigin` only
   * when it *succeeded*. So refusing an origin change — which `configure` does
   * on purpose while a capture is running, because the socket is already bound
   * and the forward target is read once at `Start` — left the rejected text
   * sitting in the box. The panel showed `:30081` and the listener went on
   * forwarding to `:3008`, and every row was a 502 against a port with nothing
   * on it. `commitEnvVar` already had the honest form.
   *
   * `state` is authoritative either way: `configure` returns before it stores
   * anything when it refuses, so the value it hands back is the stored one. One
   * rule for the three, and no branch to get wrong.
   */
  const commitOrigin = useCallback((): void => {
    if (!touched.current.origin) return
    touched.current.origin = false
    const sent = edits.current.origin
    void window.chorus
      .configureTraffic({ projectId, ...placed, config: { origin: originDraft.trim() } })
      .then(({ state, failure: refused }) => {
        setCapture(state)
        setFailure(refused)
        setRefusedAt(refused === null ? null : 'origin')
        if (edits.current.origin === sent) setOriginDraft(state.origin ?? '')
      })
      .catch(() => {
        if (edits.current.origin === sent) touched.current.origin = true
        setFailure('origin')
      })
  }, [projectId, originDraft])

  const commitPort = useCallback((): void => {
    if (!touched.current.port) return
    touched.current.port = false
    const sent = edits.current.port
    const parsed = Number(portDraft.trim())
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
      setPortDraft(String(capture.wantedPort ?? DEFAULT_TRAFFIC_PORT))
      setFailure('action')
      return
    }
    void window.chorus
      .configureTraffic({ projectId, ...placed, config: { port: parsed } })
      .then(({ state, failure: refused }) => {
        setCapture(state)
        setFailure(refused)
        setRefusedAt(refused === null ? null : 'port')
        if (edits.current.port === sent) {
          setPortDraft(String(state.wantedPort ?? DEFAULT_TRAFFIC_PORT))
        }
      })
      .catch(() => {
        if (edits.current.port === sent) touched.current.port = true
        setFailure('action')
      })
  }, [projectId, portDraft, capture.wantedPort])

  const commitEnvVar = useCallback((): void => {
    if (!touched.current.envVar) return
    touched.current.envVar = false
    const sent = edits.current.envVar
    const name = envVarDraft.trim()
    void window.chorus
      .configureTraffic({ projectId, ...placed, config: { envVar: name === '' ? null : name } })
      .then(({ state, failure: refused }) => {
        setCapture(state)
        setFailure(refused)
        /*
         * Nothing refuses an env-var change today — it is not one of the moves
         * `configure` guards — so this branch cannot fire yet. It is here so the
         * three handlers read the same, and so a guard added to that field
         * later reports at the field rather than at the foot of the panel.
         */
        setRefusedAt(refused === null ? null : 'envVar')
        if (edits.current.envVar === sent) setEnvVarDraft(state.envVar ?? '')
      })
      .catch(() => {
        if (edits.current.envVar === sent) touched.current.envVar = true
        setFailure('action')
      })
  }, [projectId, envVarDraft])

  const chooseAccess = useCallback(
    (value: string): void => {
      void window.chorus
        .configureTraffic({
          projectId,
          ...placed,
          config: { access: value === 'lan' ? 'lan' : 'loopback' },
        })
        .then(({ state, failure: refused }) => {
          setCapture(state)
          setFailure(refused)
        })
        .catch(() => {
          setFailure('action')
        })
    },
    [projectId]
  )

  const commitHost = useCallback(
    (host: string | null): void => {
      const lifetime = actingFor.current
      if (lifetime === null || hostRequest.current !== null) return
      if (host !== null && !isTrafficHost(host)) {
        setFailure('invalid-host')
        setRefusedAt('host')
        return
      }
      const request = {}
      hostRequest.current = request
      setHostSaving(true)
      void window.chorus
        .configureTraffic({ projectId, ...placed, config: { host } })
        .then(({ state, failure: refused }) => {
          if (actingFor.current !== lifetime) return
          setCapture(state)
          setFailure(refused)
          setRefusedAt(refused === null ? null : 'host')
          setHostDraft(hostOf(state))
        })
        .catch(() => {
          if (actingFor.current === lifetime) setFailure('action')
        })
        .finally(() => {
          if (actingFor.current !== lifetime || hostRequest.current !== request) return
          hostRequest.current = null
          setHostSaving(false)
        })
    },
    [projectId]
  )

  const copy = useCallback((text: string): void => {
    void window.chorus.copyText({ text })
  }, [])

  const envLine =
    capture.address === null
      ? null
      : capture.envVar === null
        ? `http://${capture.address}`
        : `${capture.envVar}=http://${capture.address}`

  const toggle = useCallback((): void => {
    const lifetime = actingFor.current
    const call = capture.capturing
      ? window.chorus.stopTraffic({ projectId, ...placed })
      : window.chorus.startTraffic({ projectId, ...placed })
    void call
      .then(({ state }) => {
        if (lifetime === null || actingFor.current !== lifetime) return
        setCapture(state)
        setFailure(state.failure)
        setPortDraft(String(state.wantedPort ?? DEFAULT_TRAFFIC_PORT))
      })
      .catch(() => {
        if (lifetime === null || actingFor.current !== lifetime) return
        setFailure('action')
      })
  }, [projectId, capture.capturing])

  const run = props.run ?? null
  const managedRun = run?.available ? run : null
  const busy = runBusy(run)
  const commands = run?.commands ?? null
  const defaultCommand =
    confirmed === null
      ? null
      : (confirmed.commands.find((each) => each.id === confirmed.defaultId) ?? null)
  const commandsKey = commands === null ? '' : JSON.stringify(commands)
  const needsSetup = confirmed === null

  const setChoices = (next: readonly RunChoice[]): void => {
    choicesNow.current = next
    setChoicesState(next)
  }

  const selectCommand = (id: string | null): void => {
    selectedNow.current = id
    setChosenCommand(id)
  }

  const closeSetup = (): void => {
    setupSession.current += 1
    setSettingsTab(null)
    setCustomDraft(null)
    setSetupError(null)
  }

  const seedChoices = (
    saved: RunCommandsShape | null,
    found: DetectedScriptsShape | null
  ): void => {
    const pending = wantedChoice.current
    const base = withOffered(savedChoices(saved), found)
    setChoices(
      pending === null
        ? base
        : base.some((each) => each.id === pending.id)
          ? base.map((each) => (each.id === pending.id ? pending : each))
          : [...base, pending]
    )
    selectCommand(pending?.id ?? saved?.defaultId ?? null)
  }

  const sendChoice = async (): Promise<void> => {
    const lifetime = actingFor.current
    if (lifetime === null) return
    sendingFor.current = lifetime
    try {
      for (;;) {
        const choice = wantedChoice.current
        if (choice === null || actingFor.current !== lifetime) return
        let answered: RunCommandsShape | null
        try {
          const reply = await window.chorus.configureRun({
            projectId,
            ...placed,
            commands: {
              version: 1,
              defaultId: choice.id,
              commands: [{ id: choice.id, label: choice.label, command: choice.command }],
            },
          })
          answered = reply.commands
        } catch {
          if (actingFor.current !== lifetime) return
          if (wantedChoice.current !== choice) continue
          wantedChoice.current = null
          setSavingChoice(null)
          setChoiceRefused(true)
          const fallback = confirmedNow.current
          const entry =
            fallback === null
              ? undefined
              : fallback.commands.find((each) => each.id === fallback.defaultId)
          if (entry !== undefined) {
            const restored: RunChoice = { ...entry, fits: true }
            setChoices(
              choicesNow.current.some((each) => each.id === entry.id)
                ? choicesNow.current.map((each) => (each.id === entry.id ? restored : each))
                : [...choicesNow.current, restored]
            )
          }
          selectCommand(fallback?.defaultId ?? null)
          return
        }
        if (actingFor.current !== lifetime) return
        confirmedNow.current = answered
        setConfirmed(answered)
        if (wantedChoice.current === choice) {
          wantedChoice.current = null
          setSavingChoice(null)
          return
        }
      }
    } finally {
      if (sendingFor.current === lifetime) sendingFor.current = null
    }
  }

  const applyChoice = (choice: RunChoice): void => {
    selectCommand(choice.id)
    setChoiceRefused(false)
    wantedChoice.current = choice
    setSavingChoice(choice)
    if (sendingFor.current === null || sendingFor.current !== actingFor.current) void sendChoice()
  }

  const commitSetup = (config: { readonly origin: string } | { readonly envVar: string }): void => {
    const lifetime = actingFor.current
    const field = 'origin' in config ? 'origin' : 'envVar'
    const sent = edits.current[field]
    void window.chorus
      .configureTraffic({ projectId, ...placed, config })
      .then(({ state, failure: refused }) => {
        if (lifetime === null || actingFor.current !== lifetime) return
        setCapture(state)
        const kept = 'origin' in config ? state.origin : state.envVar
        if (refused !== null || kept === null) {
          setSetupError(refused === 'capturing' ? 'run.whileRecording' : 'run.configFailed')
          return
        }
        setSetupError(null)
        if (edits.current[field] !== sent) return
        touched.current[field] = false
        if (field === 'origin') setOriginDraft(kept)
        else setEnvVarDraft(kept)
      })
      .catch(() => {
        if (lifetime === null || actingFor.current !== lifetime) return
        setSetupError('run.configFailed')
      })
  }

  const commitSetupOrigin = (): void => {
    const origin = originDraft.trim()
    if (origin === '') {
      setSetupError(null)
      return
    }
    commitSetup({ origin })
  }

  const devPortRefusalText = (refused: DevPortRefusal): string => {
    switch (refused.reason) {
      case 'taken':
        return refused.project === null
          ? t('run.devPortReserved', { port: refused.port })
          : t('run.devPortTaken', { port: refused.port, project: refused.project })
      case 'reserved':
        return t('run.devPortReserved', { port: refused.port })
      case 'ownership-unknown':
        return t('traffic.ownershipUnknown')
      case 'running':
        return t('run.devPortRunning')
    }
  }

  const commitDevPort = (): void => {
    const lifetime = actingFor.current
    const draft = devPortDraft
    if (lifetime === null || draft === null) return
    const pending = devPortSending.current
    if (pending?.lifetime === lifetime && pending.text === draft) return
    const text = draft.trim()
    const port = text === '' ? null : Number(text)
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65_535)) {
      setDevPortRefusal(t('run.devPortInvalid'))
      return
    }
    if (port === (run?.devPort ?? null)) {
      setDevPortDraft(null)
      setDevPortRefusal(null)
      return
    }
    const sending = { lifetime, text: draft }
    devPortSending.current = sending
    void window.chorus
      .configureRun({ projectId, ...placed, devPort: port })
      .then((reply) => {
        if (actingFor.current !== lifetime) return
        if (devPortSending.current === sending) devPortSending.current = null
        const refused = reply.devPortRefused
        if (refused === undefined) {
          setDevPortDraft((current) => (current === draft ? null : current))
          setDevPortRefusal(null)
          return
        }
        setDevPortRefusal(devPortRefusalText(refused))
      })
      .catch(() => {
        if (actingFor.current !== lifetime) return
        if (devPortSending.current === sending) devPortSending.current = null
        setDevPortRefusal(t('run.actionFailed'))
      })
  }

  const commitSetupVariable = (name: string): void => {
    const variable = name.trim()
    if (variable === '') {
      setSetupError(null)
      return
    }
    if (variable.length > VARIABLE_LIMIT || !TRAFFIC_ENV_NAME.test(variable)) {
      setSetupError('run.badVariable')
      return
    }
    commitSetup({ envVar: variable })
  }

  const openSetup = (): void => {
    setupSession.current += 1
    const session = setupSession.current
    variableEdited.current = false
    seedChoices(confirmedNow.current, null)
    setSettingsTab('command')
    setSetupError(null)
    setDetected(null)
    void window.chorus
      .detectRunScripts({ projectId, ...placed })
      .then((found) => {
        if (session !== setupSession.current) return
        setDetected(found)
        const merged = withOffered(choicesNow.current, found)
        setChoices(merged)
        if (selectedNow.current === null) {
          const suggestion = suggestedId(merged)
          const suggested = merged.find((each) => each.id === suggestion)
          if (suggested !== undefined) applyChoice(suggested)
        }
      })
      .catch(() => undefined)
  }

  const showSettings = (tab: RepositorySettingsTab): void => {
    if (tab === 'command' && managedRun !== null) {
      if (!setupOpen) openSetup()
    } else {
      setupSession.current += 1
      setSettingsTab('capture')
    }
  }
  useImperativeHandle(props.settingsRef, () => showSettings)

  useEffect(() => {
    const only = detected?.variables.length === 1 ? detected.variables[0] : undefined
    if (!setupOpen || only === undefined || variableEdited.current) return
    if (stream.projectId !== projectId || capture.envVar !== null) return
    variableEdited.current = true
    setEnvVarDraft(only)
    commitSetupVariable(only)
  }, [setupOpen, detected, stream.projectId, projectId, capture.envVar])

  useEffect(() => {
    confirmedNow.current = commands
    setConfirmed(commands)
    if (!setupOpen || wantedChoice.current !== null) return
    const incoming =
      commands === null
        ? undefined
        : commands.commands.find((each) => each.id === commands.defaultId)
    const shown = choicesNow.current.find((each) => each.id === selectedNow.current)
    if (
      incoming !== undefined &&
      incoming.id === shown?.id &&
      incoming.label === shown.label &&
      incoming.command === shown.command
    ) {
      return
    }
    seedChoices(commands, detected)
  }, [commandsKey])

  const addCustom = (): void => {
    const command = customCommand
    if (command.trim() === '') return
    if (command.length > COMMAND_LIMIT) {
      setSetupError('run.commandTooLong')
      return
    }
    const named = customLabel.trim()
    if (named.length > LABEL_LIMIT) {
      setSetupError('run.labelTooLong')
      return
    }
    const editing = selectedChoice?.id.startsWith('custom:') === true ? selectedChoice : undefined
    const taken = new Set(choicesNow.current.map((each) => each.id))
    let next = 1
    while (taken.has(`custom:${String(next)}`)) next += 1
    const added: RunChoice = {
      id: editing?.id ?? `custom:${String(next)}`,
      label: named === '' ? command.trim().slice(0, LABEL_LIMIT) : named,
      command,
      fits: true,
    }
    setChoices(
      editing === undefined
        ? [...choicesNow.current, added]
        : choicesNow.current.map((choice) => (choice.id === editing.id ? added : choice))
    )
    applyChoice(added)
    setSetupError(null)
    setCustomDraft(null)
  }

  const act = (call: Promise<unknown>): void => {
    const lifetime = actingFor.current
    void call
      .then(() => {
        if (lifetime !== null && actingFor.current === lifetime) setRunRefused(false)
      })
      .catch(() => {
        if (lifetime === null || actingFor.current !== lifetime) return
        setRunRefused(true)
      })
  }

  const runCommand = (): void => {
    if (wantedChoice.current !== null) return
    if (needsSetup) {
      showSettings('command')
      return
    }
    act(window.chorus.startRun({ projectId, ...placed }))
  }

  /*
   * Emptying the history, which is a different question from forwarding.
   *
   * **The response's `{captureId, seq}` is deliberately dropped.** `registry.clear()`
   * mints a new capture generation and pushes a `reset`, and `reduceTraffic` is
   * the one place that applies it — through `belongs()`, which checks the project
   * and the subscription as well as the generation. Writing those two fields from
   * this response as well would be a second source of truth for state the push
   * already owns, with the faster of the two winning. So the list is not touched
   * here at all.
   *
   * Available whether capture is running or not: clearing what was captured and
   * forwarding what comes next are separate, and `clear()` leaves the socket up.
   */
  const clearCaptured = useCallback((): void => {
    setStreamFailed(false)
    void window.chorus.clearTraffic({ projectId, ...placed }).catch(() => {
      setStreamFailed(true)
    })
  }, [projectId])

  const decide = useCallback((keep: boolean): void => {
    void window.chorus
      .decideTrafficLegacy({ keep })
      .then(({ legacy: next }) => {
        setLegacy(next)
      })
      .catch(() => {
        setFailure('action')
      })
  }, [])

  /*
   * **The arrows move the selection as well as the focus.**
   *
   * They used to move focus alone, and selection was written only by `onClick`,
   * so walking the list left the inspector describing whatever had last been
   * clicked — the highlight moved past it and the panes did not.
   *
   * This is the same `setSelectedSeq` the click calls.
   *
   * Nothing here waits. The selection lands on the keystroke, so the highlight
   * and the inspector's header — both drawn from the row — change with it, and
   * only the detail read settles. That is what keeps a held arrow key from
   * putting a `readTrafficDetail` through a synchronous main thread per row
   * passed over: the reads still happen, but the panes never wait for the ones
   * you have already left.
   */
  const onRowKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('.traffic-row-button')]
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    const next = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)]
    if (at === -1 || next === undefined) return
    event.preventDefault()
    next.focus()
    const seq = Number(next.dataset['seq'])
    if (Number.isInteger(seq)) setSelectedSeq(seq)
  }

  /*
   * One place that turns a failure into words, because it is now drawn in two —
   * under the field that was refused, and at the foot of the panel for the ones
   * that belong to no field. Two copies would agree until one was edited.
   */
  const failureText = (which: TrafficFailure | 'action' | 'origin'): string =>
    which === 'origin'
      ? t('traffic.originFailed')
      : which === 'action'
        ? t('traffic.actionFailed')
        : which === 'owned-elsewhere' && capture.owner !== undefined
          ? ownerText(capture.owner, t)
          : t(FAILURE_KEYS[which], { port: capture.wantedPort ?? DEFAULT_TRAFFIC_PORT })

  /*
   * `capturing` is the only failure `configure` can return — its guard refusing
   * an origin, port or reach change while a socket is bound. Testing the failure
   * rather than trusting `refusedAt` alone is what stops a later Start failure —
   * "set an address first" — from rendering under a setup field it has nothing
   * to do with, without having to clear `refusedAt` at every other call site.
   */
  const refusedField =
    failure === 'invalid-host' ? 'host' : failure === 'capturing' ? refusedAt : null

  const bodyOf = (row: HttpRow): React.JSX.Element => {
    return (
      <>
        <span className="traffic-method" data-method={row.m.toUpperCase()}>
          {row.m}
        </span>
        <span className="traffic-status">
          {isPending(row) ? (
            <span className="traffic-pending" role="img" aria-label={t('traffic.pending')} />
          ) : (
            (row.status ?? '—')
          )}
        </span>
        <TrafficEndpoint label={pathOf(row.u, hiddenPathPrefix)} />
      </>
    )
  }

  /*
   * Selection is held by sequence, not by row object.
   *
   * A request writes its row twice, so holding the object would leave the
   * inspector showing the pending copy after the answer arrived — the row is
   * looked up again each render and the open detail follows it. A row that has
   * left the stream, because history was cleared or the window moved past it,
   * takes the selection with it rather than leaving a panel describing
   * something that is no longer listed.
   */
  const selected =
    stream.projectId !== projectId || selectedSeq === null
      ? null
      : (httpRows.find((row) => row.seq === selectedSeq) ?? null)

  const indicator = (
    <>
      <span className="run-capture-icon" aria-hidden="true">
        ⇄
      </span>
      {capture.capturing && <span className="traffic-live-dot" aria-hidden="true" />}
    </>
  )

  const runLabel = needsSetup
    ? t('run.setUp')
    : t('run.run', { label: defaultCommand?.label ?? '' })

  const runKind = managedRun?.process.kind ?? 'idle'
  const cleanupShown =
    managedRun?.cleanupPending === true &&
    (runKind === 'idle' || runKind === 'exited' || runKind === 'failed')
  const stopShown = canStopRun(managedRun)
  const stopTitle =
    runKind === 'stopping'
      ? t('run.stopping')
      : cleanupShown
        ? t('run.cleanupPending')
        : t('run.stop')
  const settingsId = `${fields}-settings`
  const name = props.scopeName ?? repo ?? projectId
  const captureReady = stream.projectId === projectId && stream.subscriptionId !== ''

  const runToggle =
    managedRun === null ? null : stopShown ? (
      <button
        type="button"
        className="traffic-action run-primary"
        data-run-action="stop"
        data-live={capture.capturing}
        disabled={managedRun.process.kind === 'stopping'}
        title={stopTitle}
        onClick={() => {
          act(window.chorus.stopRun({ projectId, ...placed }))
        }}
      >
        {indicator}
        <span className="run-primary-label">
          {managedRun.process.kind === 'failed' ? t('run.retryStop') : t('run.stop')}
        </span>
      </button>
    ) : (
      <button
        type="button"
        className="traffic-action run-primary"
        data-run-action="run"
        data-live={capture.capturing}
        disabled={savingChoice !== null}
        title={savingChoice === null ? runLabel : t('run.saving')}
        onClick={runCommand}
      >
        {indicator}
        <span className="run-primary-label">
          {savingChoice === null ? runLabel : t('run.run', { label: savingChoice.label })}
        </span>
      </button>
    )

  const captureToggle = (
    <button
      type="button"
      className="traffic-action run-primary"
      data-live={capture.capturing}
      aria-pressed={capture.capturing}
      aria-label={capture.capturing ? t('traffic.stop') : t('traffic.start')}
      /*
       * Off, not silently refused. With no address committed, `start()`
       * returns before it binds and the panel's only answer was one line of
       * text under the fold — so the button read as dead when it had in fact
       * answered every time it was pressed.
       */
      disabled={!captureReady || (!capture.capturing && capture.origin === null)}
      title={!capture.capturing && capture.origin === null ? t('traffic.noOrigin') : undefined}
      onClick={toggle}
    >
      {indicator}
      <span className="run-primary-label">
        {capture.capturing ? t('traffic.stop') : t('traffic.start')}
      </span>
    </button>
  )
  const headerControls = (
    <>
      {run !== null && !run.available && canStopRun(run) ? (
        <button
          type="button"
          className="traffic-action run-primary"
          data-run-action="stop"
          disabled={run.process.kind === 'stopping'}
          onClick={() => {
            act(window.chorus.stopRun({ projectId, ...placed }))
          }}
        >
          <span className="run-primary-label">
            {run.cleanupPending ? t('run.retryStop') : t('run.stop')}
          </span>
        </button>
      ) : (
        runToggle
      )}
      <button
        type="button"
        className="traffic-action repository-edit"
        data-run-action="edit"
        aria-haspopup="dialog"
        aria-expanded={settingsTab !== null}
        aria-controls={settingsTab === null ? undefined : settingsId}
        aria-label={t('project.repos.editSettingsFor', { repo: name })}
        onClick={() => {
          showSettings('capture')
        }}
      >
        {t('project.repos.edit')}
      </button>
      {runRefused && settingsTab === null && (
        <span className="traffic-stopped" role="alert">
          {t('run.actionFailed')}
        </span>
      )}
    </>
  )

  const guidance = (
    <p className="traffic-empty">
      {t(capture.capturing ? 'traffic.waitingForCalls' : 'traffic.empty')}
    </p>
  )

  return (
    <>
      {props.runHost === undefined ? (
        <div className="project-run">{headerControls}</div>
      ) : props.runHost !== null ? (
        createPortal(headerControls, props.runHost)
      ) : null}
      {settingsTab !== null && (
        <RepositorySettingsDialog
          id={settingsId}
          name={name}
          tab={managedRun === null ? 'capture' : settingsTab}
          commandAvailable={managedRun !== null}
          onTab={showSettings}
          onClose={closeSetup}
        >
          {runRefused && (
            <p className="traffic-stopped" role="alert">
              {t('run.actionFailed')}
            </p>
          )}
          {choiceRefused && (
            <p className="traffic-stopped" role="alert">
              {t('run.saveFailed')}
            </p>
          )}
          {managedRun !== null && setupOpen ? (
            <section className="run-setup" aria-label={t('run.setupTitle')}>
              <p className="traffic-field-name">{t('run.scripts')}</p>
              {detected !== null && detected.scripts.length === 0 && (
                <p className="traffic-field-hint">{t('run.noScripts')}</p>
              )}
              <ul className="run-choices">
                {choices.map((choice) => (
                  <li key={choice.id} className="run-choice" data-run-choice={choice.id}>
                    <label className="run-choice-pick">
                      <input
                        type="radio"
                        name={`${fields}-run-choice`}
                        checked={chosenCommand === choice.id}
                        disabled={!choice.fits}
                        onChange={() => {
                          setCustomDraft(null)
                          applyChoice(choice)
                        }}
                      />
                      {choice.label}
                    </label>
                    <code className="run-command">{choice.command}</code>
                    {!choice.fits && (
                      <span className="traffic-field-hint">{t('run.scriptTooLong')}</span>
                    )}
                  </li>
                ))}
              </ul>
              <div className="traffic-source-row">
                <div className="traffic-field" data-run-field="custom-label">
                  <label className="traffic-field-name" htmlFor={`${fields}-run-label`}>
                    {t('run.customLabel')}
                  </label>
                  <input
                    id={`${fields}-run-label`}
                    className="traffic-origin"
                    type="text"
                    spellCheck={false}
                    value={customLabel}
                    onChange={(event) => {
                      setCustomDraft({ label: event.target.value, command: customCommand })
                    }}
                  />
                </div>
                <div className="traffic-field" data-run-field="custom-command">
                  <label className="traffic-field-name" htmlFor={`${fields}-run-command`}>
                    {t('run.customCommand')}
                  </label>
                  <input
                    id={`${fields}-run-command`}
                    className="traffic-origin"
                    type="text"
                    spellCheck={false}
                    value={customCommand}
                    onChange={(event) => {
                      setCustomDraft({ label: customLabel, command: event.target.value })
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && customDraft !== null) addCustom()
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="traffic-action"
                  data-run-action="add"
                  disabled={customDraft === null || customCommand.trim() === ''}
                  onClick={addCustom}
                >
                  {t('run.applyCommand')}
                </button>
              </div>
              <p className="traffic-field-hint">{t('run.captureHint')}</p>
              {captureReady && capture.origin === null && (
                <div className="traffic-field" data-run-field="origin">
                  <label className="traffic-field-name" htmlFor={`${fields}-run-origin`}>
                    {t('run.origin')}
                  </label>
                  <input
                    id={`${fields}-run-origin`}
                    className="traffic-origin"
                    type="text"
                    spellCheck={false}
                    placeholder={t('traffic.originPlaceholder')}
                    value={originDraft}
                    onChange={(event) => {
                      touched.current.origin = true
                      edits.current.origin += 1
                      setOriginDraft(event.target.value)
                    }}
                    onBlur={commitSetupOrigin}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitSetupOrigin()
                    }}
                  />
                </div>
              )}
              {captureReady && capture.envVar === null && (
                <div className="traffic-field" data-run-field="variable">
                  <label className="traffic-field-name" htmlFor={`${fields}-run-variable`}>
                    {t('run.variable')}
                  </label>
                  <input
                    id={`${fields}-run-variable`}
                    className="traffic-origin"
                    type="text"
                    spellCheck={false}
                    placeholder={t('traffic.envVarPlaceholder')}
                    value={envVarDraft}
                    onChange={(event) => {
                      variableEdited.current = true
                      touched.current.envVar = true
                      edits.current.envVar += 1
                      setEnvVarDraft(event.target.value)
                    }}
                    onBlur={() => {
                      commitSetupVariable(envVarDraft)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitSetupVariable(envVarDraft)
                    }}
                  />
                  {detected !== null && detected.variables.length > 1 && (
                    <span className="run-variables">
                      <span className="traffic-field-hint">{t('run.variableChoices')}</span>
                      {detected.variables.map((name) => (
                        <button
                          key={name}
                          type="button"
                          className="traffic-tab"
                          data-run-variable={name}
                          onClick={() => {
                            variableEdited.current = true
                            touched.current.envVar = true
                            edits.current.envVar += 1
                            setEnvVarDraft(name)
                            commitSetupVariable(name)
                          }}
                        >
                          {name}
                        </button>
                      ))}
                    </span>
                  )}
                </div>
              )}
              {run?.devPort !== undefined && (
                <div className="traffic-field" data-run-field="dev-port">
                  <label className="traffic-field-name" htmlFor={`${fields}-run-dev-port`}>
                    {t('run.devPort')}
                  </label>
                  <input
                    id={`${fields}-run-dev-port`}
                    className="traffic-origin"
                    type="text"
                    inputMode="numeric"
                    spellCheck={false}
                    placeholder={
                      run.devPortSuggestion === null || run.devPortSuggestion === undefined
                        ? undefined
                        : String(run.devPortSuggestion)
                    }
                    value={devPortDraft ?? (run.devPort === null ? '' : String(run.devPort))}
                    onChange={(event) => {
                      setDevPortDraft(event.target.value)
                    }}
                    onBlur={commitDevPort}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitDevPort()
                    }}
                  />
                  <span
                    className="traffic-field-hint"
                    data-refused={devPortRefusal === null ? 'false' : 'true'}
                  >
                    {devPortRefusal ?? t('run.devPortHint')}
                  </span>
                </div>
              )}
              {capture.capturing && <p className="traffic-field-hint">{t('run.whileRecording')}</p>}
              {setupError !== null && <p className="traffic-stopped">{t(setupError)}</p>}
            </section>
          ) : (
            <>
              {managedRun === null && run !== null && (
                <p className="run-unavailable">{t('run.unavailable')}</p>
              )}
              {managedRun === null ? (
                <div className="traffic-source-row">{captureToggle}</div>
              ) : (
                <div
                  className="traffic-source-row run-controls"
                  data-run-state={managedRun.process.kind}
                >
                  <span className="run-status" role="status">
                    {runStatusText(managedRun, t)}
                  </span>
                  {capture.capturing && !busy && (
                    <button
                      type="button"
                      className="traffic-action"
                      data-run-action="stop-recording"
                      onClick={() => {
                        act(window.chorus.stopRunRecording({ projectId, ...placed }))
                      }}
                    >
                      {t('run.stopRecording')}
                    </button>
                  )}
                </div>
              )}
              {cleanupShown && <p className="traffic-stopped">{t('run.cleanupPending')}</p>}
              {legacy !== null && !legacy.completed && (
                <div className="traffic-legacy">
                  <p className="traffic-legacy-text">{t('traffic.legacyQuestion')}</p>
                  <button
                    type="button"
                    className="traffic-action"
                    onClick={() => {
                      decide(true)
                    }}
                  >
                    {t('traffic.legacyKeep')}
                  </button>
                  <button
                    type="button"
                    className="traffic-action"
                    onClick={() => {
                      decide(false)
                    }}
                  >
                    {t('traffic.legacyFresh')}
                  </button>
                </div>
              )}
              {captureReady ? (
                <>
                  <div className="traffic-source-row">
                    <span className="traffic-port">
                      {capture.address === null
                        ? t('traffic.notListening')
                        : t('traffic.listeningOn', { host: capture.address })}
                    </span>
                  </div>
                  {capture.address !== null && capture.forwardedDevices > 0 && (
                    <div className="traffic-source-row">
                      <span className="traffic-forwarded">
                        {t('traffic.androidForwarded', { count: capture.forwardedDevices })}
                      </span>
                    </div>
                  )}
                  <div className="traffic-source-row">
                    <div className="traffic-field" data-traffic-field="host">
                      <label className="traffic-field-name" htmlFor={`${fields}-host`}>
                        {t('traffic.hostField')}
                      </label>
                      <div className="traffic-env-row traffic-host-controls">
                        <input
                          id={`${fields}-host`}
                          className="traffic-origin"
                          type="text"
                          spellCheck={false}
                          maxLength={15}
                          aria-describedby={`${fields}-host-hint`}
                          aria-invalid={refusedField === 'host'}
                          value={hostDraft}
                          disabled={
                            capture.access !== 'lan' || hostSaving || stream.projectId !== projectId
                          }
                          onChange={(event) => {
                            setHostDraft(event.target.value)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') commitHost(hostDraft.trim() || null)
                          }}
                        />
                        <button
                          type="button"
                          className="traffic-action"
                          disabled={
                            capture.access !== 'lan' || hostSaving || stream.projectId !== projectId
                          }
                          onClick={() => {
                            commitHost(hostDraft.trim() || null)
                          }}
                        >
                          {t('traffic.applyHost')}
                        </button>
                        <button
                          type="button"
                          className="traffic-action"
                          disabled={
                            capture.access !== 'lan' || hostSaving || stream.projectId !== projectId
                          }
                          onClick={() => {
                            commitHost(null)
                          }}
                        >
                          {t('traffic.detectHost')}
                        </button>
                      </div>
                      <span
                        className="traffic-field-hint"
                        id={`${fields}-host-hint`}
                        data-refused={refusedField === 'host' ? 'true' : 'false'}
                      >
                        {refusedField === 'host'
                          ? t('traffic.hostInvalid')
                          : capture.access === 'loopback'
                            ? t('traffic.accessLoopbackHint')
                            : t(
                                capture.hostOverridden
                                  ? 'traffic.hostManualHint'
                                  : 'traffic.hostAutoHint'
                              )}
                      </span>
                      {addressChanged && (
                        <div className="traffic-env-row traffic-host-controls" role="status">
                          <span className="traffic-field-hint">{t('traffic.hostRestartHint')}</span>
                          {managedRun?.process.kind === 'running' && (
                            <button
                              type="button"
                              className="traffic-action"
                              onClick={() => {
                                act(window.chorus.restartRun({ projectId, ...placed }))
                              }}
                            >
                              {t('traffic.restartDev')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {/*
                    A visible label tied to each field, and **the `aria-label` removed
                    rather than kept beside it**. Both would leave two names for one
                    input, and the `aria-label` is the one that wins — so a screen reader
                    would announce something other than the words on the screen, which is
                    worse than the unlabelled state this replaces. One name each, and the
                    hints are descriptions through `aria-describedby`, not part of it.
                  */}
                  <div className="traffic-source-row">
                    <div className="traffic-field" data-traffic-field="source">
                      <label className="traffic-field-name" htmlFor={`${fields}-source`}>
                        {t('traffic.source')}
                      </label>
                      <select
                        id={`${fields}-source`}
                        className="traffic-source"
                        value={sourceValue(capture.source)}
                        onChange={(event) => {
                          choose(event.target.value)
                        }}
                      >
                        <option value="">{t('traffic.none')}</option>
                        {props.terminals.map((option) => (
                          <option
                            key={terminalRefKey(option.ref)}
                            value={terminalRefKey(option.ref)}
                          >
                            {option.label}
                          </option>
                        ))}
                        <option value="logcat">{t('traffic.logcat')}</option>
                      </select>
                    </div>
                    <div className="traffic-field" data-traffic-field="origin">
                      <label className="traffic-field-name" htmlFor={`${fields}-origin`}>
                        {t('traffic.origin')}
                      </label>
                      <input
                        id={`${fields}-origin`}
                        className="traffic-origin"
                        type="text"
                        spellCheck={false}
                        aria-describedby={`${fields}-origin-hint`}
                        placeholder={t('traffic.originPlaceholder')}
                        value={originDraft}
                        onChange={(event) => {
                          touched.current.origin = true
                          edits.current.origin += 1
                          setOriginDraft(event.target.value)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitOrigin()
                        }}
                        onBlur={commitOrigin}
                      />
                      <span
                        className="traffic-field-hint"
                        id={`${fields}-origin-hint`}
                        data-refused={refusedField === 'origin' ? 'true' : 'false'}
                      >
                        {refusedField === 'origin' && failure !== null
                          ? failureText(failure)
                          : t('traffic.originHint')}
                      </span>
                    </div>
                  </div>

                  <div className="traffic-source-row">
                    <div className="traffic-field" data-traffic-field="hiddenPathPrefix">
                      <label
                        className="traffic-field-name"
                        htmlFor={`${fields}-hidden-path-prefix`}
                      >
                        {t('traffic.hiddenPathPrefix')}
                      </label>
                      <input
                        id={`${fields}-hidden-path-prefix`}
                        className="traffic-origin"
                        type="text"
                        spellCheck={false}
                        aria-describedby={`${fields}-hidden-path-prefix-hint`}
                        placeholder={t('traffic.hiddenPathPrefixPlaceholder')}
                        value={hiddenPathPrefix}
                        onChange={(event) => {
                          setTrafficHiddenPathPrefix(projectId, event.target.value)
                        }}
                      />
                      <span className="traffic-field-hint" id={`${fields}-hidden-path-prefix-hint`}>
                        {t('traffic.hiddenPathPrefixHint')}
                      </span>
                    </div>
                  </div>

                  <div className="traffic-source-row">
                    <div className="traffic-field" data-traffic-field="port">
                      <label className="traffic-field-name" htmlFor={`${fields}-port`}>
                        {t('traffic.portField')}
                      </label>
                      <input
                        id={`${fields}-port`}
                        className="traffic-origin"
                        type="text"
                        spellCheck={false}
                        aria-describedby={`${fields}-port-hint`}
                        placeholder={String(DEFAULT_TRAFFIC_PORT)}
                        value={portDraft}
                        onChange={(event) => {
                          touched.current.port = true
                          edits.current.port += 1
                          setPortDraft(event.target.value)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitPort()
                        }}
                        onBlur={commitPort}
                      />
                      <span
                        className="traffic-field-hint"
                        id={`${fields}-port-hint`}
                        data-refused={refusedField === 'port' ? 'true' : 'false'}
                      >
                        {refusedField === 'port' && failure !== null
                          ? failureText(failure)
                          : t('traffic.portHint')}
                      </span>
                    </div>
                    <div className="traffic-field" data-traffic-field="envVar">
                      <label className="traffic-field-name" htmlFor={`${fields}-env`}>
                        {t('traffic.envVarField')}
                      </label>
                      <input
                        id={`${fields}-env`}
                        className="traffic-origin"
                        type="text"
                        spellCheck={false}
                        aria-describedby={`${fields}-env-hint`}
                        placeholder={t('traffic.envVarPlaceholder')}
                        value={envVarDraft}
                        onChange={(event) => {
                          touched.current.envVar = true
                          edits.current.envVar += 1
                          setEnvVarDraft(event.target.value)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitEnvVar()
                        }}
                        onBlur={commitEnvVar}
                      />
                      <span className="traffic-field-hint" id={`${fields}-env-hint`}>
                        {t('traffic.envVarHint')}
                      </span>
                    </div>
                  </div>

                  {/*
                    On its own row rather than paired, unlike the four above it: the hint
                    is the only one in this block that describes a consequence rather than
                    a setting, and it swaps with the choice. Two columns would have broken
                    it mid-sentence at 300px.
                  */}
                  <div className="traffic-source-row">
                    <div className="traffic-field" data-traffic-field="access">
                      <label className="traffic-field-name" htmlFor={`${fields}-access`}>
                        {t('traffic.access')}
                      </label>
                      <select
                        id={`${fields}-access`}
                        className="traffic-source"
                        aria-describedby={`${fields}-access-hint`}
                        value={capture.access}
                        onChange={(event) => {
                          chooseAccess(event.target.value)
                        }}
                      >
                        <option value="loopback">{t('traffic.accessLoopback')}</option>
                        <option value="lan">{t('traffic.accessLan')}</option>
                      </select>
                      <span className="traffic-field-hint" id={`${fields}-access-hint`}>
                        {capture.access === 'lan'
                          ? t('traffic.accessLanHint')
                          : t('traffic.accessLoopbackHint')}
                      </span>
                    </div>
                  </div>

                  {envLine !== null && (
                    <div className="traffic-env-row">
                      <code className="traffic-env">{envLine}</code>
                      <button
                        type="button"
                        className="traffic-tab"
                        onClick={() => {
                          copy(envLine)
                        }}
                      >
                        {t('traffic.copy')}
                      </button>
                    </div>
                  )}

                  {capture.source.kind === 'logcat' && (
                    <div className="traffic-source-row">
                      <div className="traffic-field" data-traffic-field="filters">
                        <label className="traffic-field-name" htmlFor={`${fields}-filters`}>
                          {t('traffic.filters')}
                        </label>
                        <input
                          id={`${fields}-filters`}
                          className="traffic-origin"
                          type="text"
                          spellCheck={false}
                          placeholder={t('traffic.filtersPlaceholder')}
                          value={filters}
                          onChange={(event) => {
                            setFilters(event.target.value)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') commitFilters()
                          }}
                          onBlur={commitFilters}
                        />
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="traffic-stopped" role="status">
                  {t(streamFailed ? 'traffic.actionFailed' : 'project.repos.loadingSettings')}
                </p>
              )}
              {failure !== null && refusedField === null && (
                <p className="traffic-stopped" role="alert">
                  {failureText(failure)}
                </p>
              )}
            </>
          )}
        </RepositorySettingsDialog>
      )}
      <section className="traffic-panel" aria-label={t('traffic.title')} hidden={props.hidden}>
        <header className="traffic-head">
          <span className="traffic-title">{t('traffic.title')}</span>
          <span className="traffic-count">
            {filtered.length === httpRows.length
              ? t('traffic.total', { total: httpRows.length })
              : t('traffic.matching', { shown: filtered.length, total: httpRows.length })}
          </span>
        </header>
        {stream.needsSnapshot && (
          <div className="traffic-legacy">
            <p className="traffic-legacy-text">{t('traffic.lagging')}</p>
            <button type="button" className="traffic-action" onClick={resume}>
              {t('traffic.resume')}
            </button>
          </div>
        )}
        <div className="traffic-source-row">
          <span className="traffic-find-box">
            <input
              className="traffic-find"
              type="text"
              spellCheck={false}
              aria-label={t('traffic.search')}
              placeholder={t('traffic.searchPlaceholder')}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
              }}
              onKeyDown={(event) => {
                /*
                 * The one thing `type="search"` would have given that is worth
                 * having, for a line. The native control it would also have given
                 * was declined — see `.traffic-find-clear`.
                 */
                if (event.key === 'Escape' && search !== '') setSearch('')
              }}
            />
            {/*
              Only while there is something to clear. A control that is always
              there and sometimes greyed is how this started: the button beside the
              field was `disabled` whenever the field was empty, so pressing it did
              nothing at all and it read as broken.
            */}
            {search !== '' && (
              <button
                type="button"
                className="traffic-find-clear"
                data-traffic-clear="search"
                aria-label={t('traffic.clearSearch')}
                onClick={() => {
                  setSearch('')
                }}
              >
                ×
              </button>
            )}
          </span>
          {/*
            The capture's Clear, out of the header and down beside the field.

            It was beside Start/Stop, six pixels from a control that stops the
            capture rather than emptying it — and it began this whole thread by
            sharing the word "Clear" with the search button that used to sit here,
            which the person pressed expecting the rows to go. Two controls in one
            row still clear different things, so what separates them is position
            (the X is inside the field, this is outside it) and a name that says
            which: the visible word is the same "Clear", and the title and the
            accessible name both say what it clears.
          */}
          <button
            type="button"
            className="traffic-action"
            data-traffic-clear="captured"
            title={t('traffic.clearCaptured')}
            aria-label={t('traffic.clearCaptured')}
            onClick={clearCaptured}
          >
            {t('traffic.clear')}
          </button>
        </div>

        {streamFailed && (
          <p className="traffic-stopped" role="alert">
            {t('traffic.actionFailed')}
          </p>
        )}

        {httpRows.length === 0 && !capture.capturing ? (
          guidance
        ) : (
          <div className="traffic-split">
            <div className="traffic-list">
              {httpRows.length === 0 ? (
                guidance
              ) : filtered.length === 0 ? (
                <p className="traffic-stopped">{t('traffic.noMatches')}</p>
              ) : (
                <ul className="traffic-rows" ref={rowsList} onKeyDown={onRowKeyDown}>
                  {/*
                  The header is a grid item of the list, not a block above it.

                  It adopts the same `subgrid` tracks every row does, which is the
                  only reason its columns line up with theirs — a header outside this
                  element would be laid out against the panel's width and drift from
                  the rows the moment a column changed size. `sticky` keeps it there
                  while the list scrolls; without that it is visible only to somebody
                  who has not scrolled yet, which is nobody who needs it.

                  No column roles. The rows are buttons wrapping five cells, and a
                  `row` may only contain `cell`s — so marking this up as a table
                  would mean rebuilding focus and selection on `<tr>`, which is the
                  trade this layout was chosen to avoid. The labels are ordinary
                  text, and the first list item a screen reader meets.
                */}
                  <li className="traffic-head-row">
                    <span className="traffic-head-cell">{t('traffic.columnMethod')}</span>
                    <span className="traffic-head-cell">{t('traffic.columnStatus')}</span>
                    <span className="traffic-head-cell">{t('traffic.columnEndpoint')}</span>
                  </li>
                  {filtered.map((row) => (
                    <li
                      className={
                        row.seq === selectedSeq
                          ? 'traffic-row traffic-row--selected'
                          : 'traffic-row'
                      }
                      key={row.seq}
                      data-source={row.source}
                    >
                      <button
                        type="button"
                        className="traffic-row-button"
                        aria-pressed={row.seq === selectedSeq}
                        /* What the arrow walk selects by: the button is the row's box, so it is the row. */
                        data-seq={row.seq}
                        /*
                         * On the row rather than on the status cell, so the endpoint
                         * can read the same signal the status is coloured by. See
                         * the rule in `styles.css`.
                         */
                        data-class={statusClassOf(row)}
                        onClick={() => {
                          setSelectedSeq(row.seq)
                        }}
                      >
                        {bodyOf(row)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {selected !== null ? (
              <TrafficRequestInspector
                key={`${stream.captureId}:${selected.requestId}`}
                projectId={projectId}
                {...placed}
                subscriptionId={stream.subscriptionId}
                captureId={stream.captureId}
                row={selected}
              />
            ) : (
              <section
                className="traffic-inspector traffic-inspector--empty"
                aria-label={t('traffic.detailTitle')}
              >
                <p className="traffic-stopped">{t('traffic.noSelection')}</p>
              </section>
            )}
          </div>
        )}
      </section>
    </>
  )
}
