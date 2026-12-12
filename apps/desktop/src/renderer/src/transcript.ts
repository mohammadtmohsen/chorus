import { parseDiff } from '@chorus/workspace/diff'
import { agentRecord, isAgentId, type AgentId } from '@chorus/shared'
import { trailingSummary } from '../../shared/markdown.js'
import { originalCollaborationText } from '../../shared/collaboration.js'
import {
  DISCUSSION_REPLY_PREFIX,
  DISCUSSION_USER_PREFIX,
  isLiveInteraction,
  isLiveReply,
  LIVE_REPLY_PREFIX,
  LIVE_USER_PREFIX,
} from '../../shared/live-message.js'
import { questionFields, type QuestionField } from '../../shared/question-text.js'
import { TRANSCRIPT_DISPOSITION } from '../../shared/transcript-events.js'
import type { ChorusEventType } from '@chorus/event-store'
import type { LiveStateWire, TranscriptAssignment, TranscriptEvent } from '../../shared/ipc.js'
import { appendTaskMarks, mergeTaskMarks, type TaskBundle } from '../../shared/task-progress.js'

/**
 * Folds the event log into something renderable.
 *
 * The log is the source of truth (S3), so this is a pure reduction over it —
 * the same events replayed from `conversation:history` after a restart produce
 * the same view as the live push stream.
 */

/**
 * One file in a `Changes` card.
 *
 * Counts, not a patch. They arrive already counted from
 * `file.change.completed`, because only the adapter still knows how its provider
 * spells a diff — Codex sends raw file content for an add, so counting here
 * would report zero for exactly the largest changes.
 *
 * They count **what the turn wrote**, not the net result: a line added and then
 * removed in the same turn appears in both columns. The card says so in its own
 * words rather than implying it is `git diff --numstat`, which it can
 * legitimately disagree with.
 */
export interface ChangedFile {
  readonly path: string
  /** Set only for a rename: where the file was before it moved. */
  readonly oldPath?: string
  readonly change: 'added' | 'removed' | 'modified' | 'renamed'
  readonly added: number
  readonly removed: number
  /**
   * The file's own diff, git-format, drawn under its row.
   *
   * Carried as text and parsed by the component — the reducer counts, the view
   * renders. Empty for a row from a log written before the card drew diffs, and
   * the row then shows its counts and nothing else rather than an empty frame.
   */
  readonly patch?: string
  /** Lines left out of `patch` to keep a whole added or deleted file bounded. */
  readonly omittedLines?: number
}

export interface MessagePassage {
  readonly sourceTitle: string
  readonly text: string
  readonly verified: boolean
}

function messagePassages(value: unknown): MessagePassage[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item: unknown): item is MessagePassage =>
      item !== null &&
      typeof item === 'object' &&
      'sourceTitle' in item &&
      typeof item.sourceTitle === 'string' &&
      'text' in item &&
      typeof item.text === 'string' &&
      'verified' in item &&
      typeof item.verified === 'boolean'
  )
}

export interface TranscriptMessage {
  readonly sourceSeq?: number
  readonly passages?: readonly MessagePassage[]
  readonly key: string
  readonly actor: TranscriptEvent['actor']
  readonly kind: 'message' | 'reasoning' | 'command' | 'notice' | 'handoff' | 'tool' | 'changes'
  readonly text: string
  readonly status: 'streaming' | 'complete'
  /** The log event this came from — what a handoff selects. */
  readonly eventId: string
  /**
   * When this row *began*, from the event's `createdAt`.
   *
   * First delta, not completion, and the difference is visible: a reply that
   * starts at 9:14 and finishes at 9:18 would print 9:18 above the tool rows it
   * spawned at 9:15, so the column would read backwards down the screen.
   * `agent.message.completed` rebuilds the row from scratch, so this has to be
   * carried across that boundary rather than re-read from the event.
   */
  readonly at: number
  /** Set on a handoff card: who it went to. */
  readonly handoffTo?: TranscriptEvent['actor']
  /**
   * The body behind the line — hook output, a denial's reason, the path a tool
   * was pointed at.
   *
   * Kept out of `text` so the row stays one line until asked otherwise. A hook
   * that prints forty lines of lint output should not push the answer it was
   * checking off the screen.
   */
  readonly detail?: string
  /**
   * Notices only: bytes dropped from `detail` because it was too large.
   *
   * A number, not a sentence: the reducer has no translator — the same reason
   * `noticeSource` is a key. `Entry` turns it into words.
   */
  readonly detailOmittedBytes?: number
  /**
   * Tools only: the provider's id for the call, so later events find this row.
   *
   * A subagent is reported twice — once as the `Task` tool call, then again by
   * name once it starts — and matching on this is what merges the two into one
   * row instead of stacking them.
   */
  readonly toolRef?: string
  /** Tools only: whether the call is still going, and how it ended. */
  readonly toolStatus?: 'running' | 'ok' | 'error'
  /** Tools only: the enclosing call, when this happened inside a subagent. */
  readonly parentRef?: string
  /**
   * Tools only: a unified diff of what a file-mutating tool changed.
   *
   * Carried as text and parsed by the component. Keeping `parseDiff` out of the
   * reducer is what lets this stay a pure fold that tests can drive with plain
   * payloads.
   */
  readonly patch?: string
  /** Tools only: lines left out of `patch` to keep a created file bounded. */
  readonly omittedLines?: number
  /** Notices only: severity, so the row can be tinted without reading its text. */
  readonly level?: 'info' | 'warn' | 'error'
  /**
   * Notices only: which part of the harness spoke.
   *
   * A key, not a label. The reducer has no translator, so the renderer turns
   * this into words — which is also why `text` never contains a composed
   * sentence.
   */
  readonly noticeSource?: string
  /**
   * Notices only: which coded notice this is, when the text is Chorus's own.
   *
   * A key, not a phrase, for the reason `noticeSource` is one — the reducer has
   * no translator. A notice raised by an adapter carries provider words in
   * `text`; one raised by Chorus carries nothing there and names itself here.
   */
  readonly noticeCode?: string
  /**
   * Notices only: the rest of a run of hook notices this row stands for.
   *
   * A hook fires per matching tool call, so a repo with six talkative hooks puts
   * six durable rows between a command and its output — measured, on one Bash
   * call, as six. Folding is what `CommandEntry` already does for a turn's
   * commands, and it costs one row instead of N while keeping every line
   * reachable.
   *
   * Only ever set for `info`. A hook that failed or was cancelled arrives as
   * `warn`, keeps its own row, and is never folded into a count — the whole
   * reason the transcript carries hooks at all is the one that blocked
   * something.
   *
   * Absent for a lone notice, so a single hook still reads as a sentence rather
   * than as a group of one.
   */
  readonly folded?: readonly {
    readonly text: string
    readonly detail?: string
    readonly detailOmittedBytes?: number
  }[]
  /** `changes` only: the files this turn wrote, one row each. */
  readonly changes?: readonly ChangedFile[]
  /**
   * Messages only: the bullets of a trailing `Summary` section, lifted out.
   *
   * A convention an agent follows rather than a contract the app enforces —
   * nothing prompts for it, so most replies have none. Absent, not empty, when
   * there was no summary: an empty card and no card are different things.
   */
  readonly summary?: readonly string[]
  readonly fullText?: string
  /**
   * The file a tool row is about, when it is about one.
   *
   * Never `detail`, which is a display string: it may be a search pattern or a
   * subagent's brief, and it is cut to a line in the adapter. This is the whole
   * path, present only when the row genuinely names a file — which is what
   * decides whether the row is something you can click to open.
   */
  readonly path?: string
  readonly activityKey?: string
}

export interface PendingApproval {
  readonly approvalId: string
  /** Which agent asked — several can be waiting at once in a shared conversation. */
  readonly agentId: TranscriptEvent['actor']
  readonly kind: string
  readonly summary: string
  readonly detail: string | null
  readonly expiresAt: number
  /**
   * An editor edit's diff, rendered rather than printed — Phase 6e.
   *
   * Approvals have always been able to *contain* a patch: `detailOf` joins the
   * `fileChange` ones into the detail string, where they arrive as preformatted
   * text. That is readable and it is not a diff — no colour, no gutter, nothing
   * distinguishing a removed line from an added one at a glance. A person being
   * asked to let an agent change the buffer they are typing in should see the
   * change the way the transcript already shows every other change.
   *
   * Optional because only this kind carries one today. `fileChange` could join
   * it, and deliberately has not here: that would change how every existing
   * approval looks, which is a separate decision from adding a new kind.
   */
  readonly patch?: string
  /** Project-relative path, for the editor-edit card's own line. */
  readonly path?: string
  /** The model version the agent wrote against — what makes a conflict legible. */
  readonly version?: number
  /** 1-based, `startLine:startColumn`-ish, already formatted for display. */
  readonly where?: string
  readonly mode?: 'chat'
  readonly requestId?: string
}

/**
 * A question set an agent is blocked on.
 *
 * Shaped from the event's payload rather than imported from the protocol: the
 * renderer only ever sees a logged event, and reading it defensively is what
 * keeps a replayed log from an older version out of the UI's assumptions.
 */
