import { execFile, spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import {
  ownProcessTree,
  ProcessCleanupError,
  type OwnedProcessTree,
} from '@chorus/shared/process-tree'
import {
  forkSession,
  query,
  renameSession,
  type HookInput,
  type Options,
  type PermissionResult,
  type Query,
} from '@anthropic-ai/claude-agent-sdk'
import { BROWSER_TOOL_IDS, READ_CONSOLE_TOOL, browserMcpServer } from './browser-tool.js'
import { editorMcpServer } from './editor-tool.js'
import { DRIVE_READ_TOOL_IDS, DRIVE_TOOL_IDS, driveMcpServer } from './drive-tool.js'
import { NOTE_TOOL_IDS, READ_NOTE_TOOL, noteMcpServer } from './note-tool.js'
import { REPORT_PROGRESS_TOOL, progressMcpServer } from './progress-tool.js'
import { PROJECT_TOOL_IDS, projectMcpServer } from './project-tool.js'
import { READ_TRANSCRIPT_TOOL, transcriptMcpServer } from './transcript-tool.js'
import type {
  AccountSummary,
  AgentAdapter,
  ModelChoice,
  ProviderPermissionMode,
  McpServerHealth,
  SlashCommandInfo,
  AgentCapabilities,
  AgentEvent,
  AgentInput,
  AgentSession,
  ApprovalDecision,
  CompactionResult,
  EditorEditCapability,
  ForkOpts,
  HealthStatus,
  SessionOpts,
  TranscriptToolState,
  UserInputResponse,
} from '@chorus/agent-protocol'
import { readOnlyDrive } from '@chorus/agent-protocol'
import {
  AsyncQueue,
  newApprovalId,
  newUserInputId,
  type AgentId,
  type ApprovalId,
  type UserInputId,
} from '@chorus/shared'
import {
  codedNotice,
  compactionSignal,
  mapCompactionOutcome,
  mapContextUsage,
  mapPlanUsage,
  mapSdkMessage,
  mapToolPermission,
  mapUserInputRequest,
  opensTurn,
  proposedText,
  reportsPromptOverflow,
  toClaudeUserInputResult,
  trackBashTools,
  trackStreamMessage,
} from './mapping.js'

const run = promisify(execFile)

const VERSION_PROBE_TTL_MS = 30_000

type VersionProbe = { readonly version: string } | { readonly reason: string }

interface VersionProbeEntry {
  readonly key: string
  readonly result: Promise<VersionProbe>
  doneAt: number | null
}

interface CompactionAttempt {
  compacted: boolean
  failure: string | null
  reported: boolean
  readonly finish: (result: CompactionResult) => void
}

/**
 * `AgentAdapter` over `@anthropic-ai/claude-agent-sdk`.
 *
 * Two decisions from plan §2.5 and §2.6 are load-bearing here:
 *
 *  - `pathToClaudeCodeExecutable` points at the user's installed `claude`, and
 *    the SDK's per-platform binary is excluded from the workspace. It unpacks to
 *    ~257 MB and we do not ship it.
 *  - `settingSources` is deliberately **omitted**, so agents inherit the user's
 *    full config and behave exactly as they do in a terminal. The cost is that
 *    inherited MCP servers can take outward-facing actions, which is why
 *    `mcpToolCall` is a first-class approval kind.
 */

/*
 * Two of these described the SDK's abilities rather than the adapter's, which
 * made them claims Chorus could not honour:
 *
 *  - `fork`: true since the phase that implemented `AgentAdapter.fork` — a real
 *    branch via `forkSession` + `persistSession: false`, verified against the
 *    running CLI to leave the original session's context and stored transcript
 *    untouched. It was false while `conversation:restart` was the closest thing
 *    Chorus had, and restarting makes a *new* conversation, which is not a fork.
 *  - `modelSwitchMidSession`: false again, and this one has been both. It was
 *    true while a card carried a per-conversation picker; that picker is gone —
 *    the model is chosen once, in settings, and reaches a session as
 *    `SessionOpts.model` at construction. `setModel` is still implemented, so a
 *    future caller costs nothing, but the flag describes what Chorus does rather
 *    than what the adapter could.
 *
 * Each flips back to true in the phase that gives it an implementation, not
 * before. A capability is a promise to the orchestrator, not a wish.
 */
export const CLAUDE_CAPABILITIES: AgentCapabilities = {
  interrupt: true,
  steer: true,
  fork: true,
  reasoningStream: true,
  planStream: true,
  // Claude has no aggregate turn diff; the workspace service derives one (§4.2).
  aggregateDiff: false,
  modelSwitchMidSession: false,
  sandboxPolicy: 'emulated',
}

/**
 * The environment a gateway recipe owns, and therefore clears before setting.
 *
 * Both halves matter. The exact names are the provider pointers and credentials;
 * the two prefixes cover the model pins and context-window settings a gateway
 * recipe sets, which would otherwise survive from the user's shell and silently
 * contradict the ones being injected.
 *
 * **Exported because applying it is the caller's decision, not this file's.**
 * `childEnv` used to apply it to every injection, which conflated two questions:
 * what an adapter *sets*, and what it must *clear*. They coincide for most of
 * this list and pointedly do not for `ANTHROPIC_API_KEY`, which DeepSeek never
 * sets and must always remove — an inherited one takes precedence over a saved
 * login, so the session would authenticate and bill as the user's own account.
 *
 * An injection that only *adds* something unrelated — a credential for a service
 * the agent calls — must clear nothing, or it would strip the user's own Claude
 * configuration out of the plain `claude` agent.
 */
export function anthropicManagedEnv(key: string): boolean {
  return (
    key === 'ANTHROPIC_API_KEY' ||
    key === 'ANTHROPIC_AUTH_TOKEN' ||
    key === 'ANTHROPIC_BASE_URL' ||
    key === 'ANTHROPIC_MODEL' ||
    key.startsWith('ANTHROPIC_DEFAULT_') ||
    key.startsWith('CLAUDE_CODE_')
  )
}

/** What a resolver hands back: the SDK's path, and a command we can spawn. */
export interface ResolvedExecutable {
  /**
   * For `pathToClaudeCodeExecutable`. Null when the install could not be
   * reduced to something the SDK can run — an unreadable Windows shim — in
   * which case `spawn` raises rather than letting the SDK fail obscurely.
   */
  readonly sdkPath: string | null
  /** For our own version probe: a file plus whatever must precede our args. */
  readonly launch: { readonly file: string; readonly args: readonly string[] }
}

export interface ClaudeAdapterOptions {
  /**
   * Which agent this instance *is*, defaulting to Claude.
   *
   * The class serves more than one: DeepSeek is the same `claude` binary with
   * `ANTHROPIC_BASE_URL` pointed at its Anthropic-compatible endpoint, and the
   * only things that distinguish the two instances are this id and `env`.
   */
  readonly id?: AgentId
  /**
   * Variables to hand the child process, replacing what this adapter controls.
   *
   * **A function, called at every spawn rather than a value read once.** The
   * DeepSeek instance builds its variables from a stored API key, and a key that
   * was captured at construction would be the key the app started with — adding,
   * rotating or removing one would need a restart to take effect.
   *
   * Absent means "inherit ours exactly", which is what Claude wants and what
   * every caller did before this existed. See `childEnv` for why a partial
   * value here would be a bug rather than a convenience.
   *
   * **`inject` and `clear` are one object because they must be answered
   * together.** A caller that injects without saying what to clear is the
   * billing bug in `anthropicManagedEnv` waiting to happen, and a default could
   * not have prevented it: the key that causes it is one DeepSeek never sets, so
   * no rule derived from the injected values can reach it. `clear` may be
   * `() => false`, and that is a decision written down rather than an omission.
   */
  readonly env?: {
    readonly inject: () => Readonly<Record<string, string | undefined>> | undefined
    readonly clear: (key: string) => boolean
  }
  /**
   * Why this adapter cannot run right now, or null when it can.
   *
   * Exists because "installed" and "usable" are different questions and only
   * the caller knows the second. `agent-probe.ts` asks a binary for its version;
   * for DeepSeek the binary is `claude` and is very likely present, while the
   * thing actually missing is an API key — a state that file cannot express and
   * that would otherwise surface as an authentication failure mid-turn.
   */
  readonly precondition?: () => string | null
  /**
   * A catalogue this adapter already knows, instead of asking the CLI for one.
   *
   * `supportedModels` asks the running query, and the query answers with the
   * models *Claude Code* ships knowing about. That is right for Claude and wrong
   * for DeepSeek, which is the same CLI pointed at a different provider: it
   * would offer Opus and Sonnet for an endpoint that has neither, and the names
   * would be mapped on DeepSeek's side into something nobody chose.
   *
   * Absent means ask, which is what Claude wants.
   */
  readonly models?: readonly ModelChoice[]
  readonly command?: string
  readonly executablePath?: string
  /**
   * Finds the binary when the usual places do not have it.
   *
   * Asked once, lazily, for the same reason Codex's is: a packaged app has no
   * terminal PATH, and the SDK's own failure for a missing binary blames the
   * architecture rather than the lookup.
   *
   * Returns **two** answers because there are two consumers and they want
   * different things. The SDK takes `pathToClaudeCodeExecutable`, a plain path
   * it runs itself; `health()` below spawns a version probe of its own. On
   * Windows those diverge: an npm install resolves to a `.js`, which the SDK
   * runs under node quite happily and which `execFile` cannot run at all.
   *
   * Answering both with one string is the bug this shape exists to prevent —
   * `health()` was handed the `.js`, failed with a spawn error, and reported a
   * perfectly good installation as unavailable before any session started.
   */
  readonly resolveExecutable?: () => Promise<ResolvedExecutable | null>
  readonly approvalTtlMs?: number
  readonly now?: () => number
  /** Injected in tests so no real CLI is spawned. */
  readonly createQuery?: (options: Options, prompt: AsyncIterable<unknown>) => Query
  /**
   * Lets the agent change files in the user's open editor — Phase 6e.
   *
   * Optional, and its absence is meaningful: with no editor the tool is not
   * advertised at all, rather than advertised and always refusing. Injected
   * because implementing it reaches a `WebContentsView`, and no adapter may
   * depend on Electron.
   */
  readonly editorEdit?: EditorEditCapability
}

/**
 * The third argument to `canUseTool`, which this adapter used to ignore.
 *
 * Typed here rather than imported: the SDK's own type is an inline object
 * literal on the `CanUseTool` alias with no exported name, and the alternative
 * is a structural any at every call site.
 */
type CanUseToolOptions = Parameters<NonNullable<Options['canUseTool']>>[2]

/** An unknown status reads as pending, which is the one that claims least. */
const KNOWN_STATUS = new Set(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])