export interface PendingQuestion {
  readonly userInputId: string
  /**
   * The log entry this question arrived on.
   *
   * Kept because an aside has to name one. `openAside` looks a `sourceEventId`
   * up in the store and re-derives the text itself, so without this the card's
   * Explain, Translate and Ask actions have nothing to point at — the reducer
   * used to drop `event.id` here and that absence *was* the blocker.
   *
   * `userInputId` is the provider's own id for the request and cannot stand in:
   * it is not an event id, and the store is keyed by event id.
   */
  readonly eventId: string
  /** Which agent asked — several can be waiting at once in a shared conversation. */
  readonly agentId: TranscriptEvent['actor']
  readonly questions: readonly QuestionField[]
  readonly expiresAt: number
  readonly mode?: 'chat'
  readonly requestId?: string
}

/*
 * The shape and its parser moved to `shared/question-text.ts`, and the move is
 * the point rather than tidying: main now renders the same questions to decide
 * whether an excerpt is genuinely one of them, and two parsers would disagree
 * exactly where a person could not ask about a card.
 */
export type { QuestionField }

/** What this conversation has cost so far, as the agents reported it. */
export interface Spend {
  readonly inputTokens: number
  readonly outputTokens: number
  /** Null when no agent reported a price; a zero would be a claim we cannot make. */
  readonly costUsd: number | null
}

export interface PendingReply {
  readonly requestId: string
  readonly sourceId: string
  readonly agentId: AgentId
  readonly phase: 'waiting' | 'thinking' | 'replying'
  readonly startedAt: number
  readonly phaseSince: number
  readonly from: AgentId | null
}

export interface LiveTurn {
  readonly generation: number
  readonly startedAt: number
}

export interface LiveOperation {
  readonly agentId: AgentId
  readonly requestId: string | null
  readonly generation: number
  readonly itemRef: string
  readonly kind: 'tool' | 'command'
  readonly name: string
  readonly detail: string | null
  readonly startedAt: number
}

export type HandoffOutcome = 'submitted' | 'failed' | 'cancelled' | 'unavailable'

export interface LiveHandoff {
  readonly handoffId: string
  readonly from: AgentId
  readonly to: AgentId
  readonly sourceEventIds: readonly string[]
  readonly createdAt: number | null
  readonly outcome: HandoffOutcome | null
  readonly outcomeAt: number | null
}

export interface TranscriptView {
  readonly messages: readonly TranscriptMessage[]
  readonly approvals: readonly PendingApproval[]
  /** Question sets waiting on an answer. Blocking, like approvals, but unruleable. */
  readonly questions: readonly PendingQuestion[]
  /** Agents currently mid-turn. Drives the live indicator on each voice. */
  readonly working: readonly TranscriptEvent['actor'][]
  readonly replies: Readonly<Record<string, PendingReply>>
  readonly busy: boolean
  readonly lastSeq: number
  /**
   * The oldest `seq` this view holds, and what an earlier page is asked for.
   *
   * `0` means nothing has been loaded yet, or the beginning has been reached —
   * the two are distinguished by `messages.length`, not by this number, because
   * `seq` is 1-based and there is no sentinel below it that is not also a lie.
   */
  readonly firstSeq: number
  readonly spend: Spend
  /** The latest total each agent reported, which `spend` is the sum of. */
  readonly usageByActor: Readonly<Record<string, Spend>>
  /**
   * The `changes` row currently open for each agent, by key.
   *
   * In the view rather than in a local, because `reduceEvents` is incremental —
   * `Session.tsx` folds each push into the previous view — and a push can deliver
   * the file change, the reply and `turn.completed` in three separate calls.
   * Anything held between events has to live somewhere that survives the call,
   * and this is the only such place. It replays for free: the same events from
   * `EMPTY_VIEW` rebuild it exactly.
   *
   * `Partial`, not `Record`: `EMPTY_VIEW` holds none of them, and a full
   * `Record` initialised to `{}` would be lying about its keys.
   */
  readonly openChanges: Readonly<Record<AgentId, string | null>>
  readonly workingSince: Readonly<Record<string, number>>
  readonly turns: Readonly<Record<string, LiveTurn>>
  readonly operations: Readonly<Record<string, LiveOperation>>
  readonly evidenceAt: Readonly<Record<string, number>>
  readonly handoffs: Readonly<Record<string, LiveHandoff>>
  readonly task: TaskBundle | null
  readonly taskEpoch: number
  readonly taskSyncedEpoch: number
  readonly assignment: TranscriptAssignment
}

export const NO_ASSIGNMENT: TranscriptAssignment = { linked: false, boundTaskId: null }

export const EMPTY_VIEW: TranscriptView = {
  messages: [],
  approvals: [],
  questions: [],
  working: [],
  replies: {},
  busy: false,
  lastSeq: 0,
  firstSeq: 0,
  spend: { inputTokens: 0, outputTokens: 0, costUsd: null },
  usageByActor: {},
  openChanges: agentRecord(() => null),
  workingSince: {},
  turns: {},
  operations: {},
  evidenceAt: {},
  handoffs: {},
  task: null,
  taskEpoch: 0,
  taskSyncedEpoch: 0,
  assignment: NO_ASSIGNMENT,
}

interface Mutable {
  spend: Spend
  usageByActor: Record<string, Spend>
  openChanges: Record<AgentId, string | null>
  messages: TranscriptMessage[]
  approvals: PendingApproval[]
  questions: PendingQuestion[]
  working: TranscriptEvent['actor'][]
  replies: Record<string, PendingReply>
  busy: boolean
  lastSeq: number
  firstSeq: number
  workingSince: Record<string, number>
  turns: Record<string, LiveTurn>
  operations: Record<string, LiveOperation>
  evidenceAt: Record<string, number>
  handoffs: Record<string, LiveHandoff>
  assignment: TranscriptAssignment
}

function latestTaskId(bundle: TaskBundle | null): string | null {
  const opened = bundle?.marks.findLast((mark) => mark.kind === 'opened')
  return opened?.kind === 'opened' ? opened.taskId : null
}

function latestTaskClosed(bundle: TaskBundle): boolean {
  const taskId = latestTaskId(bundle)
  return bundle.marks.some((mark) => mark.kind === 'closed' && mark.taskId === taskId)
}

export function foldTask(
  view: Pick<TranscriptView, 'task' | 'taskEpoch'>,
  events: readonly TranscriptEvent[]
): Pick<TranscriptView, 'task' | 'taskEpoch'> {
  const known = latestTaskId(view.task)
  const opensNew = events.some(
    (event) =>
      event.type === 'task.opened' &&
      typeof event.payload['taskId'] === 'string' &&
      event.payload['taskId'] !== known
  )
  if (view.task === null && !opensNew) return view
  const base = view.task ?? { marks: [], history: [] }
  const relevant =
    !opensNew && latestTaskClosed(base)
      ? events.filter((event) => event.type === 'user.message' || event.type === 'task.opened')
      : events
  const task = appendTaskMarks(base, relevant)
  const taskEpoch = opensNew ? view.taskEpoch + 1 : view.taskEpoch
  return task === view.task && taskEpoch === view.taskEpoch ? view : { task, taskEpoch }
}

export function mergeTaskState(
  view: TranscriptView,
  fresh: TaskBundle | null,
  epoch: number,
  throughSeq: number
): TranscriptView {
  const taskSyncedEpoch = Math.max(view.taskSyncedEpoch, epoch)
  if (fresh !== null) {
    return { ...view, task: mergeTaskMarks(fresh, view.task, throughSeq), taskSyncedEpoch }
  }
  const newer = (view.task?.marks ?? []).filter((mark) => mark.seq > throughSeq)
  return {
    ...view,
    task: newer.length === 0 ? null : { marks: newer, history: view.task?.history ?? [] },
    taskSyncedEpoch,
  }
}

export function reduceEvents(
  view: TranscriptView,
  events: readonly TranscriptEvent[]
): TranscriptView {
  const next: Mutable = {
    messages: [...view.messages],
    approvals: [...view.approvals],
    questions: [...view.questions],
    working: [...view.working],
    replies: { ...view.replies },
    busy: view.busy,
    lastSeq: view.lastSeq,
    firstSeq: view.firstSeq,
    spend: view.spend,
    usageByActor: { ...view.usageByActor },
    openChanges: { ...view.openChanges },
    workingSince: { ...view.workingSince },
    turns: { ...view.turns },
    operations: { ...view.operations },
    evidenceAt: { ...view.evidenceAt },
    handoffs: { ...view.handoffs },
    assignment: view.assignment,
  }
  const fresh: TranscriptEvent[] = []

  for (const event of events) {
    // Pushes and history replays can overlap; the log's ordering makes
    // deduplication a comparison rather than a guess.
    if (event.seq <= next.lastSeq) continue
    next.lastSeq = event.seq
    if (next.firstSeq === 0) next.firstSeq = event.seq
    fresh.push(event)
    /*
     * The disposition map decides, here, rather than the switch below quietly
     * having no case.
     *
     * `conversation:transcript` never *reads* an ignored type, but the live push
     * still delivers every type — so without this line the two paths disagree by
     * construction, and the disagreement is invisible. Add a case for
     * `command.completed` tomorrow and it would work perfectly while the app is
     * open and vanish the moment the conversation is reopened, because the read
     * that rebuilds it does not ask for that type. A reviewer found that the
     * total map alone does not prevent this: it forces a *new* event type to be
     * classified and says nothing about behaviour being added to an ignored one.
     *
     * After `lastSeq`, never before. `throughSeq` depends on these events
     * advancing the high-water mark; skipping them earlier would re-query them
     * forever.
     */
    if (TRANSCRIPT_DISPOSITION[event.type as ChorusEventType] === 'ignore') {
      foldLive(next, event)
      continue
    }
    apply(next, event)
    foldLive(next, event)
  }

  next.busy = next.working.length > 0 || Object.keys(next.replies).length > 0
  const task = foldTask(view, fresh)
  return {
    ...next,
    task: task.task,
    taskEpoch: task.taskEpoch,
    taskSyncedEpoch: view.taskSyncedEpoch,
  }
}

/**
 * Puts the state a page cannot contain into the view it was read alongside.
 *
 * **This is the other half of paging.** `prependEvents` handles rows; everything
 * accumulated — an approval requested thousands of events ago, a question still
 * waiting, who is mid-turn, what has been spent — comes from `transcriptState`
 * in the store, which reads projections and indexed queries rather than folding.
 * A suffix of the log cannot produce any of it.
 *
 * The approvals and questions are rebuilt with the **same helpers the reducer
 * uses**, not with a second formatter. `summarize` in particular has an ordering
 * trap the codebase already records — it branches on approval kind before
 * reading `toolName` — and two call sites that drift would show it as an
 * approval card whose wording changes depending on how the transcript was
 * loaded.
 */
export function applyTranscriptState(
  view: TranscriptView,
  state: {
    readonly approvals: readonly {
      approvalId: string
      agentId: string
      kind: string
      request: unknown
      expiresAt: number
      mode?: 'discussion' | undefined
      requestId?: string | undefined
    }[]
    readonly questions: readonly {
      userInputId: string
      eventId: string
      agentId: string
      request: unknown
      expiresAt: number
      mode?: 'discussion' | undefined
      requestId?: string | undefined
    }[]
    readonly working: readonly string[]
    readonly workingSince?: Readonly<Record<string, number>> | undefined
    readonly replies?: readonly TranscriptEvent[]
    readonly usageByActor: Readonly<Record<string, Spend>>
    readonly task?: TaskBundle | null | undefined
    readonly live?: LiveStateWire | undefined
    readonly assignment?: TranscriptAssignment | undefined
  }
): TranscriptView {
  const approvals: PendingApproval[] = state.approvals.map((a) => {
    const payload = { kind: a.kind, request: a.request } as Record<string, unknown>
    return {
      approvalId: a.approvalId,
      agentId: a.agentId as TranscriptEvent['actor'],
      kind: a.kind,
      summary: summarize(payload),
      detail: detailOf(payload),
      ...editorEditFields(payload),
      expiresAt: a.expiresAt,
      ...waitProvenance(a.mode, a.requestId),
    }
  })

  const questions: PendingQuestion[] = state.questions
    .map((q) => ({
      userInputId: q.userInputId,
      eventId: q.eventId,
      agentId: q.agentId as TranscriptEvent['actor'],
      questions: questionFields(q.request),
      expiresAt: q.expiresAt,
      ...waitProvenance(q.mode, q.requestId),
    }))
    // A question set with no fields is not something anyone can answer; the
    // reducer drops it for the same reason.
    .filter((q) => q.questions.length > 0)

  const working = state.working as readonly TranscriptEvent['actor'][]
  const requestStarts = new Map(
    (state.live?.chat ?? []).map((lane) => [lane.requestId, lane.startedAt] as const)
  )
  const replies = Object.fromEntries(
    Object.entries(
      reduceEvents(
        EMPTY_VIEW,
        [...(state.replies ?? [])].sort((a, b) => a.seq - b.seq)
      ).replies
    ).map(([requestId, reply]) => [
      requestId,
      {
        ...reply,
        startedAt:
          requestStarts.get(requestId) ?? view.replies[requestId]?.startedAt ?? reply.startedAt,
      },
    ])
  )

  // Summed here rather than stored, because `spend` is the total across agents
  // and `usageByActor` is what it is a sum of.
  const spend = Object.values(state.usageByActor).reduce<Spend>(
    (total, one) => ({
      inputTokens: total.inputTokens + one.inputTokens,
      outputTokens: total.outputTokens + one.outputTokens,
      costUsd:
        one.costUsd === null && total.costUsd === null
          ? null
          : (total.costUsd ?? 0) + (one.costUsd ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0, costUsd: null }
  )

  const workingSince = Object.fromEntries(
    working.flatMap((actor) => {
      const at = state.workingSince?.[actor] ?? view.workingSince[actor]
      return at === undefined ? [] : [[actor, at] as const]
    })
  )

  return {
    ...view,
    approvals,
    questions,
    working: [...working],
    workingSince,
    replies,
    ...liveFromState(view, working, replies, state.live),
    busy: working.length > 0 || Object.keys(replies).length > 0,
    spend,
    usageByActor: { ...state.usageByActor },
    ...(state.task === undefined ? {} : { task: state.task, taskSyncedEpoch: view.taskEpoch }),
    ...(state.assignment === undefined ? {} : { assignment: state.assignment }),
  }
}

function liveFromState(
  view: TranscriptView,
  working: readonly string[],
  replies: Readonly<Record<string, PendingReply>>,
  live: LiveStateWire | undefined
): Pick<TranscriptView, 'turns' | 'operations' | 'evidenceAt' | 'handoffs'> {
  const workingAgents = new Set<string>(working)
  const turns: Record<string, LiveTurn> = Object.fromEntries(
    live === undefined
      ? Object.entries(view.turns).filter(([agent]) => workingAgents.has(agent))
      : live.work.flatMap((lane) =>
          workingAgents.has(lane.agentId)
            ? [[lane.agentId, { generation: lane.generation, startedAt: lane.startedAt }] as const]
            : []
        )
  )
  const lanes = new Set([...Object.keys(turns).map(workLane), ...Object.keys(replies)])
  const current = (operation: LiveOperation): boolean =>
    lanes.has(laneOfOperation(operation)) &&
    (operation.requestId !== null || turns[operation.agentId]?.generation === operation.generation)

  if (live === undefined) {
    return {
      turns,
      operations: Object.fromEntries(
        Object.entries(view.operations).filter(([, operation]) => current(operation))
      ),
      evidenceAt: Object.fromEntries(
        Object.entries(view.evidenceAt).filter(([lane]) => lanes.has(lane))
      ),
      handoffs: view.handoffs,
    }
  }

  return {
    turns,
    operations: Object.fromEntries(
      live.operations.flatMap((operation) => {
        const { agentId } = operation
        if (!isAgentId(agentId)) return []
        const restored: LiveOperation = { ...operation, agentId }
        return current(restored)
          ? [[operationKey(laneOfOperation(restored), restored.itemRef), restored] as const]
          : []
      })
    ),
    evidenceAt: Object.fromEntries(
      [
        ...live.work.map((lane) => [workLane(lane.agentId), lane.evidenceAt] as const),
        ...live.chat.map((lane) => [lane.requestId, lane.evidenceAt] as const),
      ].filter(([lane]) => lanes.has(lane))
    ),
    handoffs: Object.fromEntries(
      live.handoffs.flatMap((handoff) => {
        const { from, to } = handoff
        return isAgentId(from) && isAgentId(to)
          ? [
              [
                handoff.handoffId,
                { ...handoff, from, to, sourceEventIds: [...handoff.sourceEventIds] },
              ] as const,
            ]
          : []
      })
    ),
  }
}

/**
 * Folds an **earlier** page in ahead of what is already held.
 *
 * **A second entry point, not a relaxed guard.** `reduceEvents` skips anything at
 * or below `lastSeq`, and that guard is what makes the live stream safe — it is
 * the same guard that silently discarded a hundred backfilled rows when a push
 * overtook the initial read, which is why `Session` buffers pushes until the
 * first page lands. Loosening it so a prepend could get through would put that
 * failure back for every live event. Two entry points with two guards is the
 * version where neither has to be right about direction.
 *
 * **Rows only.** Everything else a fold produces — approvals, questions,
 * working, spend — is *accumulated* state, and an earlier page is a suffix of
 * the conversation's beginning rather than its end, so folding it would produce
 * an approval that was decided later, a turn that has since finished, a usage
 * total from before most of the tokens were spent. That state comes from
 * `transcriptState`, queried, and this must not touch it.
 *
 * `openChanges` is untouched for the same reason and one more: it is held
 * *between* events within a turn, so it is only meaningful in the newest page.
 */
export function prependEvents(
  view: TranscriptView,
  older: readonly TranscriptEvent[]
): TranscriptView {
  const earlier = older.filter((event) => view.firstSeq === 0 || event.seq < view.firstSeq)
  if (earlier.length === 0) return view

  // Folded from empty so the rows are built by exactly the same cases that build
  // them anywhere else — there is no second row-builder to keep in step.
  const previous = reduceEvents(EMPTY_VIEW, earlier).messages
  if (previous.length === 0) {
    // A page of nothing renderable still moves the boundary, or the next request
    // asks for the same range forever. The same reasoning as `throughSeq`.
    return { ...view, firstSeq: earlier[0]?.seq ?? view.firstSeq }
  }

  const current = new Map(view.messages.map((message) => [message.key, message]))
  const previousKeys = new Set(previous.map((message) => message.key))
  const rows = previous.map((prefix) => {
    const message = current.get(prefix.key)
    if (message === undefined) return prefix
    if (prefix.kind !== 'message' || message.kind !== 'message' || prefix.actor !== message.actor)
      return message
    if (message.status === 'complete') return { ...message, at: prefix.at }
    if (prefix.status === 'complete') return prefix
    return { ...message, at: prefix.at, text: prefix.text + message.text }
  })
  const messages = view.messages.filter((message) => !previousKeys.has(message.key))
  const head = messages[0]
  let joined = rows.length
  if (head !== undefined && isActivityStep(head)) {
    for (let at = rows.length - 1; at >= 0; at -= 1) {
      const row = rows[at]
      if (row?.actor !== head.actor || !isActivityStep(row)) break
      joined = at
    }
  }
  const marked =
    head === undefined || joined === rows.length
      ? rows
      : rows.map((row, at) =>
          at === joined ? { ...row, activityKey: head.activityKey ?? head.key } : row
        )

  return {
    ...view,
    messages: [...marked, ...messages],
    firstSeq: earlier[0]?.seq ?? view.firstSeq,
  }
}

/**
 * Folds one `conversation:transcript` response, high-water mark included.
 *
 * Extracted from `Session` so the rule can be tested without mounting a pane —
 * the judgement is here, the component is plumbing.
 *
 * **Advance past what was filtered, not just past what was drawn.** The read
 * excludes the types the transcript has no case for, and `command.output` is the
 * commonest event in the log, so the newest rows are routinely ones that never
 * arrive. Reducing alone would leave `lastSeq` behind them and re-query the same
 * range on every push, forever. `throughSeq` is the position the read actually
 * covered.
 *
 * `max`, not assignment: a live push can carry the view past `throughSeq` while
 * the read is in flight, and moving `lastSeq` *backwards* would replay events
 * the view already holds.
 */
export function reduceTranscriptRead(
  view: TranscriptView,
  events: readonly TranscriptEvent[],
  throughSeq: number
): TranscriptView {
  const next = reduceEvents(view, events)
  return next.lastSeq >= throughSeq ? next : { ...next, lastSeq: throughSeq }
}

function apply(view: Mutable, event: TranscriptEvent): void {
  const p = event.payload
  const str = (key: string): string => (typeof p[key] === 'string' ? p[key] : '')
  const num = (key: string): number => (typeof p[key] === 'number' ? p[key] : 0)

  switch (event.type) {
    case 'reply.status': {
      const requestId = str('requestId')
      const phase = str('phase')
      const agentId = str('agentId')
      if (!isAgentId(agentId) || requestId === '') return
      if (phase === 'waiting' || phase === 'thinking' || phase === 'replying') {
        const previous = view.replies[requestId]
        const from = p['from']
        view.replies[requestId] = {
          requestId,
          sourceId: str('sourceId'),
          agentId,
          phase,
          startedAt: previous?.startedAt ?? event.createdAt,
          phaseSince: previous?.phase === phase ? previous.phaseSince : event.createdAt,
          from: isAgentId(from) ? from : (previous?.from ?? null),
        }
      } else {
        view.replies = Object.fromEntries(
          Object.entries(view.replies).filter(([key]) => key !== requestId)
        )
      }
      return
    }

    case 'user.message': {
      const passages = messagePassages(p['passages'])
      view.messages.push({
        sourceSeq: event.seq,
        ...(passages.length === 0 ? {} : { passages }),
        key:
          p['mode'] === 'discussion'
            ? `${DISCUSSION_USER_PREFIX}${event.id}`
            : p['live'] === true
              ? `${LIVE_USER_PREFIX}${event.id}`
              : event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'user',
        kind: 'message',
        text: originalCollaborationText(str('text')),
        status: 'complete',
      })
      return
    }

    case 'agent.message.delta':
      appendStreamed(view, event, 'message', str('itemRef'), str('text'))
      return

    case 'agent.reasoning.delta':
      appendReasoning(view, event, str('text'))
      return

    case 'agent.message.completed': {
      const key = str('itemRef')
      const existing = view.messages.findIndex((m) => m.key === key)
      /*
       * Only a finished message is read for a summary.
       *
       * A card that appeared mid-stream would arrive the moment the bullets were
       * written and then move as the rest of the reply landed under it. It also
       * costs nothing to wait: the text is scanned once, here, not per render.
       */
      const said = str('text')
      const summary = trailingSummary(said)
      const message: TranscriptMessage = {
        key,
        eventId: event.id,
        sourceSeq: event.seq,
        /*
         * The streamed row's time, not this event's.
         *
         * This case replaces the row wholesale, so re-reading `createdAt` here
         * would stamp every reply with the moment it *finished* — see `at` on
         * `TranscriptMessage`. A completion with no prior delta (a short turn
         * that never streamed) has nothing to carry and takes its own.
         */
        at: existing === -1 ? event.createdAt : (view.messages[existing]?.at ?? event.createdAt),
        actor: event.actor,
        kind: 'message',
        // The prefix the agent wrote, exactly — never a rebuilt body.
        text: summary === null ? said : said.slice(0, summary.cut).trimEnd(),
        status: 'complete',
        ...(summary === null ? {} : { summary: summary.items, fullText: said }),
      }
      if (existing === -1) view.messages.push(message)
      else view.messages[existing] = message
      moveChangesBelow(view, event.actor)
      return
    }

    /*
     * What the turn actually wrote, as a card that grows.
     *
     * Merged into an open row rather than pushed each time, the way
     * `tool.started` merges by ref — a turn that edits four files is one card,
     * not four. The row's key lives in `view.openChanges`, which is what lets
     * this survive the pushes arriving in separate `reduceEvents` calls.
     *
     * `file.change.proposed` is deliberately not handled: it fires when the
     * operation *starts*, so a declined or failed patch would draw a row saying
     * the file changed.
     */
    case 'file.change.completed': {
      if (p['outcome'] !== 'applied') return
      const files = readChangedFiles(p['files'])
      if (files.length === 0) return

      openChanges(view, event, files)
      return
    }

    case 'command.started':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: event.actor,
        kind: 'command',
        text: `$ ${(Array.isArray(p['command']) ? p['command'] : []).join(' ')}`,
        status: 'complete',
      })
      return

    /*
     * Merged by ref rather than appended.
     *
     * A subagent announces itself twice — once as the `Task` tool call the
     * model made, then again by name when the provider starts it — and the
     * second one knows more. Keyed on the call's id, the later event refines
     * the row that is already on screen instead of stacking a second one under
     * it.
     */
    case 'tool.started': {
      const ref = str('itemRef')
      if (ref === '') return
      const at = view.messages.findIndex((m) => m.kind === 'tool' && m.toolRef === ref)
      const prev = at === -1 ? undefined : view.messages[at]
      const parent = str('parentRef')
      // An empty detail on the refining event must not erase the subject the
      // first one carried.
      const detail = str('detail') === '' ? prev?.detail : str('detail')
      // Same rule as `detail`: a refining event that names no file must not
      // erase the one the first event carried.
      const path = str('path') === '' ? prev?.path : str('path')
      const message: TranscriptMessage = {
        key: prev?.key ?? event.id,
        eventId: prev?.eventId ?? event.id,
        // The row's own time survives the refining event, like its key does.
        at: prev?.at ?? event.createdAt,
        actor: event.actor,
        kind: 'tool',
        text: str('name'),
        status: 'complete',
        toolRef: ref,
        toolStatus: prev?.toolStatus ?? 'running',
        ...(parent === '' ? {} : { parentRef: parent }),
        ...(detail === undefined || detail === '' ? {} : { detail }),
        ...(path === undefined || path === '' ? {} : { path }),
        ...(prev?.activityKey === undefined ? {} : { activityKey: prev.activityKey }),
      }
      if (prev === undefined) view.messages.push(message)
      else view.messages[at] = message
      return
    }

    case 'tool.progress': {
      const at = view.messages.findIndex((m) => m.kind === 'tool' && m.toolRef === str('itemRef'))
      const prev = at === -1 ? undefined : view.messages[at]
      // Progress for a call we never saw start is not worth inventing a row for.
      if (prev === undefined) return
      const note = str('note')
      if (note === '') return
      view.messages[at] = { ...prev, detail: note }
      return
    }

    case 'tool.completed': {
      const at = view.messages.findIndex((m) => m.kind === 'tool' && m.toolRef === str('itemRef'))
      const prev = at === -1 ? undefined : view.messages[at]
      if (prev === undefined) return
      /*
       * The summary only fills a subject that is still empty.
       *
       * For a subagent it is the whole point; for a `Read` it is the first line
       * of the file, which says less than the path already shown. Preferring
       * what is there keeps the row identifying.
       */
      const summary = str('summary')
      // Carried whole for the row's own diff — rendering it is the component's
      // job, and `ToolPatch` parses it there.
      const patch = str('patch')
      const omitted = num('omittedLines')
      view.messages[at] = {
        ...prev,
        toolStatus: str('status') === 'error' ? 'error' : 'ok',
        ...(prev.detail === undefined && summary !== '' ? { detail: summary } : {}),
        ...(patch === '' ? {} : { patch }),
        ...(omitted > 0 ? { omittedLines: omitted } : {}),
      }
      /*
       * The other half of the `Changes` card, and the asymmetry is the
       * providers', not ours.
       *
       * Codex reports a file change as its own item, which arrives as
       * `file.change.completed` already counted. Claude has no such event at
       * all — an edit is a *tool result*, and the only record of what it did is
       * the patch on it. So the card is fed from both, and this end has to
       * count.
       *
       * `parseDiff` is pure, so folding it in here keeps the reducer a pure
       * fold; what it must not do is parse for *rendering*, which stays in the
       * component. A patch is parsed once, when its event arrives.
       */
      if (str('status') !== 'error' && patch !== '') foldPatch(view, event, patch)
      return
    }

    case 'turn.started':
      // Tracked per agent: in a shared conversation one can be thinking while
      // another is idle, and a single boolean would flatten that away.
      if (!view.working.includes(event.actor)) view.working.push(event.actor)
      view.workingSince[event.actor] = event.createdAt
      return

    case 'turn.completed':
      view.working = view.working.filter((a) => a !== event.actor)
      view.workingSince = Object.fromEntries(
        Object.entries(view.workingSince).filter(([actor]) => actor !== event.actor)
      )
      // Before the key is dropped, and before an interruption notice is pushed
      // below: this is the only moment the last reply is known to be the last.
      liftChangesAboveFinal(view, event.actor)
      // The turn's card is finished. The next turn opens its own rather than
      // growing this one, which is what makes a card mean "this turn".
      if (isAgent(event.actor)) view.openChanges[event.actor] = null
      if (p['status'] === 'interrupted') {
        view.messages.push({
          key: event.id,
          eventId: event.id,
          at: event.createdAt,
          actor: 'system',
          kind: 'notice',
          text: p['userInitiated'] === true ? 'Stopped.' : 'Interrupted.',
          status: 'complete',
        })
      }
      return

    /*
     * A question an agent is blocked on, held until somebody answers it.
     *
     * Never auto-answered anywhere in the stack: a permission profile can hold
     * an opinion about whether an action is allowed, but not about what you
     * want. So unlike an approval there is no rule that can clear this — only a
     * person, or the deadline.
     */
    case 'userinput.requested': {
      const asked = questionFields(p['request'])
      if (asked.length === 0) return
      view.questions.push({
        userInputId: str('userInputId'),
        eventId: event.id,
        agentId: event.actor,
        questions: asked,
        expiresAt: num('expiresAt'),
        ...waitProvenance(p['mode'], p['requestId']),
      })
      return
    }

    case 'userinput.answered': {
      const id = str('userInputId')
      view.questions = view.questions.filter((q) => q.userInputId !== id)

      /*
       * An unanswered question leaves a line, an answered one does not.
       *
       * Answering is visible already — you did it, and the agent's next words
       * are the result. A question that ran out its deadline is the opposite:
       * the agent was told nothing was chosen and carried on, and without this
       * the only trace is a reply that quietly assumed something. That silence
       * is precisely how a whole missing question UI went unnoticed.
       */
      const outcome = str('outcome')
      if (outcome === 'answered') return
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text:
          outcome === 'timeout'
            ? 'A question went unanswered in time.'
            : 'A question was dismissed.',
        status: 'complete',
      })
      return
    }

    case 'approval.requested':
      view.approvals.push({
        approvalId: str('approvalId'),
        agentId: event.actor,
        kind: str('kind'),
        summary: summarize(p),
        ...editorEditFields(p),
        ...fileChangePath(p),
        detail: detailOf(p),
        expiresAt: typeof p['expiresAt'] === 'number' ? p['expiresAt'] : 0,
        ...waitProvenance(p['mode'], p['requestId']),
      })
      return

    /*
     * The agent stopped waiting, so the card goes.
     *
     * Nothing else clears it: `ApprovalQueue.withdraw` deletes the pending entry
     * without resolving it, so no `approval.decided` follows. Without this the
     * card sits there asking about work nobody is doing — which is the whole
     * reason the event exists.
     */
    case 'approval.withdrawn': {
      const withdrawn = str('approvalId')
      view.approvals = view.approvals.filter((a) => a.approvalId !== withdrawn)
      return
    }

    case 'approval.decided': {
      const id = str('approvalId')
      const asked = view.approvals.find((a) => a.approvalId === id)
      view.approvals = view.approvals.filter((a) => a.approvalId !== id)

      /*
       * An auto-decision always leaves a line in the transcript. A policy that
       * works silently is indistinguishable from no policy — the user must be
       * able to see what was decided for them, and which rule did it (§4.4).
       *
       * Deliberately not conditioned on whether a card was showing: the request
       * is logged before policy evaluates, so an auto-decided approval *does*
       * briefly appear pending. Skipping the notice in that case made every
       * automatic decision invisible, which a live run caught.
       */
      if (str('decidedBy') !== 'user') {
        const rule = str('policyRuleId')
        const outcome = str('outcome')
        const routineBy = outcome === 'allow' ? asked?.agentId : undefined
        view.messages.push({
          key: event.id,
          eventId: event.id,
          at: event.createdAt,
          actor: routineBy ?? 'system',
          kind: 'notice',
          text:
            outcome === 'timeout'
              ? 'Denied — nobody answered in time.'
              : `${outcome === 'allow' ? 'Allowed' : 'Denied'} automatically${rule === '' ? '' : ` · ${rule}`}`,
          status: 'complete',
          ...(routineBy === undefined ? {} : { noticeSource: 'policy', level: 'info' as const }),
        })
      }
      return
    }

    /*
     * Widening what agents may do belongs in the transcript, above the actions
     * it permitted. A permission change that left no mark would make the log an
     * incomplete account of why something was allowed.
     */
    case 'session.ended': {
      /*
       * Closed by the payload's `agentId`, never by the event's actor.
       *
       * A session ending is appended as `actor: 'system'` — `reconcileOrphaned
       * Sessions` does exactly that after a crash — so clearing by actor would
       * clear an entry under `system` that never existed and leave the agent's
       * card open, growing into whatever the next session does.
       */
      const ended = str('agentId')
      if (isAgent(ended)) view.openChanges[ended] = null
      view.working = view.working.filter((actor) => actor !== ended)
      view.workingSince = Object.fromEntries(
        Object.entries(view.workingSince).filter(([actor]) => actor !== ended)
      )
      if (str('reason') === 'shutdown') return
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: `${str('agentId')} left`,
        status: 'complete',
      })
      return
    }

    case 'project.changed':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: `Project directory: ${str('cwd')}`,
        status: 'complete',
      })
      return

    /*
     * A hand edit belongs in the transcript, not only in catch-up.
     *
     * The agents are told through `catchup.ts`; this is so the *person*
     * scrolling back can see why an agent suddenly re-read a file, and why its
     * next patch looks different from the one before. Otherwise the
     * conversation has a cause with no visible event.
     *
     * A notice rather than a message: it is something that happened, not
     * something that was said, and filing it as speech would put words in the
     * user's mouth in their own transcript — the argument `sendUserMessage`
     * already makes about what gets logged.
     */
    case 'file.edited.byUser':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'user',
        kind: 'notice',
        text: `edited ${str('path')}`,
        status: 'complete',
      })
      return

    /*
     * The line above which the agent no longer remembers verbatim.
     *
     * Everything before this stays on screen and still reads as shared history,
     * but the agent replaced it with a summary of itself to fit the context
     * window. Saying so is the whole point: a message you can still scroll to
     * is not necessarily one it can still recall, and without this marker there
     * is nothing to tell you which is which.
     */
    case 'context.compacted':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: 'Context compacted — the agent kept a summary of everything above.',
        status: 'complete',
      })
      return

    case 'policy.changed':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: `Permissions changed: ${str('previousProfileId')} → ${str('profileId')}`,
        status: 'complete',
      })
      return

    /*
     * What it cost, accumulated rather than shown per turn.
     *
     * Agents report usage at the end of each turn; the interesting number is the
     * running total for the conversation, which is the one that decides whether
     * to keep going. Cost stays null until an agent actually reports a price —
     * Codex does not always — because a zero would be a claim we cannot make.
     */
    case 'usage.updated': {
      /*
       * Each agent reports its own running total, so the latest wins per agent
       * and the conversation is their sum. Adding every report up would count
       * the same tokens again each time one arrived.
       */
      view.usageByActor = {
        ...view.usageByActor,
        [event.actor]: {
          inputTokens: num('inputTokens'),
          outputTokens: num('outputTokens'),
          costUsd: typeof p['costUsd'] === 'number' ? p['costUsd'] : null,
        },
      }

      const totals = Object.values(view.usageByActor)
      const priced = totals.filter((t) => t.costUsd !== null)
      view.spend = {
        inputTokens: totals.reduce((sum, t) => sum + t.inputTokens, 0),
        outputTokens: totals.reduce((sum, t) => sum + t.outputTokens, 0),
        costUsd: priced.length === 0 ? null : priced.reduce((sum, t) => sum + (t.costUsd ?? 0), 0),
      }
      return
    }

    case 'error.raised':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: str('message'),
        status: 'complete',
      })
      return

    /*
     * Attributed to the agent whose turn it happened in, not to 'system'.
     *
     * A hook that fired while Claude was working is part of reading what Claude
     * did; filing it under a neutral actor separates it from the command it
     * gated, which is the one thing a reader needs it next to.
     */
    case 'notice.raised': {
      const raw = str('level')
      const level = raw === 'warn' || raw === 'error' ? raw : 'info'
      const source = str('source')
      const detail = str('detail')
      const omitted = num('detailOmittedBytes')
      const code = str('code')
      const text = str('text')
      if (isAgent(event.actor) && raw === 'info' && code === '') {
        if (
          source === 'hook' &&
          (text === 'SessionStart' ||
            text.startsWith('SessionStart:') ||
            text.endsWith(' · SessionStart'))
        )
          return
        if (
          source === 'system' &&
          (text === 'tool_progress' ||
            text === 'commands_changed' ||
            text === 'dev_intent' ||
            text === 'vcs_state_changed') &&
          detail === '' &&
          omitted === 0
        )
          return
      }
      const once =
        isAgent(event.actor) &&
        raw === 'info' &&
        source === 'system' &&
        code === 'projectToolsUnconfirmed' &&
        text === '' &&
        detail === '' &&
        omitted === 0
      const key = once ? `notice:${event.actor}:${code}` : event.id
      if (once && view.messages.some((message) => message.key === key)) return
      const line = {
        text,
        ...(code === '' ? {} : { noticeCode: code }),
        ...(detail === '' ? {} : { detail }),
        ...(omitted === 0 ? {} : { detailOmittedBytes: omitted }),
      }

      /*
       * A run of talkative hooks becomes one row.
       *
       * Consecutive rather than "all of this turn's", because the run *is* the
       * tool call: the hooks for one call arrive together, and the next thing
       * logged is the command they gated. Anything at all between them breaks
       * the group, which is what keeps a hook from folding into one that fired
       * before something else happened.
       */
      const previous = view.messages[view.messages.length - 1]
      if (
        source === 'hook' &&
        level === 'info' &&
        previous?.kind === 'notice' &&
        previous.noticeSource === 'hook' &&
        previous.level === 'info' &&
        previous.actor === event.actor
      ) {
        view.messages[view.messages.length - 1] = {
          ...previous,
          folded: [
            ...(previous.folded ?? [
              {
                text: previous.text,
                ...(previous.detail === undefined ? {} : { detail: previous.detail }),
                ...(previous.detailOmittedBytes === undefined
                  ? {}
                  : { detailOmittedBytes: previous.detailOmittedBytes }),
              },
            ]),
            line,
          ],
        }
        return
      }

      view.messages.push({
        key,
        eventId: event.id,
        at: event.createdAt,
        actor: event.actor,
        kind: 'notice',
        ...line,
        status: 'complete',
        noticeSource: source,
        level,
      })
      return
    }

    /*
     * A handoff is shown as its own entry rather than as a user message. It is
     * the moment context crosses between two agents that otherwise cannot see
     * each other, and the transcript should make that visible (plan §4.5).
     */
    case 'handoff.created':
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: str('from') as TranscriptEvent['actor'],
        kind: 'handoff',
        handoffTo: str('to') as TranscriptEvent['actor'],
        text: str('brief'),
        status: 'complete',
      })
      return

    case 'assignment.bound': {
      const taskId = str('taskId')
      if (taskId !== '') view.assignment = { ...view.assignment, boundTaskId: taskId }
      return
    }

    case 'aside.promoted':
      /*
       * Said in the transcript, because the room's rules changed here.
       *
       * Everything above this line was answered by a fork that could only look;
       * everything below it can act, under a profile someone chose. A reader
       * scrolling back through one continuous log would otherwise have no way to
       * see where that happened.
       */
      view.messages.push({
        key: event.id,
        eventId: event.id,
        at: event.createdAt,
        actor: 'system',
        kind: 'notice',
        text: 'Opened as a conversation. It can now act, with your approval.',
        status: 'complete',
      })
      return

    default:
      return
  }
}