interface PendingApproval {
  resolve: (result: PermissionResult) => void
  toolName: string
  input: Record<string, unknown>
  /**
   * The provider's own "you will not be asked again" rules.
   *
   * Held rather than mapped because they are opaque to Chorus: they are the
   * CLI's rule objects, and the only correct thing to do with them is hand the
   * whole set back as `updatedPermissions` when the user says always. Reading
   * or rewriting them would be inventing policy the CLI did not offer.
   */
  suggestions?: unknown[]
}

interface LiveTool {
  readonly name: string
  count: number
  approved: boolean
  contested: boolean
}

const STOP_DIAGNOSTIC_PREFIX = '[ede_diagnostic]'

function withoutStopDiagnostics(
  message: unknown
): { message: unknown; onlyDiagnostics: boolean } | undefined {
  const errors: unknown = (message as { errors?: unknown }).errors
  if (!Array.isArray(errors)) return undefined
  const entries = errors as unknown[]
  const isDiagnostic = (entry: unknown): boolean =>
    typeof entry === 'string' && entry.startsWith(STOP_DIAGNOSTIC_PREFIX)
  if (!entries.some(isDiagnostic)) return undefined
  const kept = entries.filter(
    (entry): entry is string => typeof entry === 'string' && !isDiagnostic(entry)
  )
  return kept.length === 0
    ? { message, onlyDiagnostics: true }
    : {
        message: { ...(message as Record<string, unknown>), errors: kept },
        onlyDiagnostics: false,
      }
}

export class ClaudeSession implements AgentSession {
  private readonly queue = new AsyncQueue<AgentEvent>()
  private readonly pendingApprovals = new Map<string, PendingApproval>()
  private readonly liveTools = new Map<string, LiveTool>()
  private readonly approvedEditRefs = new Set<string>()
  /**
   * Open question sets. Holds the original input because the answer goes back
   * as `updatedInput`, which the CLI matches against what it sent.
   */
  private readonly pendingUserInputs = new Map<
    string,
    { resolve: (result: PermissionResult) => void; input: Record<string, unknown> }
  >()
  private seq = 0
  private resolvedSessionRef: string
  private closed = false
  private closing: Promise<void> | null = null
  private cleaned = false
  private streamEnded = false
  /**
   * Claude reports a user-initiated stop as `error_during_execution` with no
   * distinct status (S3b), so only we know the difference.
   */
  private interruptRequested = false
  transcriptTool?: TranscriptToolState
  /** Id of the message currently streaming, from its `message_start`. */
  private streamMessageRef: string | null = null
  /** `tool_use` ids that were Bash calls, so their results read as commands. */
  private bashToolIds: ReadonlySet<string> = new Set()
  /** Running totals, so usage means the same thing here as it does for Codex. */
  private readonly usageSoFar = { inputTokens: 0, outputTokens: 0 }
  private planRead: Promise<boolean> | null = null
  private planReadAgain = false
  private planAnswered = false
  /**
   * Whether a turn is open, so exactly one `turn.started` is raised per turn.
   *
   * **Claude has no per-turn start message and this is what stands in for one.**
   * Codex sends `turn/started` for every turn; the SDK's nearest frame is
   * `system/init`, which describes the *session* — cwd, model, tools, MCP
   * servers, slash commands, the CLI version — and this adapter runs one
   * long-lived `query()` in streaming-input mode, so it arrives once and the
   * mapping raised one `turn.started` for a session's worth of turns while
   * `result` closed each of them. Everything downstream that folds the pair
   * therefore reported idle from the second turn onwards: no working line in the
   * transcript, no Stop button in the composer, and a sidebar mark that said
   * nothing was running. `runtime.ts`'s `stillAnswering` counts a *signed*
   * balance and would have gone negative on the same asymmetry.
   *
   * Raised in `send` rather than off a message, because that is the moment a
   * turn genuinely begins and it needs no guess about frame ordering. Cleared by
   * `result`. A message sent mid-turn — steering — folds into the running turn
   * and must not open a second one, which is what the flag is for.
   */
  private turnOpen = false
  private compaction: CompactionAttempt | null = null
  private settledCompaction: CompactionAttempt | null = null
  private overflowInTurn = false
  private contextReads = 0

  constructor(
    sessionRef: string,
    private readonly q: Query,
    /** The same queue the SDK drains as its prompt — `send` pushes onto it. */
    private readonly inbox: AsyncQueue<unknown>,
    private readonly approvalTtlMs: number,
    private readonly now: () => number,
    /**
     * Whose events these are. One class, more than one agent: DeepSeek is this
     * same CLI pointed at an Anthropic-compatible endpoint, so every emission
     * below reads this rather than naming Claude.
     */
    private readonly agentId: AgentId,
    /** A known catalogue, or undefined to ask the CLI — see `ClaudeAdapterOptions`. */
    private readonly knownModels: readonly ModelChoice[] | undefined,
    private readonly onClosed?: (session: ClaudeSession) => void,
    private readonly processTree?: () => OwnedProcessTree | undefined,
    private readonly processStderr?: () => string
  ) {
    this.resolvedSessionRef = sessionRef
    this.emit({
      agentId: this.agentId,
      seq: ++this.seq,
      at: this.now(),
      type: 'tasks.changed',
      tasks: [],
    })
    void this.pump()
  }

  get sessionRef(): string {
    return this.resolvedSessionRef
  }

  get events(): AsyncIterable<AgentEvent> {
    return this.queue
  }