export function workLane(agentId: string): string {
  return `work:${agentId}`
}

export function operationKey(lane: string, itemRef: string): string {
  return `${lane}|${itemRef}`
}

export function laneOfOperation(operation: Pick<LiveOperation, 'agentId' | 'requestId'>): string {
  return operation.requestId ?? workLane(operation.agentId)
}

const HANDOFF_OUTCOMES: readonly HandoffOutcome[] = [
  'submitted',
  'failed',
  'cancelled',
  'unavailable',
]

function waitProvenance(mode: unknown, requestId: unknown): { mode?: 'chat'; requestId?: string } {
  return {
    ...(mode === 'discussion' ? { mode: 'chat' as const } : {}),
    ...(typeof requestId === 'string' && requestId !== '' ? { requestId } : {}),
  }
}

function liveLane(view: Mutable, event: TranscriptEvent): string | null {
  const p = event.payload
  const itemRef = typeof p['itemRef'] === 'string' ? p['itemRef'] : ''
  const requestId = typeof p['requestId'] === 'string' ? p['requestId'] : ''
  if (event.type === 'reply.status') {
    return view.replies[requestId] === undefined ? null : requestId
  }
  if (p['mode'] === 'discussion' || itemRef.startsWith(DISCUSSION_REPLY_PREFIX)) {
    if (requestId !== '') return view.replies[requestId] === undefined ? null : requestId
    if (itemRef === '') return null
    return Object.keys(view.replies).find((id) => itemRef.startsWith(`${id}:`)) ?? null
  }
  if (itemRef.startsWith(LIVE_REPLY_PREFIX)) return null
  return isAgentId(event.actor) && view.turns[event.actor] !== undefined
    ? workLane(event.actor)
    : null
}

function touch(view: Mutable, lane: string, at: number): void {
  view.evidenceAt[lane] = Math.max(view.evidenceAt[lane] ?? 0, at)
}

function dropLane(view: Mutable, lane: string): void {
  view.operations = Object.fromEntries(
    Object.entries(view.operations).filter(([, operation]) => laneOfOperation(operation) !== lane)
  )
  view.evidenceAt = Object.fromEntries(
    Object.entries(view.evidenceAt).filter(([key]) => key !== lane)
  )
}

function closeTurn(view: Mutable, agentId: string): void {
  dropLane(view, workLane(agentId))
  view.turns = Object.fromEntries(Object.entries(view.turns).filter(([agent]) => agent !== agentId))
}

function foldHandoff(view: Mutable, event: TranscriptEvent): void {
  const p = event.payload
  const handoffId = typeof p['handoffId'] === 'string' ? p['handoffId'] : ''
  const from = p['from']
  const to = p['to']
  if (handoffId === '' || !isAgentId(from) || !isAgentId(to)) return
  const previous = view.handoffs[handoffId]
  const sourceEventIds = Array.isArray(p['sourceEventIds'])
    ? p['sourceEventIds'].filter((id): id is string => typeof id === 'string')
    : []
  if (event.type === 'handoff.created') {
    view.handoffs[handoffId] = {
      handoffId,
      from,
      to,
      sourceEventIds,
      createdAt: event.createdAt,
      outcome: previous?.outcome ?? null,
      outcomeAt: previous?.outcomeAt ?? null,
    }
    return
  }
  const outcome = HANDOFF_OUTCOMES.find((value) => value === p['outcome'])
  if (outcome === undefined || (previous !== undefined && previous.outcome !== null)) return
  view.handoffs[handoffId] = {
    handoffId,
    from: previous?.from ?? from,
    to: previous?.to ?? to,
    sourceEventIds: previous?.sourceEventIds ?? sourceEventIds,
    createdAt: previous?.createdAt ?? null,
    outcome,
    outcomeAt: event.createdAt,
  }
}