  send(input: AgentInput): Promise<void> {
    if (this.closed || this.streamEnded) {
      return Promise.reject(new Error('Cannot send to an ended agent session'))
    }
    this.settledCompaction = null
    /*
     * The turn starts here, and only if one is not already open — see
     * `turnOpen`. Emitted before the push so the transcript says an agent is
     * working from the moment the message leaves, rather than after a round
     * trip through a CLI that may take seconds to say anything.
     *
     * The ref is ours. Nothing pairs a start with its completion by ref — the
     * log's readers fold by actor and `lifecycle` only appends — so inventing
     * one is honest, where reusing the session id would claim a correspondence
     * with `result`'s uuid that does not exist.
     */
    this.openTurn()
    // Streaming-input mode: messages are pushed onto the prompt iterable rather
    // than passed at construction. It is also what makes interrupt() and
    // setModel() available at all.
    this.inbox.push({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: input.text }] },
      parent_tool_use_id: null,
      session_id: this.resolvedSessionRef,
    })
    return Promise.resolve()
  }

  compact(): Promise<CompactionResult> {
    if (this.agentId !== 'claude') {
      return Promise.resolve({ status: 'refused', reason: 'unsupported' })
    }
    if (this.closed || this.streamEnded) {
      return Promise.resolve({ status: 'refused', reason: 'unavailable' })
    }
    if (this.turnOpen || this.compaction !== null) {
      return Promise.resolve({ status: 'refused', reason: 'busy' })
    }
    if (this.pendingApprovals.size > 0 || this.pendingUserInputs.size > 0) {
      return Promise.resolve({ status: 'refused', reason: 'pendingDecision' })
    }
    this.contextReads += 1
    this.settledCompaction = null
    return new Promise((finish) => {
      this.compaction = { compacted: false, failure: null, reported: false, finish }
      this.openTurn()
      this.inbox.push({
        type: 'user',
        message: { role: 'user', content: '/compact' },
        parent_tool_use_id: null,
        session_id: this.resolvedSessionRef,
      })
    })
  }

  private openTurn(): void {
    if (this.turnOpen) return
    this.turnOpen = true
    this.emit({
      agentId: this.agentId,
      seq: ++this.seq,
      at: this.now(),
      type: 'turn.started',
      turnRef: `${this.resolvedSessionRef}:${String(this.seq)}`,
    })
  }

  async interrupt(): Promise<void> {
    if (this.turnOpen) this.interruptRequested = true
    const receipt = await this.q.interrupt().catch((error: unknown) => {
      this.interruptRequested = false
      throw error
    })

    /*
     * What the stop did not stop.
     *
     * Queued async messages outlive an interrupt by design, and the receipt is
     * the only place that says so. Discarding it left a user who pressed Stop
     * watching the agent start again on something they no longer wanted, with
     * nothing anywhere explaining why. Older CLIs resolve to `undefined`, which
     * is not a failure — it is a CLI that cannot tell us.
     */
    const queued = (receipt as { still_queued?: unknown } | undefined)?.still_queued
    if (Array.isArray(queued) && queued.length > 0) {
      this.emit({
        agentId: this.agentId,
        seq: ++this.seq,
        at: this.now(),
        type: 'notice',
        level: 'warn',
        source: 'system',
        text: `${String(queued.length)} queued`,
      })
    }
  }

  respondToApproval(id: ApprovalId, decision: ApprovalDecision): Promise<void> {
    const pending = this.pendingApprovals.get(id)
    if (pending === undefined) return Promise.resolve()
    this.pendingApprovals.delete(id)

    if (decision.outcome === 'allow') {
      /*
       * "Always" answered in the provider's own terms.
       *
       * `suggestions` is the CLI's set of rules that would stop it asking again,
       * and handing the whole set back is what the SDK asks for. Chorus keeps
       * its own session grant either way — the two answer different questions:
       * the grant is what *Chorus* will stop asking about, and these are what
       * the *CLI* will. Sending only one of them left half the system still
       * prompting.
       *
       * Only on `session`. "Just this once" must not write a rule, which is the
       * entire difference between the two buttons.
       */
      // `session` and `always` are both "stop asking" as far as the CLI is
      // concerned; the difference between them is whether Chorus forgets on quit.
      const lasting =
        decision.scope !== 'once' && pending.toolName !== 'Edit' && pending.toolName !== 'Write'
      const always = lasting ? pending.suggestions : undefined
      pending.resolve({
        behavior: 'allow',
        updatedInput: decision.updatedInput ?? pending.input,
        ...(always === undefined || always.length === 0
          ? {}
          : { updatedPermissions: always as never }),
        // So the CLI's own record of what happened matches what happened.
        decisionClassification: lasting ? 'user_permanent' : 'user_temporary',
      })
      return Promise.resolve()
    }

    pending.resolve({
      behavior: 'deny',
      message: decision.outcome === 'deny' ? decision.message : 'Cancelled',
      decisionClassification: 'user_reject',
    })
    return Promise.resolve()
  }

  previewFileChange(id: ApprovalId, currentText: string | null): string | null {
    const pending = this.pendingApprovals.get(id)
    if (pending === undefined) return null
    return proposedText(pending.toolName, pending.input, currentText)
  }

  setModel(model: string): Promise<void> {
    return this.q.setModel(model)
  }

  /**
   * The commands this session accepts.
   *
   * Asked rather than compiled in, and for a sharper reason than the model
   * list: these come from the project's own `.claude/commands`, its skills and
   * its plugins, so the answer is different in every repository and changes
   * while the app is running.
   *
   * Feature-detected like the rest, so an older CLI offers no menu rather than
   * failing a session.
   */
  async supportedCommands(): Promise<readonly SlashCommandInfo[]> {
    const ask = (this.q as unknown as { supportedCommands?: () => Promise<unknown> })
      .supportedCommands
    if (typeof ask !== 'function') return []

    try {
      const commands = await ask.call(this.q)
      if (!Array.isArray(commands)) return []
      return commands.flatMap((entry): SlashCommandInfo[] => {
        const row = entry as { name?: unknown; description?: unknown; argumentHint?: unknown }
        if (typeof row.name !== 'string' || row.name === '') return []
        return [
          {
            name: row.name,
            description: typeof row.description === 'string' ? row.description : '',
            argumentHint: typeof row.argumentHint === 'string' ? row.argumentHint : '',
          },
        ]
      })
    } catch {
      return []
    }
  }

  /**
   * Ends one background task.
   *
   * Feature-detected like the rest, and deliberately silent on failure: the id
   * comes from a snapshot that is only as fresh as the last push, so asking to
   * stop something that has already finished is an ordinary race rather than an
   * error worth showing. The next `background_tasks_changed` is what says
   * whether it is gone, and it is the only thing that can.
   */
  async stopTask(taskId: string): Promise<void> {
    const ask = (this.q as unknown as { stopTask?: (id: string) => Promise<void> }).stopTask
    if (typeof ask !== 'function') return

    try {
      await ask.call(this.q, taskId)
    } catch {
      // Already gone, or the query closed under us. Both are the same to a
      // caller who wanted it stopped.
    }
  }

  /**
   * Which account this CLI is signed in as.
   *
   * The probe against this machine answered `Claude Max` on `firstParty`, with
   * an email and an organisation. Off the first-party API none of that exists —
   * a Bedrock session authenticates with AWS credentials and has no plan — so
   * every field is optional and an empty answer is reported as no answer at
   * all, rather than as a row of blanks.
   */
  async accountInfo(): Promise<AccountSummary | null> {
    const ask = (this.q as unknown as { accountInfo?: () => Promise<unknown> }).accountInfo
    if (typeof ask !== 'function') return null

    try {
      const info = (await ask.call(this.q)) as {
        email?: unknown
        organization?: unknown
        subscriptionType?: unknown
        apiProvider?: unknown
      } | null
      if (info === null || typeof info !== 'object') return null

      const said = (value: unknown): value is string => typeof value === 'string' && value !== ''
      const summary: AccountSummary = {
        ...(said(info.email) ? { email: info.email } : {}),
        ...(said(info.organization) ? { organization: info.organization } : {}),
        ...(said(info.subscriptionType) ? { plan: info.subscriptionType } : {}),
        ...(said(info.apiProvider) ? { provider: info.apiProvider } : {}),
      }
      // Nothing to say is said once, as null, so the caller has one empty case
      // rather than two.
      return Object.keys(summary).length === 0 ? null : summary
    } catch {
      // Answered only while the query is open, so a close mid-flight lands here.
      return null
    }
  }

  /**
   * How the inherited MCP servers are doing.
   *
   * `settingSources` is deliberately omitted so agents get the user's full
   * config, which means the servers are theirs and their failures are theirs
   * too — and none of those failures is loud. Feature-detected like the rest.
   */
  async mcpServerStatus(): Promise<readonly McpServerHealth[]> {
    const ask = (this.q as unknown as { mcpServerStatus?: () => Promise<unknown> }).mcpServerStatus
    if (typeof ask !== 'function') return []

    try {
      const servers = await ask.call(this.q)
      if (!Array.isArray(servers)) return []
      return servers.flatMap((entry): McpServerHealth[] => {
        const row = entry as {
          name?: unknown
          status?: unknown
          error?: unknown
          tools?: unknown
        }
        if (typeof row.name !== 'string' || row.name === '') return []
        const status = KNOWN_STATUS.has(row.status as string)
          ? (row.status as McpServerHealth['status'])
          : 'pending'
        return [
          {
            name: row.name,
            status,
            ...(typeof row.error === 'string' && row.error !== '' ? { error: row.error } : {}),
            ...(Array.isArray(row.tools) ? { tools: row.tools.length } : {}),
          },
        ]
      })
    } catch {
      return []
    }
  }

  /**
   * Hands edit decisions to the CLI for the rest of the session.
   *
   * The counterpart to `permissionMode: 'default'` above: that keeps every tool
   * flowing through the policy engine, and this is the user opting one category
   * back out of it. The cost is stated where it is set — an accepted edit is no
   * longer seen by any rule, including the credential one — which is why it
   * takes a deliberate "always" and not a setting.
   */
  async setPermissionMode(mode: ProviderPermissionMode): Promise<void> {
    await this.q.setPermissionMode(mode)
  }

  /**
   * Reasoning effort, through the flag-settings layer.
   *
   * There is no `setEffort`; the CLI takes it as a setting override, and only in
   * streaming input mode — which is the mode this adapter already runs in, and
   * the same reason `setModel` and `interrupt` are available at all.
   *
   * `max` is session-scoped by the CLI's own contract: it applies for the rest
   * of the session and is never written to a settings file. Chorus's own default
   * is applied at every session start, so a level chosen once in settings is in
   * force everywhere without either side having to persist it.
   */
  async setEffort(level: string): Promise<void> {
    const apply = (
      this.q as unknown as {
        applyFlagSettings?: (settings: Record<string, unknown>) => Promise<void>
      }
    ).applyFlagSettings
    // Feature-detected like the usage reads: an older CLI simply has no such
    // control, and a session must not fail because a preference could not apply.
    if (typeof apply !== 'function') return
    await apply.call(this.q, { effortLevel: level })
  }

  close(): Promise<void> {
    if (this.cleaned) return Promise.resolve()
    if (this.closing !== null) return this.closing
    this.closed = true
    this.compaction?.finish({ status: 'interrupted' })
    this.settledCompaction?.finish({ status: 'interrupted' })
    const closing = this.finishClose().then(
      () => {
        this.cleaned = true
        this.onClosed?.(this)
      },
      (error: unknown) => {
        this.closing = null
        throw error
      }
    )
    this.closing = closing
    return closing
  }

  private async finishClose(): Promise<void> {
    const graceful = (): void => {
      this.inbox.close()
      for (const [, pending] of this.pendingApprovals) {
        pending.resolve({ behavior: 'deny', message: 'Session closed' })
      }
      this.pendingApprovals.clear()
      this.liveTools.clear()
      this.approvedEditRefs.clear()
      for (const [, pending] of this.pendingUserInputs) {
        pending.resolve({ behavior: 'deny', message: 'Session closed' })
      }
      this.pendingUserInputs.clear()
      this.q.close()
    }
    try {
      const owner = this.processTree?.()
      if (owner === undefined) graceful()
      else await owner.stop(graceful)
    } finally {
      this.queue.close()
    }
  }

  respondToUserInput(id: UserInputId, response: UserInputResponse): Promise<void> {
    const pending = this.pendingUserInputs.get(id)
    if (pending === undefined) return Promise.resolve()
    this.pendingUserInputs.delete(id)
    pending.resolve(toClaudeUserInputResult(pending.input, response))
    return Promise.resolve()
  }

  /**
   * Bridges the SDK's `canUseTool` into the approval queue — or, for
   * `AskUserQuestion`, into the question queue.
   *
   * Claude routes *every* tool through this one callback, so the split has to
   * happen here. Before it existed a question was mapped as an ordinary
   * permission and rendered as "claude needs approval" with Allow/Deny; allowing
   * it returned no answer, so the agent learned nothing and the user had no way
   * to reply. The question branch returns early and the approval path below is
   * untouched, which is what keeps this from being a change to every tool.
   */
  handlePermission(
    toolName: string,
    input: Record<string, unknown>,
    options?: CanUseToolOptions
  ): Promise<PermissionResult> {
    const ctx = {
      agentId: this.agentId,
      seq: this.seq + 1,
      now: this.now(),
      approvalTtlMs: this.approvalTtlMs,
    }

    const questionId = newUserInputId()
    const question = mapUserInputRequest(toolName, input, ctx, questionId)
    if (question !== null) {
      return new Promise<PermissionResult>((resolve) => {
        this.pendingUserInputs.set(questionId, { resolve, input })
        this.emit({
          agentId: this.agentId,
          seq: ++this.seq,
          at: this.now(),
          type: 'userinput.requested',
          request: question,
        })
      })
    }

    const id = newApprovalId()
    /*
     * The provider's own words for what it is about to do.
     *
     * `title` is the sentence the bridge already rendered, and `blockedPath`
     * names a path that appears nowhere in the tool's arguments — a Bash
     * command reaching outside the allowed directories has it only here. Both
     * were being dropped along with the rest of the third parameter.
     */
    const request = mapToolPermission(toolName, input, ctx, id, {
      ...(options?.title === undefined ? {} : { title: options.title }),
      ...(options?.description === undefined ? {} : { description: options.description }),
      ...(options?.blockedPath === undefined ? {} : { blockedPath: options.blockedPath }),
      ...(options?.decisionReason === undefined ? {} : { decisionReason: options.decisionReason }),
      ...(options?.toolUseID === undefined ? {} : { itemRef: options.toolUseID }),
    })

    return new Promise<PermissionResult>((resolve) => {
      const pending: PendingApproval = {
        resolve,
        toolName,
        input,
        ...(options?.suggestions === undefined ? {} : { suggestions: options.suggestions }),
      }
      this.pendingApprovals.set(id, pending)

      /*
       * The CLI can give up on a request it is still waiting for — a turn
       * abandoned, a session torn down. Without this the card stayed on screen
       * asking about work nobody is doing any more, and answering it resolved a
       * promise the CLI had stopped listening to.
       */
      options?.signal.addEventListener(
        'abort',
        () => {
          if (!this.pendingApprovals.delete(id)) return
          this.emit({
            agentId: this.agentId,
            seq: ++this.seq,
            at: this.now(),
            type: 'approval.withdrawn',
            approvalId: id,
          })
          resolve({ behavior: 'deny', message: 'The request was withdrawn.' })
        },
        { once: true }
      )

      this.emit({
        agentId: this.agentId,
        seq: ++this.seq,
        at: this.now(),
        type: 'approval.requested',
        request,
      })
    })
  }

  private async pump(): Promise<void> {
    try {
      for await (const message of this.q) {
        const msg = message as { session_id?: string; type?: string }
        if (typeof msg.session_id === 'string' && msg.session_id !== '') {
          this.resolvedSessionRef = msg.session_id
        }

        this.streamMessageRef = trackStreamMessage(message as never, this.streamMessageRef)
        // Tracked before mapping: the tool_use and its id arrive in the same
        // message that has to be mapped with the id already known.
        this.bashToolIds = trackBashTools(message as never, this.bashToolIds)

        const { type: kind, subtype } = message as { type?: string; subtype?: string }
        if (this.agentId === 'claude' && reportsPromptOverflow(message as never)) {
          this.overflowInTurn = true
        }
        const signal = this.compaction === null ? null : compactionSignal(message as never)
        if (this.compaction !== null && signal !== null) {
          if (signal === 'compacted') this.compaction.compacted = true
          else this.compaction.failure = signal.failed
        }
        const attempt = kind === 'result' ? this.compaction : null
        const overflowed = kind === 'result' && this.overflowInTurn
        if (kind === 'result') {
          if (attempt !== null) this.settledCompaction = attempt
          this.compaction = null
          this.overflowInTurn = false
        }
        // Both moments the plan windows are worth re-reading: when a session
        // opens, and when a turn has just spent something.
        if ((kind === 'system' && subtype === 'init') || kind === 'result')
          void this.readPlanUsage()
        // Only at the end of a turn: the window cannot have moved until the
        // agent has actually said something.
        if (kind === 'result' && attempt?.compacted !== true) void this.readContextUsage()
        // The other half of `turnOpen`. `result` is what the mapping turns into
        // `turn.completed`, so this is the same moment, read from the same
        // message rather than inferred from the event it becomes.
        if (kind === 'result') this.turnOpen = false
        if (kind === 'rate_limit_event' && this.planAnswered) {
          void this.readPlanUsage()
          continue
        }

        const narrowed =
          kind === 'result' && this.interruptRequested ? withoutStopDiagnostics(message) : undefined
        const events = mapSdkMessage((narrowed?.message ?? message) as never, {
          seq: this.seq + 1,
          now: this.now(),
          agentId: this.agentId,
          approvalTtlMs: this.approvalTtlMs,
          usageSoFar: this.usageSoFar,
          streamMessageRef: this.streamMessageRef,
          bashToolIds: this.bashToolIds,
        })
        if (events.length > 0 && opensTurn(message as never)) this.openTurn()
        const base = { agentId: this.agentId, at: this.now(), seq: this.seq + 1 }
        const closing: AgentEvent[] = []
        if (overflowed) closing.push(codedNotice(base, 'contextOverflow', 'error'))
        if (attempt?.compacted === true && !attempt.reported) {
          attempt.reported = true
          closing.push({ ...base, type: 'context.compacted' })
        }
        if (attempt !== null) {
          if (attempt.compacted) {
            void this.readContextUsage(true).then((percent) => {
              attempt.finish({ status: 'compacted', percent })
            })
          } else if (this.interruptRequested) {
            attempt.finish({ status: 'interrupted' })
          } else {
            const notice = mapCompactionOutcome(attempt.failure, message as never, base)
            closing.push(notice)
            attempt.finish(
              notice.code === 'compactionFailed'
                ? { status: 'failed', message: notice.detail ?? '' }
                : { status: 'unconfirmed' }
            )
          }
        }
        for (const event of events) {
          if (narrowed?.onlyDiagnostics === true && event.type === 'error') continue
          if (attempt !== null && event.type === 'error') continue
          if (event.type === 'turn.completed') {
            for (const extra of closing.splice(0)) this.emit(extra)
          }
          this.emit(
            this.correctInterrupt(
              overflowed && event.type === 'error' ? { ...event, recoverable: true } : event
            )
          )
        }
        for (const extra of closing) this.emit(extra)
      }
    } catch (error) {
      this.emit({
        agentId: this.agentId,
        seq: ++this.seq,
        at: this.now(),
        type: 'error',
        message: [error instanceof Error ? error.message : String(error), this.processStderr?.()]
          .filter(Boolean)
          .join('\n'),
        recoverable: this.compaction !== null,
      })
    }
    this.compaction?.finish({ status: 'failed', message: '' })
    this.settledCompaction?.finish({ status: 'interrupted' })
    if (!this.closed) {
      try {
        await this.processTree?.()?.stop(() => {
          this.q.close()
        })
      } catch (error) {
        this.emit({
          agentId: this.agentId,
          seq: ++this.seq,
          at: this.now(),
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
          recoverable: this.compaction !== null,
        })
      }
    }
    // The stream ending is how the supervisor detects a dead session.
    this.streamEnded = true
    this.queue.close()
  }

  /**
   * A stop the user asked for arrives as a failure. Relabel it, or the UI shows
   * an error card for a button the user just pressed.
   */
  private correctInterrupt(event: AgentEvent): AgentEvent {
    if (event.type !== 'turn.completed' || !this.interruptRequested) return event
    this.interruptRequested = false
    return event.status === 'completed' ? event : { ...event, status: 'interrupted' }
  }

  /**
   * Asks for the plan's usage windows.
   *
   * `rate_limit_event` only fires once a threshold is crossed, and carries the
   * one window that tripped it — so the five-hour figure was invisible until it
   * was nearly gone. This gives both windows on demand.
   *
   * The method is explicitly experimental and may be removed without notice, so
   * its absence is a normal outcome rather than an error: the event path still
   * works and the header just says less.
   */
  /**
   * The protocol's name for it, so the UI can ask without knowing which
   * provider it is asking. Everything below already existed and ran once at
   * session start; all that was missing was a way to ask again.
   */
  async readLimits(): Promise<void> {
    await this.readPlanUsage()
  }

  /**
   * Asks until the query is awake enough to answer, then stops.
   *
   * The read on `system` was the intended moment, but this adapter runs the SDK
   * in streaming-input mode: the query is lazy, so no `system` message arrives
   * until something is sent — and the account panel therefore stayed empty
   * until the user spent a turn. Which is precisely backwards, because the
   * moment you most want to know your remaining quota is before you spend it.
   *
   * Bounded and silent: three tries over about nine seconds, stopping at the
   * first that answers. An account with no plan window never answers, and that
   * is a normal outcome rather than something to report.
   */
  primeLimits(): void {
    void this.primeLimitsLoop()
  }

  private async primeLimitsLoop(): Promise<void> {
    for (const delay of [700, 2500, 6000]) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      if (this.closed) return
      if (await this.readPlanUsage()) return
    }
  }

  private readPlanUsage(): Promise<boolean> {
    if (this.planRead !== null) {
      this.planReadAgain = true
      return this.planRead
    }
    const read = this.askPlanUsage().finally(() => {
      this.planRead = null
      if (!this.planReadAgain) return
      this.planReadAgain = false
      void this.readPlanUsage()
    })
    this.planRead = read
    return read
  }

  private async askPlanUsage(): Promise<boolean> {
    const ask = (
      this.q as unknown as {
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<unknown>
      }
    ).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
    if (typeof ask !== 'function') return false

    try {
      const usage = await ask.call(this.q)
      const events = mapPlanUsage(usage, {
        agentId: this.agentId,
        seq: this.seq + 1,
        at: this.now(),
      })
      for (const event of events) this.emit(event)
      if (events.length > 0) this.planAnswered = true
      // Whether it actually said anything, which is what the priming loop
      // needs to know — a call that succeeds and reports no windows has not
      // answered the question.
      return events.length > 0
    } catch {
      // Experimental, and answered only while the query is open. Neither is
      // worth a word in the transcript.
      return false
    }
  }

  /**
   * How full the context window is, read at the end of a turn.
   *
   * Turn boundaries rather than a timer: the figure only moves when the agent
   * has said something, and a timer would poll a number that cannot have
   * changed. It is also the moment the answer is actionable — deciding whether
   * to start a fresh conversation is a between-turns decision.
   *
   * Defensive in the same way as `readPlanUsage`: a method the installed CLI is
   * too old to have is a quieter panel, not an error.
   */
  private async readContextUsage(afterCompaction = false): Promise<number | null> {
    const read = ++this.contextReads
    const ask = (this.q as unknown as { getContextUsage?: () => Promise<unknown> }).getContextUsage
    if (typeof ask !== 'function') {
      if (afterCompaction) this.noteUsageUnavailable()
      return null
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const request = ask.call(this.q)
      const usage = afterCompaction
        ? await Promise.race([
            request,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 10_000)
            }),
          ])
        : await request
      if (read !== this.contextReads || this.closed || this.streamEnded) return null
      const events = mapContextUsage(usage, {
        agentId: this.agentId,
        seq: this.seq + 1,
        at: this.now(),
      })
      if (events.length === 0 && afterCompaction) this.noteUsageUnavailable()
      for (const event of events) {
        this.emit(event)
      }
      return events[0]?.percentUsed ?? null
    } catch {
      // Answered only while the query is open, so a close mid-flight lands here.
      if (afterCompaction && read === this.contextReads && !this.closed) {
        this.noteUsageUnavailable()
      }
      return null
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private noteUsageUnavailable(): void {
    this.emit(
      codedNotice(
        { agentId: this.agentId, at: this.now(), seq: this.seq + 1 },
        'contextUsageUnavailable',
        'warn'
      )
    )
  }

  /**
   * The models this CLI will accept.
   *
   * Asked rather than hardcoded: the list belongs to the installed `claude`,
   * which self-updates, so a list compiled into Chorus would be wrong the week
   * after it shipped. Defensive in the same way as the usage reads — an older
   * CLI that cannot answer offers no choice rather than failing a session.
   */
  async supportedModels(): Promise<readonly ModelChoice[]> {
    /*
     * Answered without asking when the caller already knows. The CLI's own list
     * describes Claude's catalogue whatever provider it is pointed at, so for
     * DeepSeek asking is not a slower way to the right answer — it is a fast way
     * to the wrong one.
     */
    if (this.knownModels !== undefined) return this.knownModels
    const ask = (this.q as unknown as { supportedModels?: () => Promise<unknown> }).supportedModels
    /*
     * A CLI too old to be asked is a failure to read, not an empty catalogue.
     *
     * Returning `[]` here made the sheet say "It offers no model choice", which
     * claims this CLI has exactly one model. "Its models could not be read" is
     * what actually happened, and it tells someone their `claude` is old enough
     * to be worth updating.
     */
    if (typeof ask !== 'function') throw new Error('this CLI cannot report its models')

    try {
      const models = await ask.call(this.q)
      if (!Array.isArray(models)) return []
      return models.flatMap((entry): ModelChoice[] => {
        const row = entry as {
          value?: unknown
          displayName?: unknown
          supportsEffort?: unknown
          supportedEffortLevels?: unknown
        }
        if (typeof row.value !== 'string' || row.value === '') return []
        const label =
          typeof row.displayName === 'string' && row.displayName !== ''
            ? row.displayName
            : row.value
        /*
         * Taken from the model rather than assumed. Every model this CLI
         * reports today lists the same five, but the flag and the list are
         * separate fields for a reason — and offering `max` on a model that
         * silently downgrades it would be a control that lies.
         */
        const effortLevels =
          row.supportsEffort === true && Array.isArray(row.supportedEffortLevels)
            ? row.supportedEffortLevels.filter(
                (level): level is string => typeof level === 'string'
              )
            : []
        return [{ value: row.value, label, ...(effortLevels.length === 0 ? {} : { effortLevels }) }]
      })
    } catch (error) {
      /*
       * Rethrown rather than flattened to `[]`, so the sheet can say which of
       * the two happened. The caller catches and records it as a state; no
       * session fails because of this.
       */
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /** Called from the PostCompact hook, which fires outside the message stream. */
  noteCompacted(trigger?: string): void {
    const attempt = trigger === 'manual' ? (this.compaction ?? this.settledCompaction) : null
    if (trigger === 'manual' && this.compaction === null && attempt?.reported === true) return
    if (attempt?.reported !== true) {
      this.emit({
        agentId: this.agentId,
        seq: ++this.seq,
        at: this.now(),
        type: 'context.compacted',
      })
    }
    if (trigger !== 'manual') return
    const late = this.compaction === null
    if (attempt !== null) {
      attempt.compacted = true
      attempt.reported = true
    }
    void this.readContextUsage(late)
  }

  private emit(event: AgentEvent): void {
    const bypassedEdit = this.trackEdit(event)
    this.queue.push({ ...event, seq: ++this.seq })
    if (bypassedEdit) {
      this.queue.push({
        agentId: this.agentId,
        seq: ++this.seq,
        at: this.now(),
        type: 'notice',
        level: 'warn',
        source: 'system',
        text: '',
        code: 'editWithoutApproval',
      })
    }
  }

  private trackEdit(event: AgentEvent): boolean {
    if (event.type === 'tool.started') {
      const existing = this.liveTools.get(event.itemRef)
      if (existing === undefined) {
        this.liveTools.set(event.itemRef, {
          name: event.name,
          count: 1,
          approved: this.approvedEditRefs.has(event.itemRef),
          contested: false,
        })
      } else {
        existing.count += 1
        existing.contested = true
      }
      return false
    }

    if (event.type === 'approval.requested') {
      const ref = event.request.kind === 'fileChange' ? event.request.itemRef : undefined
      if (ref !== undefined) {
        this.approvedEditRefs.add(ref)
        const live = this.liveTools.get(ref)
        if (live !== undefined) live.approved = true
      }
      return false
    }

    if (event.type !== 'tool.completed') return false
    const live = this.liveTools.get(event.itemRef)
    this.approvedEditRefs.delete(event.itemRef)
    if (live === undefined) return false

    const bypassed =
      event.status === 'ok' &&
      (live.name === 'Edit' || live.name === 'Write') &&
      !live.approved &&
      !live.contested
    if (live.count <= 1) this.liveTools.delete(event.itemRef)
    else live.count -= 1
    return bypassed
  }
}

export class ClaudeAdapter implements AgentAdapter {
  readonly id: AgentId
  readonly capabilities = CLAUDE_CAPABILITIES

  private readonly command: string
  private executablePath: string | undefined
  private readonly resolveExecutable: (() => Promise<ResolvedExecutable | null>) | undefined
  /** How to spawn it ourselves, which is not always the path the SDK is given. */
  private launch: { readonly file: string; readonly args: readonly string[] } | undefined
  private resolving: Promise<void> | null = null
  private latestProbe: VersionProbeEntry | undefined
  private readonly approvalTtlMs: number
  private readonly now: () => number
  private readonly createQuery:
    ((options: Options, prompt: AsyncIterable<unknown>) => Query) | undefined
  /** Undefined when the host has no editor to offer; see `editorMcpServer`. */
  private readonly editorEdit: EditorEditCapability | undefined
  private readonly sessions: ClaudeSession[] = []
  private readonly auxiliarySessions = new Set<ClaudeSession>()
  private readonly openingProcesses = new Set<OwnedProcessTree>()
  private readonly env: ClaudeAdapterOptions['env']
  private readonly precondition: (() => string | null) | undefined
  private readonly models: readonly ModelChoice[] | undefined

  constructor(options: ClaudeAdapterOptions = {}) {
    this.id = options.id ?? 'claude'
    this.env = options.env
    this.precondition = options.precondition
    this.models = options.models
    this.command = options.command ?? 'claude'
    this.executablePath = options.executablePath
    this.resolveExecutable = options.resolveExecutable
    this.approvalTtlMs = options.approvalTtlMs ?? 5 * 60_000
    this.now = options.now ?? (() => Date.now())
    this.createQuery = options.createQuery
    this.editorEdit = options.editorEdit
  }

  /**
   * The child's environment, or undefined to inherit ours untouched.
   *
   * **`Options.env` replaces rather than merges** — the SDK's own comment says
   * so — so `process.env` is spread here, or the CLI is handed a process with no
   * `PATH` and the failure blames the binary instead of the caller.
   *
   * The scrub is the other half, and it is the caller's to name — see `clear` on
   * the `env` option, and `anthropicManagedEnv` for the list DeepSeek passes.
   * This process may already carry an `ANTHROPIC_API_KEY` or an
   * `ANTHROPIC_BASE_URL` from the user's own shell, and an inherited credential
   * takes precedence over a saved login, so a DeepSeek session would quietly
   * authenticate, and bill, as their Claude account. Whatever `clear` names is
   * removed first and the injection goes on top, rather than being layered over
   * whatever happened to be there.
   */
  private childEnv(): Record<string, string | undefined> | undefined {
    const env = this.env
    if (env === undefined) return undefined
    const injected = env.inject()
    if (injected === undefined) return undefined
    const inherited = Object.entries(process.env).filter(([key]) => !env.clear(key))
    return { ...Object.fromEntries(inherited), ...injected }
  }

  /** Asked once, and only when the usual locations came up empty. */
  /**
   * The lookup, memoised as a **promise** rather than as a boolean.
   *
   * It was a boolean, set before the await, which meant a second caller arriving
   * while the first was still looking saw "already resolved" and carried on with
   * no path. `spawn` then omitted `pathToClaudeCodeExecutable`, the SDK looked
   * for its own bundled binary — deliberately excluded in `pnpm-workspace.yaml`
   * — and reported "Native CLI binary for darwin-arm64 not found", which blames
   * the install for a race.
   *
   * The window is wide: the lookup asks the user's shell twice with a ten-second
   * timeout each. `health()` calls this too, so probing agents at launch overlaps
   * with restoring conversations almost exactly.
   */
  private resolveOnce(): Promise<void> {
    const lookup = this.resolveExecutable
    if (lookup === undefined) return Promise.resolve()
    this.resolving ??= lookup()
      .then((found) => {
        if (found === null) return
        this.executablePath = found.sdkPath ?? undefined
        this.launch = found.launch
      })
      .catch(() => {
        // Let a later start try again rather than caching the failure forever.
        this.resolving = null
      })
    return this.resolving
  }

  private probeVersion(file: string, args: readonly string[]): Promise<VersionProbe> {
    const key = JSON.stringify([file, ...args])
    const current = this.latestProbe
    if (current?.key === key) {
      if (current.doneAt === null) return current.result
      const age = this.now() - current.doneAt
      if (age >= 0 && age < VERSION_PROBE_TTL_MS) return current.result
    }
    const result = run(file, [...args, '--version'], { timeout: 10_000 }).then(
      ({ stdout }): VersionProbe => {
        const version = /\d+\.\d+\.\d+[\w.-]*/.exec(stdout.trim())?.[0]
        return version === undefined
          ? { reason: `could not parse version from "${stdout.trim()}"` }
          : { version }
      },
      (error: unknown): VersionProbe => ({
        reason: error instanceof Error ? error.message : String(error),
      })
    )
    const entry: VersionProbeEntry = { key, result, doneAt: null }
    this.latestProbe = entry
    void result.then((outcome) => {
      if (this.latestProbe !== entry) return
      if ('version' in outcome) entry.doneAt = this.now()
      else this.latestProbe = undefined
    })
    return result
  }

  async health(): Promise<HealthStatus> {
    // Health runs before any session, so this is where the lookup lands.
    await this.resolveOnce()
    try {
      /*
       * The launch pair, not the SDK path. On Windows those are different
       * strings — the SDK gets a `.js` and `execFile` cannot run one — and
       * spawning the SDK's answer here reported every npm install as
       * unavailable.
       */
      const probe = this.launch ?? { file: this.executablePath ?? this.command, args: [] }
      const outcome = await this.probeVersion(probe.file, probe.args)
      if ('reason' in outcome) return { state: 'unavailable', reason: outcome.reason }
      /*
       * Asked *after* the probe, not before, so a missing binary still reports
       * as a missing binary. "Needs a key" is only the useful answer once
       * everything else about the install is fine; reported first it would send
       * someone to fetch a key for a CLI that is not there.
       */
      const blocked = this.precondition?.() ?? null
      return blocked === null
        ? { state: 'ready', version: outcome.version }
        : { state: 'unavailable', reason: blocked }
    } catch (error) {
      return {
        state: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async start(opts: SessionOpts): Promise<AgentSession> {
    /*
     * Refused here rather than left to the CLI. Without this the session starts,
     * the first turn reaches the provider with no credential, and what the user
     * sees is an authentication error from an agent they never configured —
     * which names neither the cause nor the fix.
     */
    const blocked = this.precondition?.() ?? null
    if (blocked !== null) throw new Error(blocked)
    await this.resolveOnce()
    return Promise.resolve(this.spawn(opts, undefined))
  }

  async resume(sessionRef: string, opts: SessionOpts): Promise<AgentSession> {
    await this.resolveOnce()
    return Promise.resolve(this.spawn(opts, sessionRef))
  }

  /**
   * A branch of a session, which the original never learns about.
   *
   * `forkSession` is what separates this from `resume`. Resuming appends to the
   * same stored session; forking gives the copy a new id and leaves the original
   * exactly as it was — so an aside cannot enlarge the context the user is
   * watching, or appear in a transcript they later reopen.
   *
   * `persistSession: false` is the other half. Without it the CLI would write
   * every throwaway branch into `~/.claude/projects`, and a user who asked six
   * small questions would find six sessions they never started.
   *
   * `opts.persist` takes the opposite path deliberately — see below.
   */
  async fork(sessionRef: string, opts: ForkOpts): Promise<AgentSession> {
    if (sessionRef === '') throw new Error('Cannot fork a session that has no id yet')
    await this.resolveOnce()

    if (opts.persist !== true) return this.spawn(opts, sessionRef, opts)

    /*
     * A persistent fork copies first and resumes the copy, rather than spawning
     * with `forkSession: true`.
     *
     * The query path builds `new ClaudeSession(resume ?? '', …)`, so a forked
     * session reports the **parent's** id until the child emits its own. For an
     * aside that is harmless — nothing writes it down. For a branch that becomes
     * a conversation it is not: the id is saved to `open-sessions.json`, and a
     * later relaunch resumes the *parent* believing it is the child.
     *
     * `forkSession` copies the stored transcript and returns the new id up
     * front, so what is handed back already knows its own name.
     */
    const copy = await forkSession(sessionRef, { dir: opts.cwd })
    if (copy.sessionId === '' || copy.sessionId === sessionRef) {
      throw new Error('The fork did not get an id of its own')
    }
    // Resumed, not forked again: the copy already is the branch.
    return this.spawn(opts, copy.sessionId)
  }

  async dispose(): Promise<void> {
    await Promise.all([
      ...[...this.sessions, ...this.auxiliarySessions].map((session) => session.close()),
      ...[...this.openingProcesses].map((tree) => this.closeOpeningProcess(tree)),
    ])
    this.sessions.length = 0
    this.auxiliarySessions.clear()
    this.openingProcesses.clear()
  }

  /**
   * Puts the user's own name on the CLI's record of a session.
   *
   * `renameSession` is a module-level function rather than a `Query` method,
   * which is what makes this possible at all: the session it retitles does not
   * have to be running, and a conversation is usually renamed long after its
   * agents have stopped.
   *
   * `dir` is passed so the CLI looks in the project the session belongs to
   * instead of searching every project directory it knows.
   *
   * Silent on failure by contract. The commonest cause is a session file the
   * user has since deleted, and a conversation's rename must not fail because
   * another program has forgotten about it.
   */
  async renameSession(sessionRef: string, title: string, cwd: string): Promise<void> {
    if (sessionRef === '' || title === '') return
    try {
      /*
       * Resolved first, because the CLI files a project under its real path.
       *
       * A session opened in `/tmp/x` is stored under `-private-tmp-hooky` on
       * macOS, where `/tmp` is a symlink — so passing the path as the user typed
       * it looks in a project directory that does not exist and renames nothing,
       * silently. Caught by watching a rename land nowhere; the alternative is
       * omitting `dir` entirely and having the CLI search every project it knows.
       */
      await renameSession(sessionRef, title, { dir: realpathSync(cwd) })
    } catch {
      // Gone, or a CLI too old to have the function. Neither is the caller's
      // problem: Chorus's own log already holds the name.
    }
  }

  private async closeOpeningProcess(
    tree: OwnedProcessTree,
    graceful?: () => void | Promise<void>
  ): Promise<void> {
    try {
      await tree.stop(graceful)
      this.openingProcesses.delete(tree)
    } catch (error) {
      throw new ProcessCleanupError(
        error instanceof Error ? error.message : String(error),
        () => this.closeOpeningProcess(tree, graceful),
        error
      )
    }
  }

  private async spawn(
    opts: SessionOpts,
    resume: string | undefined,
    fork?: ForkOpts
  ): Promise<ClaudeSession> {
    /*
     * The SDK reports a spawn ENOENT as "the native binary failed to launch —
     * this usually means the binary does not match this system's libc", which
     * points at the wrong thing entirely when the real cause is a missing cwd.
     * Checking here keeps the blame where it belongs.
     */
    if (!existsSync(opts.cwd)) {
      throw new Error(`Working directory does not exist: ${opts.cwd}`)
    }

    /*
     * Same reasoning, one layer out.
     *
     * When the lookup ran and found nothing, `pathToClaudeCodeExecutable` is
     * omitted and the SDK falls back to hunting for its own bundled binary —
     * which `pnpm-workspace.yaml` excludes on purpose, all eight platforms of
     * it, because darwin-arm64 alone unpacks to ~257 MB. What the user is then
     * told is:
     *
     *   Native CLI binary for darwin-arm64 not found. Reinstall
     *   @anthropic-ai/claude-agent-sdk without --omit=optional…
     *
     * Both of which are the wrong thing to do: Chorus drives the installed CLI
     * by design, and reinstalling would add a quarter of a gigabyte to work
     * around a missing PATH entry. Saying so here keeps the blame where it
     * belongs.
     *
     * Only when a resolver was supplied and came back empty. An adapter
     * constructed without one — every test in this package — is asking the SDK
     * to find its own way, and that is not this error.
     */
    if (this.resolveExecutable !== undefined && this.executablePath === undefined) {
      throw new Error(
        'Could not find the claude CLI. Chorus runs the one you have installed rather ' +
          'than shipping its own, so `claude` needs to be on your PATH — check with ' +
          '`which claude`, and install it if it is missing.'
      )
    }

    // canUseTool has to be captured before the session exists, but the SDK
    // only invokes it once the query is running — by which point it is set.
    const holder: {
      session?: ClaudeSession
      processTree?: OwnedProcessTree
      stderr: string
    } = { stderr: '' }

    /*
     * Merged, never replacing. `strictMcpConfig` is deliberately not set — it
     * would make the SDK ignore the user's own `.mcp.json`, settings and
     * plugins, so adding one tool of ours would silently disconnect all of
     * theirs. Same reasoning as `settingSources` being omitted below.
     */
    const readOnly = opts.toolPolicy === 'readOnly'
    const noTools = opts.toolPolicy === 'none'
    const editorServer =
      readOnly || noTools
        ? {}
        : editorMcpServer(this.editorEdit, opts.editorPlace ?? { host: '', root: opts.cwd })
    const transcriptServer = noTools ? undefined : transcriptMcpServer(opts.transcript)
    const projectServer = noTools ? undefined : projectMcpServer(opts.project)
    const progressServer =
      readOnly || noTools || fork !== undefined ? undefined : progressMcpServer(opts.progress)
    const noteServer = noTools
      ? undefined
      : noteMcpServer(
          opts.note === undefined || (!readOnly && (fork === undefined || fork.persist === true))
            ? opts.note
            : { read: opts.note.read }
        )
    const browserServer = noTools
      ? undefined
      : browserMcpServer(
          opts.browser === undefined || (!readOnly && (fork === undefined || fork.persist === true))
            ? opts.browser
            : { read: opts.browser.read }
        )
    const driveServer = noTools
      ? undefined
      : driveMcpServer(
          opts.drive === undefined || (!readOnly && (fork === undefined || fork.persist === true))
            ? opts.drive
            : readOnlyDrive(opts.drive)
        )
    const mcpServers = {
      ...editorServer,
      ...transcriptServer,
      ...projectServer,
      ...progressServer,
      ...noteServer,
      ...browserServer,
      ...driveServer,
    }
    const readableTool = (name: string): boolean =>
      name === 'Read' ||
      name === 'Glob' ||
      name === 'Grep' ||
      (opts.transcript !== undefined && name === READ_TRANSCRIPT_TOOL) ||
      (projectServer !== undefined && PROJECT_TOOL_IDS.has(name)) ||
      (noteServer !== undefined && name === READ_NOTE_TOOL) ||
      (browserServer !== undefined && name === READ_CONSOLE_TOOL) ||
      (driveServer !== undefined && DRIVE_READ_TOOL_IDS.has(name))

    const options: Options = {
      cwd: opts.cwd,
      spawnClaudeCodeProcess: (spec) => {
        const child = spawn(spec.command, spec.args, {
          ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
          env: spec.env,
          signal: spec.signal,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        })
        const rootExited = new Promise<void>((resolve) => {
          child.once('exit', () => {
            resolve()
          })
          child.once('error', () => {
            resolve()
          })
        })
        if (child.pid !== undefined) {
          holder.processTree = ownProcessTree(child.pid, {
            processGroup: process.platform !== 'win32',
            rootExited,
          })
          if (holder.session === undefined) this.openingProcesses.add(holder.processTree)
        }
        child.stderr.on('data', (chunk: Buffer) => {
          holder.stderr = (holder.stderr + chunk.toString()).slice(-8_192)
        })
        child.stderr.on('error', () => undefined)
        return child
      },
      includePartialMessages: true,
      ...(Object.keys(mcpServers).length === 0 ? {} : { mcpServers }),
      /*
       * Hook activity, which was mapped and never arrived.
       *
       * `mapping.ts` has treated `hook_response` since the transcript-fidelity
       * work, and the events are gated on this option — so a `PreToolUse` hook
       * that blocked a tool produced exactly the silence the mapping existed to
       * end. Reading the message union told us the shape and not that nothing
       * would send it; only `Options` says that.
       *
       * Affordable because the mapping is already selective: a hook that
       * succeeded with nothing to say emits nothing, and `hook_started` and
       * `hook_progress` are quiet. What is left is a hook that failed or spoke.
       */
      includeHookEvents: true,
      /*
       * Ask for thinking to be surfaced, or none arrives.
       *
       * `adaptive` is already the default on models that support it — Claude
       * decides when and how much to think — but the *display* is not. Measured
       * over a real turn: nine `agent.message.delta` and zero
       * `agent.reasoning.delta`, so `mapping.ts`'s `delta.thinking` branch never
       * ran and the transcript's "Show thinking" block was unreachable.
       *
       * `summarized` rather than a fixed `budgetTokens`: the budget form is for
       * older models and pins a cost whether or not the turn needs thinking,
       * while adaptive spends nothing on a question that does not warrant it.
       */
      thinking: { type: 'adaptive', display: 'summarized' },
      /*
       * The one moment the transcript and the agent stop agreeing.
       *
       * Claude reports compaction through a hook rather than the message
       * stream, which is why it went unnoticed while codex's `thread/compacted`
       * notification sat unread — two different shapes for the same fact.
       *
       * It matters that both report it. A marker that appears for one agent
       * teaches you to read its absence as "nothing was compacted", which would
       * be wrong every time the other agent did the compacting — worse than
       * having no marker at all.
       *
       * The summary itself is discarded: what a reader needs is where the line
       * falls, and the summary is the agent's own words about a conversation
       * already shown in full above it.
       */
      hooks: {
        ...(readOnly
          ? {
              PreToolUse: [
                {
                  hooks: [
                    (input: HookInput) =>
                      Promise.resolve(
                        input.hook_event_name === 'PreToolUse' && readableTool(input.tool_name)
                          ? {}
                          : {
                              hookSpecificOutput: {
                                hookEventName: 'PreToolUse' as const,
                                permissionDecision: 'deny' as const,
                                permissionDecisionReason:
                                  'Discussion sessions only allow read-only inspection. No files, including plan files, may be changed.',
                              },
                            }
                      ),
                  ],
                },
              ],
            }
          : {}),
        PostCompact: [
          {
            hooks: [
              (input: HookInput) => {
                holder.session?.noteCompacted(
                  input.hook_event_name === 'PostCompact' ? input.trigger : undefined
                )
                return Promise.resolve({ continue: true })
              },
            ],
          },
        ],
      },
      /*
       * Always `default`, so every tool goes through `canUseTool`.
       *
       * This was `acceptEdits` for any profile above read-only, which reads
       * like a convenience and is really a hole: `acceptEdits` makes the CLI
       * auto-accept file edits *without calling the permission callback at
       * all*, so Chorus's policy engine never saw them. Every rule that matches
       * a `fileChange` was dead — including `ask-credential-files`, which meant
       * an agent could write to `.env` or `~/.ssh` with nothing evaluating it,
       * in every profile.
       *
       * Nothing about the felt experience changes, because the profiles already
       * say the same thing and now get to: `workspace-write` carries
       * `allow-file-edits` and `trusted` carries `allow-edits`, both session
       * scope, so an ordinary edit is still auto-allowed — by the rule that was
       * written to allow it, which is the difference. Read-only asks, as it
       * always did.
       *
       * The permission decision belongs to one place. Two of them, one of which
       * silently outranks the other, is how a rule ends up dead without anyone
       * noticing.
       */
      permissionMode: 'default',
      settings: { permissions: { ask: ['Edit', 'Write'] } },
      ...(opts.model === undefined ? {} : { model: opts.model }),
      ...(this.executablePath === undefined
        ? {}
        : { pathToClaudeCodeExecutable: this.executablePath }),
      /*
       * Omitted entirely when this instance inherits, because the field
       * *replaces* the child's environment rather than adding to it — passing
       * `undefined` and passing a partial map are both worse than not passing.
       */
      ...(() => {
        const env = this.childEnv()
        return env === undefined ? {} : { env }
      })(),
      /*
       * The standing instruction, **appended** rather than replacing.
       *
       * The `preset` arm keeps the CLI's own prompt and adds to it, which is
       * what `SessionOpts.instructions` promises: the arm that *replaces*
       * exists on this SDK too and is deliberately unreachable from the port,
       * because nothing above the adapters knows what it would be discarding.
       *
       * **This was the missing half of a documented pair.** `adapter.ts` says
       * "append, in both adapters, or the option means two different things" —
       * Codex implemented it and this did not, so a bilingual conversation was
       * bilingual only when Codex answered. DeepSeek runs on this adapter and
       * so never saw the instruction at all.
       *
       * Omitted entirely when absent or empty, rather than sent blank, so a
       * conversation with no instruction is byte-for-byte the session it was
       * before this existed.
       *
       * **Never on a fork.** `ForkOpts` extends `SessionOpts`, so the field is
       * reachable from an aside — and an aside already carries its own language
       * prompt. Two instructions about how to write, in one context, argue.
       */
      ...(fork !== undefined || opts.instructions === undefined || opts.instructions === ''
        ? {}
        : {
            systemPrompt: {
              type: 'preset' as const,
              preset: 'claude_code' as const,
              append: opts.instructions,
            },
          }),
      ...(resume === undefined ? {} : { resume }),
      /*
       * A branch, not a continuation — and one the CLI must not keep.
       *
       * Both flags together or neither: `forkSession` without
       * `persistSession: false` still writes the branch to disk, and
       * `persistSession: false` without `forkSession` would make the *original*
       * session stop recording, which is the opposite of harmless.
       */
      ...(fork === undefined ? {} : { forkSession: true, persistSession: false }),
      /*
       * `[]` is the SDK's documented isolation mode: no user, project or local
       * settings, so no inherited hooks and no MCP servers. It also drops
       * CLAUDE.md, which is why it is the caller's choice and not a default —
       * see `ForkOpts.inherits`.
       */
      ...(fork?.inherits === 'nothing' ? { settingSources: [] } : {}),
      ...(readOnly
        ? {
            tools: ['Read', 'Glob', 'Grep'],
            settingSources: [],
            strictMcpConfig: true,
            ...(resume === undefined ? { persistSession: false } : {}),
          }
        : {}),
      ...(noTools
        ? {
            tools: [],
            settingSources: [],
            strictMcpConfig: true,
            persistSession: false,
            plugins: [],
            hooks: {},
            settings: { disableAllHooks: true },
            includeHookEvents: false,
          }
        : {}),
      canUseTool: (toolName, input, options) => {
        if (noTools) {
          return Promise.resolve<PermissionResult>({
            behavior: 'deny',
            message: 'This session does not allow tools.',
          })
        }
        if (readOnly) {
          return Promise.resolve<PermissionResult>(
            readableTool(toolName)
              ? { behavior: 'allow', updatedInput: input }
              : {
                  behavior: 'deny',
                  message:
                    'Discussion sessions only allow read-only inspection. No files, including plan files, may be changed.',
                }
          )
        }
        if (
          toolName === READ_TRANSCRIPT_TOOL ||
          (projectServer !== undefined && PROJECT_TOOL_IDS.has(toolName)) ||
          (progressServer !== undefined && toolName === REPORT_PROGRESS_TOOL) ||
          (noteServer !== undefined && NOTE_TOOL_IDS.has(toolName)) ||
          (driveServer !== undefined && DRIVE_TOOL_IDS.has(toolName)) ||
          (browserServer !== undefined && BROWSER_TOOL_IDS.has(toolName))
        ) {
          return Promise.resolve<PermissionResult>({ behavior: 'allow', updatedInput: input })
        }
        const session = holder.session
        if (session === undefined) {
          // Fail closed: a permission we cannot route is a permission we deny.
          return Promise.resolve<PermissionResult>({
            behavior: 'deny',
            message: 'Session not ready',
          })
        }
        return session.handlePermission(toolName, input, options)
      },
    }

    const inbox = new AsyncQueue<unknown>()
    const factory =
      this.createQuery ??
      ((o: Options, prompt: AsyncIterable<unknown>) =>
        query({ prompt: prompt as never, options: o }))

    let q: Query
    try {
      q = factory(options, inbox)
    } catch (error) {
      if (holder.processTree !== undefined) {
        await this.closeOpeningProcess(holder.processTree, () => {
          inbox.close()
        })
      }
      throw error
    }
    const session = new ClaudeSession(
      resume ?? '',
      q,
      inbox,
      this.approvalTtlMs,
      this.now,
      this.id,
      this.models,
      noTools
        ? (closed) => {
            this.auxiliarySessions.delete(closed)
          }
        : undefined,
      () => holder.processTree,
      () => holder.stderr
    )
    if (transcriptServer !== undefined) session.transcriptTool = 'registered'
    holder.session = session
    if (holder.processTree !== undefined) this.openingProcesses.delete(holder.processTree)

    // Not awaited: the caller wants a session, not a quota. It fills the
    // account panel a few seconds later, or never, and either is fine.
    if (noTools) this.auxiliarySessions.add(session)
    else {
      session.primeLimits()
      this.sessions.push(session)
    }
    return session
  }
}