function foldLive(view: Mutable, event: TranscriptEvent): void {
  const p = event.payload
  switch (event.type) {
    case 'turn.started':
      if (!isAgentId(event.actor)) return
      closeTurn(view, event.actor)
      view.turns[event.actor] = { generation: event.seq, startedAt: event.createdAt }
      touch(view, workLane(event.actor), event.createdAt)
      return
    case 'turn.completed':
      closeTurn(view, event.actor)
      return
    case 'session.started':
    case 'session.ended': {
      const agentId = p['agentId']
      if (typeof agentId !== 'string' || agentId === '') return
      closeTurn(view, agentId)
      view.working = view.working.filter((actor) => actor !== agentId)
      view.workingSince = Object.fromEntries(
        Object.entries(view.workingSince).filter(([actor]) => actor !== agentId)
      )
      return
    }
    case 'reply.status': {
      const requestId = typeof p['requestId'] === 'string' ? p['requestId'] : ''
      if (view.replies[requestId] === undefined) dropLane(view, requestId)
      else touch(view, requestId, event.createdAt)
      return
    }
    case 'handoff.created':
    case 'handoff.outcome':
      foldHandoff(view, event)
      return
    case 'user.message':
      if (p['mode'] !== 'discussion' && p['live'] !== true) view.handoffs = {}
      return
    default:
      break
  }

  const lane = liveLane(view, event)
  if (lane === null) return
  touch(view, lane, event.createdAt)
  const itemRef = typeof p['itemRef'] === 'string' ? p['itemRef'] : ''
  if (itemRef === '' || !isAgentId(event.actor)) return
  const key = operationKey(lane, itemRef)
  if (event.type === 'tool.completed' || event.type === 'command.completed') {
    view.operations = Object.fromEntries(
      Object.entries(view.operations).filter(([candidate]) => candidate !== key)
    )
    return
  }
  const nested = typeof p['parentRef'] === 'string' && p['parentRef'] !== ''
  if (event.type !== 'command.started' && (event.type !== 'tool.started' || nested)) return
  const requestId = lane === workLane(event.actor) ? null : lane
  const generation = requestId === null ? (view.turns[event.actor]?.generation ?? 0) : 0
  if (event.type === 'command.started') {
    const command = Array.isArray(p['command']) ? p['command'] : []
    view.operations[key] = {
      agentId: event.actor,
      requestId,
      generation,
      itemRef,
      kind: 'command',
      name: command.filter((part): part is string => typeof part === 'string').join(' '),
      detail: null,
      startedAt: event.createdAt,
    }
    return
  }
  const previous = view.operations[key]
  const detail = typeof p['detail'] === 'string' && p['detail'] !== '' ? p['detail'] : null
  view.operations[key] = {
    agentId: event.actor,
    requestId,
    generation,
    itemRef,
    kind: 'tool',
    name: typeof p['name'] === 'string' ? p['name'] : '',
    detail: detail ?? previous?.detail ?? null,
    startedAt: previous?.startedAt ?? event.createdAt,
  }
}

/**
 * One block of thinking, however many items the provider split it into.
 *
 * Reasoning used to be keyed by `itemRef`, so a model that emitted its thinking
 * as several items produced several entries — several dots on the rail, several
 * "Show thinking" toggles, and the reply pushed further down each time. The
 * provider's item boundaries are an implementation detail of how it streams;
 * they are not something the reader asked to see.
 *
 * A run ends when anything else is said. Thinking, then a reply, then more
 * thinking is genuinely two blocks, and joining those would misrepresent the
 * order the agent worked in.
 */
function appendReasoning(view: Mutable, event: TranscriptEvent, text: string): void {
  const last = view.messages.at(-1)
  if (last?.kind === 'reasoning' && last.actor === event.actor) {
    view.messages[view.messages.length - 1] = { ...last, text: last.text + text }
    return
  }
  view.messages.push({
    // Keyed by the event that opened the run, so the block keeps its identity as
    // more of it arrives.
    key: `reasoning:${event.id}`,
    eventId: event.id,
    at: event.createdAt,
    actor: event.actor,
    kind: 'reasoning',
    text,
    status: 'streaming',
  })
}

/**
 * True when this row carries on from the one above it, under the same speaker.
 *
 * Derived from the pair rather than stored on either, exactly like
 * `answersThinking` — whether a row repeats its header is a fact about what
 * precedes it.
 *
 * Only steps group. A message keeps its avatar, name and time however many rows
 * come before it: that treatment *is* the message row, and the time is the one
 * thing in it that cannot be recovered from the row above. A command, tool call
 * or notice under the same agent is that agent still working, and eleven rows
 * each saying "Claude" say nothing eleven times.
 */
export function groupedWith(
  previous: TranscriptMessage | undefined,
  current: TranscriptMessage
): boolean {
  if (previous === undefined) return false
  if (current.kind === 'message' || current.kind === 'handoff') return false
  return previous.actor === current.actor
}

export type TranscriptRow =
  | { readonly kind: 'entry'; readonly message: TranscriptMessage; readonly index: number }
  | {
      readonly kind: 'activity'
      readonly key: string
      readonly actor: TranscriptEvent['actor']
      readonly start: number
      readonly steps: readonly TranscriptMessage[]
      readonly calls: number
      readonly failed: number
      readonly latest: TranscriptMessage | undefined
    }

function isActivityStep(message: TranscriptMessage): boolean {
  if (message.actor === 'user' || message.actor === 'system') return false
  if (message.kind === 'command' || message.kind === 'tool') return true
  if (message.kind === 'reasoning') return true
  return (
    message.kind === 'notice' &&
    message.level === 'info' &&
    (message.noticeSource === 'hook' || message.noticeSource === 'policy')
  )
}

export function transcriptRows(messages: readonly TranscriptMessage[]): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let index = 0
  while (index < messages.length) {
    const first = messages[index]
    if (first === undefined) break
    if (!isActivityStep(first)) {
      rows.push({ kind: 'entry', message: first, index })
      index += 1
      continue
    }
    const steps: TranscriptMessage[] = []
    let calls = 0
    let failed = 0
    let latest: TranscriptMessage | undefined
    for (let at = index; at < messages.length; at += 1) {
      const step = messages[at]
      if (step?.actor !== first.actor || !isActivityStep(step)) break
      steps.push(step)
      if (step.kind === 'command' || step.kind === 'tool') {
        calls += 1
        latest = step
        if (step.toolStatus === 'error') failed += 1
      }
    }
    rows.push({
      kind: 'activity',
      key: `activity:${first.activityKey ?? first.key}`,
      actor: first.actor,
      start: index,
      steps,
      calls,
      failed,
      latest,
    })
    index += steps.length
  }
  return rows
}

/**
 * True when this message is the reply a block of thinking led to.
 *
 * Derived from where a message sits rather than stored on it: the answer is only
 * distinguishable *because* thinking precedes it, so it is a fact about the pair
 * and not about either one. When no reasoning arrives — which is every turn both
 * CLIs currently produce — nothing is marked, which is the right answer rather
 * than a degraded one.
 */
export function answersThinking(
  previous: TranscriptMessage | undefined,
  current: TranscriptMessage
): boolean {
  if (current.kind !== 'message') return false
  if (current.actor === 'user' || current.actor === 'system') return false
  return previous?.kind === 'reasoning' && previous.actor === current.actor
}

export function finalAnswerKey(view: TranscriptView): string | null {
  const trigger = view.busy
    ? view.messages.findLastIndex(
        (m) =>
          (m.actor === 'user' && m.kind === 'message' && !isLiveInteraction(m.key)) ||
          m.kind === 'handoff'
      )
    : view.messages.length
  if (trigger === -1) return null
  const answer = view.messages.findLast(
    (m, index) =>
      index < trigger &&
      isAgentId(m.actor) &&
      m.kind === 'message' &&
      m.status === 'complete' &&
      !isLiveReply(m.key)
  )
  return answer?.key ?? null
}

/**
 * Reads the files off a `file.change.completed` payload.
 *
 * Defensive for the reason every payload read in this file is: this comes off
 * disk, and a log written by an older build must produce a card with a row
 * missing rather than a renderer that throws.
 */
/**
 * A tool's patch, folded into the turn's `Changes` card.
 *
 * Only for a provider that reports edits as tool results rather than as file
 * changes — in practice Claude. A file it created carries `new file mode`, which
 * is what lets `parseDiff` letter it `A` instead of `M`.
 */
function foldPatch(view: Mutable, event: TranscriptEvent, patch: string): void {
  if (!isAgent(event.actor)) return
  const parsed = parseDiff(patch)
  const files = parsed.map((file): ChangedFile => ({
    path: file.path,
    ...(file.status === 'renamed' ? { oldPath: file.oldPath } : {}),
    change: file.status,
    added: file.added,
    removed: file.removed,
    /*
     * The whole tool patch is this file's diff — `readPatch` builds one from a
     * single `filePath`, so a Claude edit is always one file. Claimed only
     * when there is exactly one, because a patch covering two would otherwise
     * be handed to both rows.
     */
    ...(parsed.length === 1 ? { patch } : {}),
  }))
  if (files.length === 0) return
  openChanges(view, event, files)
}

/** Adds files to the actor's open card, or opens one. */
function openChanges(view: Mutable, event: TranscriptEvent, files: readonly ChangedFile[]): void {
  if (!isAgent(event.actor)) return
  const open = view.openChanges[event.actor]
  const at = open === null ? -1 : view.messages.findIndex((m) => m.key === open)
  const prev = at === -1 ? undefined : view.messages[at]

  if (prev === undefined) {
    const key = `changes:${event.id}`
    view.openChanges[event.actor] = key
    view.messages.push({
      key,
      eventId: event.id,
      at: event.createdAt,
      actor: event.actor,
      kind: 'changes',
      text: '',
      status: 'complete',
      changes: [...files],
    })
    return
  }
  view.messages[at] = { ...prev, changes: mergeChanges(prev.changes ?? [], files) }
}

/** Only an agent writes files, so only an agent can have a card open. */
function isAgent(actor: string): actor is AgentId {
  return isAgentId(actor)
}

function readChangedFiles(value: unknown): ChangedFile[] {
  if (!Array.isArray(value)) return []
  const files: ChangedFile[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const file = entry as Record<string, unknown>
    const path = typeof file['path'] === 'string' ? file['path'] : ''
    if (path === '') continue
    const change = file['change']
    const omitted = file['omittedLines']
    files.push({
      path,
      ...(typeof file['oldPath'] === 'string' ? { oldPath: file['oldPath'] } : {}),
      change:
        change === 'added' || change === 'removed' || change === 'renamed' ? change : 'modified',
      added: typeof file['added'] === 'number' ? file['added'] : 0,
      removed: typeof file['removed'] === 'number' ? file['removed'] : 0,
      ...(typeof file['patch'] === 'string' && file['patch'] !== ''
        ? { patch: file['patch'] }
        : {}),
      ...(typeof omitted === 'number' && omitted > 0 ? { omittedLines: omitted } : {}),
    })
  }
  return files
}

/**
 * Folds a turn's later edits into the card already on screen.
 *
 * Summed per path, so a file edited three times is one row carrying the total.
 * That total is **what the turn wrote**, not the net result — a line added and
 * then taken out again counts on both sides, and the card says as much rather
 * than claiming to be `git diff --numstat`.
 *
 * A later `change` wins: a file created and then edited in one turn is still a
 * file that was created, but a file edited and then *renamed* should read as the
 * rename, and taking the last one said is the only rule that gets both right
 * without inventing a precedence table.
 */
function mergeChanges(
  existing: readonly ChangedFile[],
  arriving: readonly ChangedFile[]
): ChangedFile[] {
  const merged = [...existing]
  for (const file of arriving) {
    const at = merged.findIndex((m) => m.path === file.path || m.path === file.oldPath)
    const prev = at === -1 ? undefined : merged[at]
    if (prev === undefined) {
      merged.push(file)
      continue
    }
    merged[at] = {
      ...prev,
      path: file.path,
      ...(file.oldPath === undefined ? {} : { oldPath: prev.oldPath ?? file.oldPath }),
      change: file.change,
      added: prev.added + file.added,
      removed: prev.removed + file.removed,
      /*
       * The latest diff for the file, not the sum of them.
       *
       * The counts are what the turn *wrote* and add up; a patch does not — two
       * hunks from two edits stitched together would describe a file that never
       * existed. Showing the most recent one is the honest single answer, and
       * the counts beside it still say the whole turn.
       */
      ...(file.patch === undefined ? {} : { patch: file.patch }),
      ...(file.omittedLines === undefined ? {} : { omittedLines: file.omittedLines }),
    }
  }
  return merged
}

/**
 * Puts the open `Changes` card under the reply it belongs to.
 *
 * An agent usually edits *before* it narrates, so a card that stayed where its
 * first file landed would sit above the words explaining it — the reverse of the
 * approved composition. Moving it on completion keeps the row's identity (it is
 * still merged into as more files land) and is driven entirely by logged events,
 * so a replay produces the same order.
 *
 * This cannot know whether the reply it is moving under is the *last* one, so it
 * moves under every one and `liftChangesAboveFinal` undoes the final hop when the
 * turn ends. See there for why the last reply is the exception.
 */
function moveChangesBelow(view: Mutable, actor: TranscriptEvent['actor']): void {
  if (!isAgent(actor)) return
  const key = view.openChanges[actor]
  if (key === null) return
  const at = view.messages.findIndex((m) => m.key === key)
  if (at === -1 || at === view.messages.length - 1) return
  const [card] = view.messages.splice(at, 1)
  if (card !== undefined) view.messages.push(card)
}

/**
 * The last reply is the one the card does not go under.
 *
 * `moveChangesBelow` puts the card beneath each reply as it completes, which is
 * right for narration mid-turn — the card is evidence and evidence reads under
 * the claim. It is wrong for the *final* reply, and that only became visible
 * once the answer was given a brightness of its own: a receipt printed after the
 * conclusion means the conclusion is not the last thing in the turn, which is
 * the whole property `data-final` exists to assert.
 *
 * So the last hop is undone here rather than prevented there. Prevention is not
 * available: `agent.message.completed` cannot know whether another reply is
 * coming, and guessing from a timer would make the order depend on how fast the
 * provider was. `turn.completed` is the first moment "final" is a fact.
 *
 * Only when the card actually trails, and only over an agent's own message — a
 * notice or a tool row after it means something else happened last and the card
 * is already where it belongs.
 */
function liftChangesAboveFinal(view: Mutable, actor: TranscriptEvent['actor']): void {
  if (!isAgent(actor)) return
  const key = view.openChanges[actor]
  if (key === null) return
  const last = view.messages.length - 1
  if (last < 1 || view.messages[last]?.key !== key) return
  const above = view.messages[last - 1]
  if (above?.kind !== 'message' || !isAgent(above.actor)) return
  const [card] = view.messages.splice(last, 1)
  if (card !== undefined) view.messages.splice(last - 1, 0, card)
}

function appendStreamed(
  view: Mutable,
  event: TranscriptEvent,
  kind: TranscriptMessage['kind'],
  key: string,
  text: string
): void {
  const index = view.messages.findIndex((m) => m.key === key)
  if (index === -1) {
    view.messages.push({
      key,
      eventId: event.id,
      // Set once, when the row is opened: every later delta spreads over this.
      at: event.createdAt,
      actor: event.actor,
      kind,
      text,
      status: 'streaming',
    })
    return
  }
  const previous = view.messages[index]
  if (previous === undefined) return
  // A completed message is authoritative; a late delta must not append to it.
  if (previous.status === 'complete') return
  view.messages[index] = { ...previous, text: previous.text + text }
}

/** The diff or arguments behind an approval, shown under the summary line. */
/**
 * The extra fields an `editorEdit` approval shows, read defensively.
 *
 * Read off the logged event rather than imported from the protocol, which is
 * this file's standing rule: the renderer only ever sees a logged event, and a
 * replayed log from an older build must not be able to break the UI by lacking
 * a field a newer type promises. Anything missing simply does not render.
 */
/**
 * The one file a `fileChange` is about, for the card's own sentence.
 *
 * Read from the request rather than parsed back out of `summary`: the summary is
 * a display string that has been reordered once already, and a heading that says
 * which file must not be one edit away from saying the wrong one.
 *
 * Absent when the request names no file or more than one — the ask card's
 * wording is singular, and a plural case falls back to the generic heading
 * rather than naming the first of several.
 */
function fileChangePath(payload: Record<string, unknown>): { path?: string } {
  if (payload['kind'] !== 'fileChange') return {}
  const request = payload['request']
  if (typeof request !== 'object' || request === null) return {}
  const files = (request as Record<string, unknown>)['files']
  if (!Array.isArray(files) || files.length !== 1) return {}
  const first: unknown = files[0]
  if (typeof first !== 'object' || first === null) return {}
  const path = (first as Record<string, unknown>)['path']
  if (typeof path !== 'string' || path === '') return {}
  /*
   * The tail, because Claude sends an absolute path.
   *
   * The heading is a sentence — "Make this edit to X?" — and an absolute path
   * turns it into two lines of shouting directory names, which is what it did on
   * screen. The project root is not known here and does not need to be: the file
   * name is what identifies the file in a question about one edit, and the whole
   * path is a click away in the editor.
   */
  const tail = path.split(/[/\\]/).pop()
  return tail === undefined || tail === '' ? { path } : { path: tail }
}

function editorEditFields(payload: Record<string, unknown>): {
  patch?: string
  path?: string
  version?: number
  where?: string
} {
  if (payload['kind'] !== 'editorEdit') return {}
  const request = payload['request']
  if (typeof request !== 'object' || request === null) return {}
  const r = request as Record<string, unknown>
  const range = r['range']
  const where =
    typeof range === 'object' && range !== null
      ? (() => {
          const g = range as Record<string, unknown>
          const a = g['startLine']
          const b = g['endLine']
          if (typeof a !== 'number' || typeof b !== 'number') return undefined
          return a === b ? `line ${String(a)}` : `lines ${String(a)}-${String(b)}`
        })()
      : undefined
  return {
    ...(typeof r['patch'] === 'string' ? { patch: r['patch'] } : {}),
    ...(typeof r['path'] === 'string' ? { path: r['path'] } : {}),
    ...(typeof r['version'] === 'number' ? { version: r['version'] } : {}),
    ...(where === undefined ? {} : { where }),
  }
}

function detailOf(payload: Record<string, unknown>): string | null {
  const request = payload['request']
  if (typeof request !== 'object' || request === null) return null
  const r = request as Record<string, unknown>

  /*
   * Why it is being asked, ahead of what it would do.
   *
   * `blockedPath` is the one thing here that cannot be recovered from anywhere
   * else — a Bash command reaching outside the allowed directories names the
   * path only in the permission request, never in its own arguments.
   */
  const why = [r['description'], r['decisionReason'], r['blockedPath']]
    .filter((line): line is string => typeof line === 'string' && line !== '')
    .join('\n')
  if (why !== '') return why

  if (Array.isArray(r['files'])) {
    const patches = r['files']
      .map((f) =>
        typeof f === 'object' && f !== null ? ((f as { patch?: string }).patch ?? '') : ''
      )
      .filter((patch) => patch !== '')
    return patches.length > 0 ? patches.join('\n') : null
  }
  if (r['input'] !== undefined) return JSON.stringify(r['input'], null, 2)
  return null
}

export function summarize(payload: Record<string, unknown>): string {
  const kind = typeof payload['kind'] === 'string' ? payload['kind'] : 'approval'
  const request = payload['request']
  if (typeof request !== 'object' || request === null) return kind
  const r = request as Record<string, unknown>

  /*
   * The provider's own sentence, when it rendered one.
   *
   * Everything below reconstructs a summary from a tool name and an argument
   * bag, which is guesswork about something the CLI already knows: it says
   * "Claude wants to read foo.txt" and we were saying "Read foo.txt" beside it.
   * Ours stays as the fallback for a provider that offers nothing.
   */
  if (typeof r['title'] === 'string' && r['title'] !== '') return r['title']

  if (Array.isArray(r['command'])) return `$ ${r['command'].join(' ')}`
  if (Array.isArray(r['files'])) {
    const paths = r['files']
      .map((f) =>
        typeof f === 'object' && f !== null ? ((f as { path?: string }).path ?? '') : ''
      )
      .filter(Boolean)
    return `Edit ${paths.join(', ')}`
  }
  /*
   * Kind first, not `toolName` first.
   *
   * A permissionGrant now carries `toolName` too, and the MCP branch used to
   * claim any payload that had one — defaulting the server to "mcp" when it was
   * absent. Left alone, that made every Task approval read "mcp: Task", which
   * is a worse lie than the "permissionGrant" it replaced.
   */
  if (kind === 'mcpToolCall' && typeof r['toolName'] === 'string') {
    const server = typeof r['serverName'] === 'string' ? r['serverName'] : 'mcp'
    return `${server}: ${r['toolName']}`
  }
  if (typeof r['toolName'] === 'string' && r['toolName'] !== '') return r['toolName']
  return kind
}
