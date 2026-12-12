import { newProjectId, type ProjectId } from '@chorus/shared'
import { z } from 'zod'
import type { Database } from './port.js'
import {
  RepoSettingsStore,
  type RepoFolder,
  type RepoPortRole,
  type WorktreeSetup,
} from './repos.js'

/**
 * The Project, and why it is not in the event log.
 *
 * Phase 2's durable invariant is that a Project owns the development environment
 * and a Conversation belongs to exactly one Project. Conversation messages and
 * agent actions stay append-only, because their value is that they happened.
 * A project's name, root and last-opened time are none of those things — they
 * are current facts that get corrected, and replaying a rename from the log to
 * discover today's name would be ceremony over a single mutable row.
 *
 * So: `events` remains the log, and this is ordinary application state beside it
 * in the same database and the same transaction boundary.
 */
export interface Project {
  readonly id: ProjectId
  readonly name: string
  readonly host: string
  /**
   * The path as the person gave it — what a dialog returned, what the rail
   * shows. Kept separate from `canonicalRoot` so the UI can display the
   * directory somebody chose rather than the symlink target behind it.
   */
  readonly root: string
  /** The filesystem's own answer for `root`, symlinks resolved. */
  readonly canonicalRoot: string
  /** A `.code-workspace`, or null for a plain folder. */
  readonly workspaceFile: string | null
  readonly agentCwd: string | null
  readonly createdAt: number
  readonly lastOpenedAt: number
  /**
   * What agents in this project may do, for every conversation in it.
   *
   * A profile is an answer about a *place* — "agents may write in this
   * repository" — so it belongs to the directory rather than to whichever
   * conversation happened to be asked first. Null means the project has never
   * been asked and the caller's default applies; the store does not know what
   * that default is and must not invent one.
   */
  readonly profileId: string | null
  /**
   * The cast, and **null is not an empty cast**.
   *
   * Null is "never asked", which is every project that predates this column.
   * An empty array is a project somebody deliberately emptied. Collapsing the
   * two would silently re-add the default agents to the second one.
   */
  readonly agentIds: readonly string[] | null
  /**
   * Where the person put this tile in the rail — **an arrangement, not a fact
   * about use.**
   *
   * `lastOpenedAt` still records when the project was last opened and is still
   * written; it simply no longer decides the rail, because a list that re-sorts
   * itself when you use it is a list you cannot arrange. Null is only reachable
   * in a hand-edited database: migration 6 backfills every existing row and
   * `create` assigns the next value.
   */
  readonly sortOrder: number | null
  /**
   * The person's own scratchpad for this project — what is pending, what to
   * check after something.
   *
   * Free text, and the store has no opinion about what is in it. It is not
   * trimmed and not validated: a note is for its writer, and a registry that
   * tidied one would be editing something nobody asked it to read.
   *
   * `''` is a note that was emptied. Null is one never written. Nothing depends
   * on the difference yet — see migration 7 for why it is kept anyway.
   */
  readonly notes: string | null
  /**
   * How big that note's panel was left, as fractions of the window.
   *
   * Beside the note rather than in the workspace layout, because it is a fact
   * about this project's note and follows it: forget the project and the box it
   * was read in goes with it. Null for either axis means never dragged, which is
   * what leaves the stylesheet's own ceiling in charge — see `NOTE_SIZE`.
   */
  readonly noteWidth: number | null
  readonly noteHeight: number | null
  readonly trafficOrigin: string | null
  readonly trafficPort: number | null
  readonly trafficAccess: TrafficAccess
  readonly trafficEnvVar: string | null
  readonly runCommands: RunCommands | null
  readonly devPort: number | null
}

export const RunCommand = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(40),
  command: z.string().trim().min(1).max(500),
})
export type RunCommand = z.infer<typeof RunCommand>

export const RunCommands = z
  .object({
    version: z.literal(1),
    defaultId: z.string().min(1).max(64),
    commands: z.array(RunCommand).min(1).max(12),
  })
  .refine(
    (value) => new Set(value.commands.map((each) => each.id)).size === value.commands.length,
    { message: 'command ids must be unique' }
  )
  .refine((value) => value.commands.some((each) => each.id === value.defaultId), {
    message: 'defaultId must name a saved command',
  })
export type RunCommands = z.infer<typeof RunCommands>

export const TrafficAccesses = z.enum(['loopback', 'lan'])
export type TrafficAccess = z.infer<typeof TrafficAccesses>

/**
 * What a project's listener is open to before anybody has said otherwise, and
 * the value migration 18 gives every row that predates the choice.
 *
 * Not the same question as `trafficAccessOf`'s fallback one screen down, which
 * decides what to do with a value the column's own CHECK should have made
 * impossible: a default is what a project gets, a fallback is what an
 * unreadable one gets, and the narrow answer is right for the second.
 */
const DEFAULT_TRAFFIC_ACCESS: TrafficAccess = 'lan'

export interface TrafficLegacyImport {
  readonly completed: boolean
  readonly assignedProjectId: ProjectId | null
  readonly candidate: LegacyTrafficCandidate | null
  readonly error: string | null
}

export interface LegacyTrafficCandidate {
  readonly origin: string | null
  readonly port: number | null
  readonly access: TrafficAccess
}

/**
 * Whether two paths differing only in case are the same directory.
 *
 * **This is a property of the volume, not of the operating system**, and the
 * default below is a guess that is wrong on real machines: macOS ships
 * case-insensitive HFS+/APFS by default but case-sensitive APFS is a supported
 * choice, and a case-sensitive volume can be mounted anywhere on any platform.
 * Guessing from `process.platform` is therefore a heuristic, and it is exposed
 * as an option so the caller can replace it with something that actually asked
 * the filesystem.
 *
 * The failure it guards against is worth naming: fold when the volume is
 * case-sensitive and two genuinely different directories collide, so the second
 * Add Project silently opens the first. Do not fold when it is insensitive and
 * one directory can be added twice under different spellings, each with its own
 * id, workbench and conversations.
 */
export function platformCaseSensitivity(platform: string = process.platform): boolean {
  return platform !== 'darwin' && platform !== 'win32'
}

/**
 * The value uniqueness is enforced on.
 *
 * Trailing separators go first, because `/a/b` and `/a/b/` are one directory and
 * a dialog will return either. The root path itself is the exception — folding
 * `/` to the empty string would make every root collide with every other.
 */
export function canonicalKey(canonicalRoot: string, caseSensitive: boolean): string {
  const stripped = canonicalRoot.replace(/[/\\]+$/, '')
  const withoutTrailing = stripped === '' ? canonicalRoot.slice(0, 1) : stripped
  return caseSensitive ? withoutTrailing : withoutTrailing.toLowerCase()
}

/**
 * Thrown rather than returned, matching `EventStore`, and carrying the project
 * that already holds the directory.
 *
 * The id is on the error because the caller's next move is almost always to open
 * that project instead — "you already have this folder" is a redirect, not a
 * dead end, and making it one would force a second lookup to find out where to go.
 */
export class DuplicateProjectRootError extends Error {
  constructor(
    readonly canonicalRoot: string,
    readonly existingProjectId: ProjectId
  ) {
    super(`A project already exists for ${canonicalRoot}`)
    this.name = 'DuplicateProjectRootError'
  }
}

export class UnknownProjectError extends Error {
  constructor(readonly projectId: string) {
    super(`No project with id ${projectId}`)
    this.name = 'UnknownProjectError'
  }
}

export class DuplicateTrafficPortError extends Error {
  constructor(
    readonly trafficPort: number,
    readonly existingProjectId: ProjectId
  ) {
    super(`Another project already listens on ${String(trafficPort)}`)
    this.name = 'DuplicateTrafficPortError'
  }
}

export class ReservedTrafficPortError extends Error {
  constructor(readonly trafficPort: number) {
    super(`The shared connection is still holding ${String(trafficPort)}`)
    this.name = 'ReservedTrafficPortError'
  }
}

export class NoFreeTrafficPortError extends Error {
  constructor(
    readonly from: number,
    readonly to: number
  ) {
    super(`Every traffic port from ${String(from)} to ${String(to)} is taken`)
    this.name = 'NoFreeTrafficPortError'
  }
}

export class NoLegacyTrafficError extends Error {
  constructor() {
    super('There is no unassigned shared connection to adopt')
    this.name = 'NoLegacyTrafficError'
  }
}

export class UnknownTrafficOwnershipError extends Error {
  constructor() {
    super('A saved connection is on a port that could not be read, so no project may take one')
    this.name = 'UnknownTrafficOwnershipError'
  }
}

export class UnresolvedLegacyTrafficError extends Error {
  constructor() {
    super('The saved connection could not be read, so it cannot be assigned yet')
    this.name = 'UnresolvedLegacyTrafficError'
  }
}

export const LOCAL_HOST = ''

const HOST_NAME = /^[a-z0-9][a-z0-9._@-]*$/

const ProjectHost = z
  .string()
  .refine((host) => host === LOCAL_HOST || HOST_NAME.test(host.trim().toLowerCase()), {
    message: 'Not a usable project host',
  })
  .transform((host) => host.trim().toLowerCase())

export function remoteProjectHost(host: string): string {
  const parsed = ProjectHost.safeParse(host)
  if (!parsed.success || parsed.data === LOCAL_HOST) {
    throw new Error(`Not a usable remote host: ${host}`)
  }
  return parsed.data
}

/*
 * Validated because two of these fields are typed by a person and one comes from
 * a file dialog. `trim` on the name so a project called " " cannot exist and then
 * render as an empty row nobody can identify.
 */
const CreateProjectInput = z.object({
  name: z.string().trim().min(1),
  host: ProjectHost,
  root: z.string().min(1),
  canonicalRoot: z.string().min(1),
  workspaceFile: z.string().min(1).nullable().default(null),
  agentCwd: z.string().min(1).nullable().default(null),
  now: z.number().int().nonnegative(),
})
export type CreateProjectInput = z.input<typeof CreateProjectInput>

const TrafficPort = z.number().int().min(1).max(65535)

const TrafficEnvVar = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const SavedTrafficPort = z.number().int().min(0).max(65535).nullable()
const TRAFFIC_PORT_SPAN = 1_000

const TrafficOrigin = z.string().trim().min(1).refine(usableTrafficOrigin, {
  message:
    'A traffic origin must be http or https at its root, without credentials, query or fragment',
})

export function usableTrafficOrigin(raw: string): boolean {
  let origin: URL
  try {
    origin = new URL(raw)
  } catch {
    return false
  }
  return (
    (origin.protocol === 'http:' || origin.protocol === 'https:') &&
    origin.pathname === '/' &&
    origin.username === '' &&
    origin.password === '' &&
    origin.search === '' &&
    origin.hash === ''
  )
}

const RelocateProjectInput = z.object({
  root: z.string().min(1),
  canonicalRoot: z.string().min(1),
  workspaceFile: z.string().min(1).nullable().default(null),
})
export type RelocateProjectInput = z.input<typeof RelocateProjectInput>

interface ProjectRow {
  id: string
  name: string
  host: string
  root: string
  canonical_root: string
  workspace_file: string | null
  agent_cwd: string | null
  permission_profile_id: string | null
  agent_ids: string | null
  created_at: number
  last_opened_at: number
  sort_order: number | null
  notes: string | null
  note_width: number | null
  note_height: number | null
  traffic_origin: string | null
  traffic_env_var: string | null
  traffic_port: number | null
  traffic_access: string
  run_commands: string | null
  dev_port: number | null
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id as ProjectId,
    name: row.name,
    host: row.host,
    root: row.root,
    canonicalRoot: row.canonical_root,
    workspaceFile: row.workspace_file,
    agentCwd: row.agent_cwd,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at,
    profileId: row.permission_profile_id,
    agentIds: parseAgentIds(row.agent_ids),
    sortOrder: row.sort_order,
    notes: row.notes,
    noteWidth: measure(row.note_width),
    noteHeight: measure(row.note_height),
    trafficOrigin: row.traffic_origin,
    trafficEnvVar: row.traffic_env_var,
    trafficPort: measure(row.traffic_port),
    trafficAccess: trafficAccessOf(row.traffic_access),
    runCommands: parseRunCommands(row.run_commands),
    devPort: measure(row.dev_port),
  }
}

function parseRunCommands(raw: string | null): RunCommands | null {
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const checked = RunCommands.safeParse(parsed)
  return checked.success ? checked.data : null
}

const trafficAccessOf = (raw: string): TrafficAccess => {
  const parsed = TrafficAccesses.safeParse(raw)
  return parsed.success ? parsed.data : 'loopback'
}

/**
 * A stored measurement, or null for one that cannot be trusted.
 *
 * SQLite does not enforce a column's type, so a torn write or an edited file can
 * leave a string or a NaN here. Degrading to null puts the default box back;
 * refusing to load the project over it would make one bad number cost the whole
 * project, note included.
 */
function measure(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * A stored cast, or null — and a corrupt value reads as null rather than throwing.
 *
 * This column is written only by `setAgents`, so a malformed one means the file
 * was edited or a write was torn. Refusing to load the project over it would
 * make a bad string unrecoverable through the app; degrading to "never asked"
 * puts the default cast back and lets the person set it again.
 */
function parseAgentIds(raw: string | null): readonly string[] | null {
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    // No assertion needed: `every` with a `typeof` test narrows the array through
    // its inferred type predicate, so `parsed` is already `string[]` here.
    return parsed.every((id) => typeof id === 'string') ? parsed : null
  } catch {
    return null
  }
}

const PROJECT_SELECT = `
  SELECT p.id, p.name, p.host, p.root, p.canonical_root, p.workspace_file, p.agent_cwd,
         p.permission_profile_id, p.agent_ids, p.created_at, p.last_opened_at, p.sort_order,
         p.notes, p.note_width, p.note_height,
         r.traffic_origin, t.port AS traffic_port,
         COALESCE(r.traffic_access, '${DEFAULT_TRAFFIC_ACCESS}') AS traffic_access,
         r.traffic_env_var, r.run_commands, d.port AS dev_port
    FROM projects p
    LEFT JOIN repos r ON r.host = p.host AND r.canonical_key = p.canonical_key
    LEFT JOIN repo_ports t
           ON t.host = p.host AND t.canonical_key = p.canonical_key AND t.role = 'traffic'
    LEFT JOIN repo_ports d
           ON d.host = p.host AND d.canonical_key = p.canonical_key AND d.role = 'dev'`

const FOLDER_SETTINGS_SELECT = `
  SELECT r.traffic_origin, t.port AS traffic_port,
         COALESCE(r.traffic_access, '${DEFAULT_TRAFFIC_ACCESS}') AS traffic_access,
         r.traffic_env_var, r.run_commands, d.port AS dev_port
    FROM (SELECT @host AS host, @key AS canonical_key) f
    LEFT JOIN repos r ON r.host = f.host AND r.canonical_key = f.canonical_key
    LEFT JOIN repo_ports t
           ON t.host = f.host AND t.canonical_key = f.canonical_key AND t.role = 'traffic'
    LEFT JOIN repo_ports d
           ON d.host = f.host AND d.canonical_key = f.canonical_key AND d.role = 'dev'`

export type FolderSettings = Pick<
  Project,
  'trafficOrigin' | 'trafficEnvVar' | 'trafficPort' | 'trafficAccess' | 'runCommands' | 'devPort'
>

export interface TrafficConfigInput {
  readonly trafficOrigin?: string | null
  readonly trafficPort?: number | null
  readonly trafficAccess?: TrafficAccess
  readonly trafficEnvVar?: string | null
}

interface FolderTraffic {
  readonly origin: string | null
  readonly port: number | null
  readonly access: TrafficAccess
  readonly envVar: string | null
}

type FolderSettingsRow = Pick<
  ProjectRow,
  | 'traffic_origin'
  | 'traffic_env_var'
  | 'traffic_port'
  | 'traffic_access'
  | 'run_commands'
  | 'dev_port'
>

function parentKeyOf(key: string): string | null {
  const posix = key.startsWith('/')
  if (key === '/') return null
  const cut = posix ? key.lastIndexOf('/') : Math.max(key.lastIndexOf('/'), key.lastIndexOf('\\'))
  if (cut < 0 || (!posix && cut === 0)) return null
  const parent = key.slice(0, cut).replace(/[/\\]+$/, '')
  return parent === '' ? key.slice(0, 1) : parent
}

function lastSegmentOf(path: string): string {
  const trimmed = path.replace(path.startsWith('/') ? /\/+$/ : /[/\\]+$/, '')
  const cut = path.startsWith('/')
    ? trimmed.lastIndexOf('/')
    : Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1)
}

function relativeKeyOf(parent: string, key: string): string | null {
  const separators = parent.startsWith('/') ? ['/'] : ['/', '\\']
  for (const separator of separators) {
    const prefix = parent.endsWith(separator) ? parent : `${parent}${separator}`
    if (key.startsWith(prefix) && key.length > prefix.length) return key.slice(prefix.length)
  }
  return null
}

function childRootOf(parentRoot: string, name: string): string {
  const posix = parentRoot.startsWith('/')
  const separator = posix || parentRoot.includes('/') ? '/' : '\\'
  return `${parentRoot.replace(posix ? /\/+$/ : /[/\\]+$/, '')}${separator}${name}`
}

function mergedTraffic(current: FolderSettings, input: TrafficConfigInput): FolderTraffic {
  return {
    origin:
      input.trafficOrigin === undefined
        ? current.trafficOrigin
        : TrafficOrigin.nullable().parse(input.trafficOrigin),
    port:
      input.trafficPort === undefined
        ? current.trafficPort
        : TrafficPort.nullable().parse(input.trafficPort),
    access: TrafficAccesses.parse(input.trafficAccess ?? current.trafficAccess),
    envVar:
      input.trafficEnvVar === undefined
        ? current.trafficEnvVar
        : TrafficEnvVar.nullable().parse(input.trafficEnvVar),
  }
}

/**
 * The project registry — create, find, rename, relocate, forget.
 *
 * Deliberately not part of `EventStore`. They share a `Database` handle and can
 * share a transaction, but the log and the registry answer different questions,
 * and folding projects into the class whose invariant is "an append and its
 * projections land together" would put mutable state inside a guarantee that has
 * nothing to say about it.
 *
 * Nothing here touches the filesystem. `canonicalRoot` is supplied by the caller
 * — main resolves it, because main is the only layer allowed to ask.
 */
export class ProjectStore {
  private readonly caseSensitive: boolean
  private readonly repos: RepoSettingsStore

  constructor(
    private readonly db: Database,
    options: { readonly caseSensitivePaths?: boolean; readonly importSettings?: boolean } = {}
  ) {
    this.caseSensitive = options.caseSensitivePaths ?? platformCaseSensitivity()
    this.repos = new RepoSettingsStore(db)
    if (options.importSettings !== false) this.repos.importFromProjects(Date.now())
  }

  /** The key this store would enforce uniqueness on for a given canonical root. */
  keyFor(canonicalRoot: string): string {
    return canonicalKey(canonicalRoot, this.caseSensitive)
  }

  /**
   * Creates, or refuses because the directory is already a project.
   *
   * The lookup and the insert are one transaction. Without it, two Add Project
   * calls racing on the same folder both see nothing and the second fails on the
   * unique index with a driver-level message instead of the domain's own — and
   * `DuplicateProjectRootError` exists precisely so the caller can offer to open
   * the project that already exists.
   */
  create(input: CreateProjectInput): Project {
    const parsed = CreateProjectInput.parse(input)
    const key = this.keyFor(parsed.canonicalRoot)
    const id = newProjectId()

    const insert = this.db.transaction((): Project => {
      const clash = this.db
        .prepare(`SELECT id FROM projects WHERE host = @host AND canonical_key = @key`)
        .get({ host: parsed.host, key }) as { id: string } | undefined
      if (clash !== undefined) {
        throw new DuplicateProjectRootError(parsed.canonicalRoot, clash.id as ProjectId)
      }
      /*
       * The end of the rail, read inside the same transaction as the insert.
       *
       * Appending rather than going to the top: a new project has no place in an
       * arrangement yet, and pushing it to the front would move every tile the
       * person has already positioned. Read here rather than as a subquery in
       * VALUES so the row we return carries the value we actually wrote.
       */
      const { next } = this.db
        .prepare(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM projects`)
        .get() as { next: number }
      this.db
        .prepare(
          `INSERT INTO projects
             (id, name, host, root, canonical_root, canonical_key, workspace_file, agent_cwd, created_at, last_opened_at, sort_order)
           VALUES
             (@id, @name, @host, @root, @canonicalRoot, @key, @workspaceFile, @agentCwd, @now, @now, @sortOrder)`
        )
        .run({
          id,
          name: parsed.name,
          host: parsed.host,
          root: parsed.root,
          canonicalRoot: parsed.canonicalRoot,
          key,
          workspaceFile: parsed.workspaceFile,
          agentCwd: parsed.agentCwd,
          now: parsed.now,
          sortOrder: next,
        })
      if (this.repos.ready()) return this.require(id)
      return {
        id,
        name: parsed.name,
        host: parsed.host,
        root: parsed.root,
        canonicalRoot: parsed.canonicalRoot,
        workspaceFile: parsed.workspaceFile,
        agentCwd: parsed.agentCwd,
        createdAt: parsed.now,
        lastOpenedAt: parsed.now,
        // Never asked yet. The caller supplies the default cast and profile at
        // the first conversation, and `setProfile`/`setAgents` record an answer.
        profileId: null,
        agentIds: null,
        sortOrder: next,
        // Never written. A new project's pad is empty rather than absent, but
        // the column says which, and `create` has nothing to say here.
        notes: null,
        // Never dragged, so the stylesheet decides how big the pad opens.
        noteWidth: null,
        noteHeight: null,
        trafficOrigin: null,
        trafficPort: null,
        trafficAccess: DEFAULT_TRAFFIC_ACCESS,
        trafficEnvVar: null,
        runCommands: null,
        devPort: null,
      }
    })

    return insert()
  }

  get(projectId: string): Project | null {
    const row = this.db.prepare(`${PROJECT_SELECT} WHERE p.id = @projectId`).get({ projectId }) as
      ProjectRow | undefined
    return row === undefined ? null : toProject(row)
  }

  /**
   * The lookup Add Project makes before it creates anything, and the one that
   * makes "already open this folder" possible rather than a duplicate.
   */
  findByRoot(input: { readonly host: string; readonly canonicalRoot: string }): Project | null {
    const host = ProjectHost.parse(input.host)
    const row = this.db
      .prepare(`${PROJECT_SELECT} WHERE p.host = @host AND p.canonical_key = @key`)
      .get({ host, key: this.keyFor(input.canonicalRoot) }) as ProjectRow | undefined
    return row === undefined ? null : toProject(row)
  }

  /**
   * The person's own arrangement, top to bottom.
   *
   * This was `last_opened_at DESC`, which meant opening a project moved its tile
   * — so no arrangement could survive being used, and the rail's own comment said
   * a move would have nowhere to write. `sort_order` **replaces** recency rather
   * than layering over it: two rules where one silently undoes the other is worse
   * than either alone.
   *
   * The old columns stay on as tie-breakers. They are reached only by a null
   * `sort_order`, which migration 6 and `create` between them make unreachable —
   * they cost nothing and they keep a hand-edited database deterministic instead
   * of letting SQLite choose.
   */
  list(): readonly Project[] {
    const rows = this.db
      .prepare(
        `${PROJECT_SELECT}
          ORDER BY p.sort_order IS NULL, p.sort_order ASC, p.last_opened_at DESC, p.created_at DESC`
      )
      .all() as ProjectRow[]
    return rows.map(toProject)
  }

  /**
   * Moves a project to sit immediately before another, or to the end.
   *
   * **This was a swap, and the swap was the wrong model.** Two rows traded
   * `sort_order` and nothing else moved, which is cheap and is not what dragging
   * a card means: dragging the last tile to the top swapped it with the first
   * and left everything between untouched, so one gesture produced two moves and
   * the list you were looking at was not the list you were arranging. Insertion
   * is what the gesture already looks like — the cards make room, and the one
   * you are holding goes where the gap is.
   *
   * **Still named by project, never by index**, which is the property the swap
   * had that is worth keeping. An index would be the shell's opinion about a
   * list this store owns, and the rail redraws from a pushed array — so a drag
   * that started before the last push would move the wrong tile in silence.
   * `beforeId` names the neighbour; a stale one is a project that still exists
   * and the move simply lands somewhere reasonable, or it has been forgotten and
   * the call is refused.
   *
   * `null` means the end of the list, which is the one position no neighbour can
   * name.
   *
   * **Renumbering the whole list, in one transaction.** The alternative — giving
   * the moved row a fractional or midpoint value — avoids touching its
   * neighbours and eventually runs out of room between two integers, at which
   * point it has to renumber anyway. A rail holds a handful of projects; the
   * write is one statement per row, and doing it whole means the column always
   * reads `0..n-1` with no gaps for a later reader to interpret.
   */
  moveOrder(projectId: string, beforeId: string | null): void {
    if (projectId === beforeId) return
    const move = this.db.transaction((): void => {
      this.require(projectId)
      if (beforeId !== null) this.require(beforeId)

      /*
       * Sequenced from `list()` rather than from the raw column, so a null
       * `sort_order` — only reachable in a hand-edited database — is resolved
       * into a real position by the same ordering the rail sees, instead of
       * being written back as null.
       */
      /*
       * Widened to `string`, because the ids being placed came off an IPC
       * request and are strings until this method has proved they exist. The
       * `require` calls above are that proof; carrying `ProjectId` through here
       * would only mean asserting it back on the two arguments.
       */
      const current: string[] = this.list().map((project) => project.id)
      const without = current.filter((id) => id !== projectId)
      const at = beforeId === null ? without.length : without.indexOf(beforeId)
      /*
       * A `beforeId` that is not in the list can only mean it was forgotten
       * between the drag starting and the drop — `require` above has already
       * refused a truly unknown one. Appending is the safe reading: the person
       * dragged towards something that is no longer there, and the end is where
       * that gesture was heading.
       */
      const index = at === -1 ? without.length : at
      const ordered = [...without.slice(0, index), projectId, ...without.slice(index)]

      const set = this.db.prepare(`UPDATE projects SET sort_order = @order WHERE id = @projectId`)
      ordered.forEach((id, order) => {
        set.run({ order, projectId: id })
      })
    })
    move()
  }

  rename(projectId: string, name: string): Project {
    const clean = z.string().trim().min(1).parse(name)
    const changed = this.db
      .prepare(`UPDATE projects SET name = @name WHERE id = @projectId`)
      .run({ name: clean, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  /**
   * Moving a project to a different directory, which is one explicit operation
   * by design.
   *
   * A conversation cannot change its own cwd, so this is the only way a root ever
   * moves, and it moves for every conversation under the project at once. It can
   * still collide: the destination may already be somebody else's project, and
   * that is refused with the same error Add Project raises.
   *
   * **Stopping and restarting the workbench and agent processes is the caller's
   * job.** This function changes a row. Anything already running against the old
   * root keeps running against the old root until something restarts it, and a
   * store that pretended otherwise would be lying about what a database write can do.
   */
  relocate(projectId: string, input: RelocateProjectInput): Project {
    const parsed = RelocateProjectInput.parse(input)
    const key = this.keyFor(parsed.canonicalRoot)

    const move = this.db.transaction((): void => {
      const existing = this.db
        .prepare(
          `SELECT id, host, canonical_key, canonical_root FROM projects WHERE id = @projectId`
        )
        .get({ projectId }) as
        { id: string; host: string; canonical_key: string; canonical_root: string } | undefined
      if (existing === undefined) throw new UnknownProjectError(projectId)
      const host = existing.host
      const children = this.childFolders(host, existing.canonical_key).map((child) => ({
        key: child,
        held: this.heldByAnother(host, child, projectId),
      }))

      const clash = this.db
        .prepare(
          `SELECT id FROM projects
            WHERE host = @host AND canonical_key = @key AND id <> @projectId`
        )
        .get({ host, key, projectId }) as { id: string } | undefined
      if (clash !== undefined) {
        throw new DuplicateProjectRootError(parsed.canonicalRoot, clash.id as ProjectId)
      }

      this.db
        .prepare(
          `UPDATE projects
              SET root = @root,
                  canonical_root = @canonicalRoot,
                  canonical_key = @key,
                  workspace_file = @workspaceFile
            WHERE id = @projectId`
        )
        .run({
          root: parsed.root,
          canonicalRoot: parsed.canonicalRoot,
          key,
          workspaceFile: parsed.workspaceFile,
          projectId,
        })
      const to = { key, root: parsed.canonicalRoot }
      const fromKey = existing.canonical_key
      if (fromKey !== key && this.heldByAnother(host, fromKey, projectId)) {
        this.repos.copy(host, fromKey, to)
      } else {
        this.repos.move(host, fromKey, to)
      }
      if (fromKey === key) return
      for (const child of children) {
        if (child.key === key) continue
        const stored = this.repos.rootOf(host, child.key)
        const rest =
          (stored === null ? null : relativeKeyOf(existing.canonical_root, stored)) ??
          relativeKeyOf(fromKey, child.key) ??
          lastSegmentOf(stored ?? child.key)
        const root = childRootOf(parsed.canonicalRoot, rest)
        const target = { key: this.keyFor(root), root }
        if (child.held) this.repos.copy(host, child.key, target)
        else this.repos.move(host, child.key, target)
      }
    })

    move()
    return this.require(projectId)
  }

  /**
   * Records the project's permission profile.
   *
   * **The store does not validate the id.** Which profiles exist is the policy
   * engine's question and it lives in `@chorus/orchestrator`; a check here would
   * be a second copy of that list, drifting. What it does guarantee is that the
   * project exists — writing a profile for a project nobody adopted is a caller
   * bug, and a silent no-op is how that bug reaches a person as "the setting
   * will not stick".
   */
  setProfile(projectId: string, profileId: string | null): Project {
    const changed = this.db
      .prepare(`UPDATE projects SET permission_profile_id = @profileId WHERE id = @projectId`)
      .run({ profileId, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  /**
   * Records the project's cast.
   *
   * Duplicates are folded and order is preserved, because this is a set the UI
   * renders as a list. Passing null clears the answer back to "never asked",
   * which is not the same as passing `[]` — see `Project.agentIds`.
   */
  setAgents(projectId: string, agentIds: readonly string[] | null): Project {
    const value = agentIds === null ? null : JSON.stringify([...new Set(agentIds)])
    const changed = this.db
      .prepare(`UPDATE projects SET agent_ids = @value WHERE id = @projectId`)
      .run({ value, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  /**
   * Records the project's scratchpad.
   *
   * **Stored verbatim.** No trim, no length cap, no markdown parsing — see
   * `Project.notes`. The one thing this does guarantee is the same thing
   * `setProfile` guarantees: that the project exists, so writing a note for a
   * project nobody adopted is a caller bug rather than a silent no-op that
   * reaches a person as "my notes do not save".
   */
  setNotes(projectId: string, notes: string | null): Project {
    const changed = this.db
      .prepare(`UPDATE projects SET notes = @notes WHERE id = @projectId`)
      .run({ notes, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  /**
   * How big the note's panel was left, as fractions of the window.
   *
   * Both axes in one statement, because the corner handle moves both in one
   * gesture and two writes for one drag is two chances to store half of it.
   * Null for either is a real value and means never dragged.
   */
  setNoteSize(projectId: string, width: number | null, height: number | null): Project {
    const changed = this.db
      .prepare(
        `UPDATE projects SET note_width = @width, note_height = @height WHERE id = @projectId`
      )
      .run({ width, height, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  setRunCommands(projectId: string, commands: RunCommands | null): Project {
    const value = commands === null ? null : JSON.stringify(RunCommands.parse(commands))
    const run = this.db.transaction((): Project => {
      this.repos.setRunCommands(this.folderOf(projectId), value)
      return this.require(projectId)
    })
    return run()
  }

  setTrafficConfig(projectId: string, input: TrafficConfigInput): Project {
    const run = this.db.transaction((): void => {
      this.writeTrafficConfig(projectId, mergedTraffic(this.require(projectId), input))
    })
    run()
    return this.require(projectId)
  }

  folderSettings(folder: Pick<RepoFolder, 'host' | 'key'>): FolderSettings {
    const row = this.db
      .prepare(FOLDER_SETTINGS_SELECT)
      .get({ host: folder.host, key: folder.key }) as FolderSettingsRow
    return {
      trafficOrigin: row.traffic_origin,
      trafficEnvVar: row.traffic_env_var,
      trafficPort: measure(row.traffic_port),
      trafficAccess: trafficAccessOf(row.traffic_access),
      runCommands: parseRunCommands(row.run_commands),
      devPort: measure(row.dev_port),
    }
  }

  setDevPort(projectId: string, port: number | null): Project {
    const run = this.db.transaction((): void => {
      this.writeDevPort(this.folderOf(projectId), this.require(projectId).devPort, port)
    })
    run()
    return this.require(projectId)
  }

  setFolderDevPort(folder: RepoFolder, port: number | null): FolderSettings {
    const run = this.db.transaction((): void => {
      this.writeDevPort(folder, this.folderSettings(folder).devPort, port)
    })
    run()
    return this.folderSettings(folder)
  }

  nextFreePort(from: number): number | null {
    if (this.trafficOwnershipUnknown()) return null
    const base = TrafficPort.parse(from)
    const taken = this.reservedPorts()
    for (let port = base; port <= 65_535; port += 1) {
      if (!taken.has(port)) return port
    }
    return null
  }

  setFolderRunCommands(folder: RepoFolder, commands: RunCommands | null): FolderSettings {
    const value = commands === null ? null : JSON.stringify(RunCommands.parse(commands))
    this.repos.setRunCommands(folder, value)
    return this.folderSettings(folder)
  }

  setFolderTrafficConfig(folder: RepoFolder, input: TrafficConfigInput): FolderSettings {
    const run = this.db.transaction((): void => {
      const current = this.folderSettings(folder)
      this.writeFolderTraffic(folder, current.trafficPort, mergedTraffic(current, input))
    })
    run()
    return this.folderSettings(folder)
  }

  legacyTrafficImport(): TrafficLegacyImport {
    const row = this.db
      .prepare(
        `SELECT completed, assigned_project_id, pending_recorded, pending_origin, pending_port,
                pending_access, pending_error
           FROM traffic_legacy_import
          WHERE id = 1`
      )
      .get() as
      | {
          completed: number
          assigned_project_id: string | null
          pending_recorded: number
          pending_origin: string | null
          pending_port: number | null
          pending_access: string | null
          pending_error: string | null
        }
      | undefined
    if (row === undefined) {
      return { completed: false, assignedProjectId: null, candidate: null, error: null }
    }
    return {
      completed: row.completed === 1,
      assignedProjectId: row.assigned_project_id as ProjectId | null,
      candidate:
        row.pending_recorded === 0
          ? null
          : {
              origin: row.pending_origin,
              port: measure(row.pending_port),
              access: trafficAccessOf(row.pending_access ?? ''),
            },
      error: row.pending_error,
    }
  }

  recordLegacyTrafficCandidate(candidate: LegacyTrafficCandidate, error: string | null): boolean {
    const next = {
      origin: TrafficOrigin.nullable().parse(candidate.origin),
      port: SavedTrafficPort.parse(candidate.port),
      access: TrafficAccesses.parse(candidate.access),
      error,
    }
    const run = this.db.transaction((): boolean => {
      if (this.legacyTrafficImport().completed) return false
      if (next.port !== null && next.port > 0) {
        const holder = this.repos.holderOf(next.port)
        if (holder !== null) {
          const project = this.projectAt(holder.host, holder.key)
          throw project === null
            ? new ReservedTrafficPortError(next.port)
            : new DuplicateTrafficPortError(next.port, project)
        }
      }
      this.db
        .prepare(
          `UPDATE traffic_legacy_import
              SET pending_recorded = 1,
                  pending_origin = @origin,
                  pending_port = @port,
                  pending_access = @access,
                  pending_error = @error
            WHERE id = 1`
        )
        .run(next)
      return true
    })
    return run()
  }

  adoptLegacyTraffic(projectId: string): Project {
    const run = this.db.transaction((): void => {
      this.require(projectId)
      const state = this.legacyTrafficImport()
      if (state.error !== null) throw new UnresolvedLegacyTrafficError()
      const candidate = state.candidate
      if (candidate === null) throw new NoLegacyTrafficError()
      if (candidate.port === null) throw new UnknownTrafficOwnershipError()
      this.markLegacyTrafficImport(projectId)
      this.writeTrafficConfig(projectId, {
        origin: candidate.origin,
        port: candidate.port,
        access: candidate.access,
        envVar: null,
      })
    })
    run()
    return this.require(projectId)
  }

  completeLegacyTrafficImport(assignedProjectId: string | null = null): void {
    this.markLegacyTrafficImport(assignedProjectId)
  }

  private markLegacyTrafficImport(assignedProjectId: string | null): void {
    this.db
      .prepare(
        `UPDATE traffic_legacy_import
            SET completed = 1,
                assigned_project_id = @assignedProjectId,
                pending_recorded = 0,
                pending_origin = NULL,
                pending_port = NULL,
                pending_access = NULL,
                pending_error = NULL
          WHERE id = 1`
      )
      .run({ assignedProjectId })
  }

  worktreeSetup(folder: Pick<RepoFolder, 'host' | 'key'>): WorktreeSetup | null {
    return this.repos.setupReady() ? this.repos.setupOf(folder.host, folder.key) : null
  }

  seedWorktree(main: RepoFolder, worktree: RepoFolder, now: number, devFrom: number): boolean {
    if (!this.repos.setupReady()) return false
    const run = this.db.transaction((): boolean => {
      if (this.repos.setupOf(worktree.host, worktree.key).seededAt !== null) return false
      this.repos.seed(main.host, main.key, worktree)
      if (this.trafficOwnershipUnknown()) return false
      const mainTraffic = this.repos.portOf(main.host, main.key, 'traffic')
      if (
        mainTraffic !== null &&
        this.repos.portOf(worktree.host, worktree.key, 'traffic') === null &&
        !this.trafficOwnershipUnknown()
      ) {
        try {
          this.repos.setPort(worktree, 'traffic', this.nextFolderTrafficPort(mainTraffic))
        } catch (error) {
          if (!(error instanceof NoFreeTrafficPortError)) throw error
        }
      }
      if (this.repos.portOf(worktree.host, worktree.key, 'dev') === null) {
        const dev = this.nextFreePort(devFrom)
        if (dev !== null) this.repos.setPort(worktree, 'dev', dev)
      }
      this.repos.markSetup(worktree.host, worktree.key, 'seeded_at', now)
      return true
    })
    return run()
  }

  markWorktreeFiles(worktree: Pick<RepoFolder, 'host' | 'key'>, now: number): void {
    if (this.repos.setupReady()) {
      this.repos.markSetup(worktree.host, worktree.key, 'files_copied_at', now)
    }
  }

  startWorktreeInstall(worktree: Pick<RepoFolder, 'host' | 'key'>, now: number): boolean {
    if (!this.repos.setupReady()) return false
    const run = this.db.transaction((): boolean => {
      if (this.repos.setupOf(worktree.host, worktree.key).installStartedAt !== null) return false
      this.repos.markSetup(worktree.host, worktree.key, 'install_started_at', now)
      return true
    })
    return run()
  }

  nextTrafficPort(projectId: string, from: number): number {
    this.require(projectId)
    return this.nextFolderTrafficPort(from)
  }

  nextFolderTrafficPort(from: number): number {
    if (this.trafficOwnershipUnknown()) throw new UnknownTrafficOwnershipError()
    const base = TrafficPort.parse(from)
    const last = Math.min(base + TRAFFIC_PORT_SPAN - 1, 65_535)
    const taken = this.reservedPorts()
    for (let port = base; port <= last; port += 1) {
      if (!taken.has(port)) return port
    }
    throw new NoFreeTrafficPortError(base, last)
  }

  private reservedPorts(): ReadonlySet<number> {
    const ports = new Set(this.repos.reservedPorts())
    const pending = this.pendingLegacyPort()
    if (pending !== null) ports.add(pending)
    return ports
  }

  private pendingLegacyPort(): number | null {
    const row = this.db
      .prepare(
        `SELECT pending_port FROM traffic_legacy_import
          WHERE id = 1 AND completed = 0 AND pending_port IS NOT NULL`
      )
      .get() as { pending_port: number } | undefined
    if (row === undefined || row.pending_port <= 0) return null
    return row.pending_port
  }

  private trafficOwnershipUnknown(): boolean {
    const state = this.legacyTrafficImport()
    return !state.completed && state.candidate !== null && state.candidate.port === null
  }

  private portRefusal(port: number, folder: RepoFolder, role: RepoPortRole): Error | null {
    const holder = this.repos.holderOf(port)
    const ours = holder?.host === folder.host && holder.key === folder.key
    if (holder !== null && !(ours && holder.role === role)) {
      const project = this.holdingProject(holder.host, holder.key)
      return project === null
        ? new ReservedTrafficPortError(port)
        : new DuplicateTrafficPortError(port, project)
    }
    if (this.pendingLegacyPort() === port) return new ReservedTrafficPortError(port)
    return null
  }

  private holdingProject(host: string, key: string): ProjectId | null {
    const own = this.projectAt(host, key)
    if (own !== null) return own
    const parent = parentKeyOf(key)
    return parent === null ? null : this.projectAt(host, parent)
  }

  private writeDevPort(folder: RepoFolder, current: number | null, next: number | null): void {
    if (next !== null) {
      const port = TrafficPort.parse(next)
      if (port !== current && this.trafficOwnershipUnknown()) {
        throw new UnknownTrafficOwnershipError()
      }
      const refusal = this.portRefusal(port, folder, 'dev')
      if (refusal !== null) throw refusal
    }
    this.repos.setPort(folder, 'dev', next)
  }

  private folderOf(projectId: string): RepoFolder {
    const row = this.db
      .prepare(`SELECT host, canonical_key, canonical_root FROM projects WHERE id = @projectId`)
      .get({ projectId }) as
      { host: string; canonical_key: string; canonical_root: string } | undefined
    if (row === undefined) throw new UnknownProjectError(projectId)
    return { host: row.host, key: row.canonical_key, root: row.canonical_root }
  }

  private heldByAnother(host: string, key: string, projectId: string): boolean {
    const rows = this.db
      .prepare(`SELECT canonical_key FROM projects WHERE host = @host AND id <> @projectId`)
      .all({ host, projectId }) as { canonical_key: string }[]
    const parent = parentKeyOf(key)
    return rows.some(
      (row) =>
        row.canonical_key === key ||
        row.canonical_key === parent ||
        relativeKeyOf(row.canonical_key, key) !== null
    )
  }

  private childFolders(host: string, key: string): string[] {
    return this.repos.keysOn(host).filter((each) => relativeKeyOf(key, each) !== null)
  }

  private projectAt(host: string, key: string): ProjectId | null {
    const row = this.db
      .prepare(`SELECT id FROM projects WHERE host = @host AND canonical_key = @key`)
      .get({ host, key }) as { id: string } | undefined
    return row === undefined ? null : (row.id as ProjectId)
  }

  private writeTrafficConfig(projectId: string, next: FolderTraffic): void {
    this.writeFolderTraffic(this.folderOf(projectId), this.require(projectId).trafficPort, next)
  }

  private writeFolderTraffic(
    folder: RepoFolder,
    currentPort: number | null,
    next: FolderTraffic
  ): void {
    if (next.port !== null) {
      if (next.port !== currentPort && this.trafficOwnershipUnknown()) {
        throw new UnknownTrafficOwnershipError()
      }
      const refusal = this.portRefusal(next.port, folder, 'traffic')
      if (refusal !== null) throw refusal
    }
    this.repos.setTraffic(folder, {
      origin: next.origin,
      access: next.access,
      envVar: next.envVar,
    })
    this.repos.setPort(folder, 'traffic', next.port)
  }

  /**
   * Records that a project was opened.
   *
   * It used to be what the rail ordered on; `sort_order` took that over, because
   * a list that rearranges itself when you use it cannot be arranged. Still
   * written, still true, and still the tie-break under a null `sort_order`.
   */
  touch(projectId: string, now: number): Project {
    const changed = this.db
      .prepare(`UPDATE projects SET last_opened_at = @now WHERE id = @projectId`)
      .run({ now, projectId }).changes
    if (changed === 0) throw new UnknownProjectError(projectId)
    return this.require(projectId)
  }

  /**
   * Forgets a project. **Its conversations and their events are left alone** —
   * they are in the append-only log, and removing a project from the rail is not
   * a claim that the work never happened. Reclaiming them is a separate decision
   * nobody has asked for yet.
   */
  remove(projectId: string): boolean {
    const run = this.db.transaction((): boolean => {
      const folder = this.db
        .prepare(`SELECT host, canonical_key FROM projects WHERE id = @projectId`)
        .get({ projectId }) as { host: string; canonical_key: string } | undefined
      if (folder === undefined) return false
      this.db.prepare(`DELETE FROM projects WHERE id = @projectId`).run({ projectId })
      if (!this.heldByAnother(folder.host, folder.canonical_key, projectId)) {
        this.repos.forget(folder.host, folder.canonical_key)
      }
      for (const child of this.childFolders(folder.host, folder.canonical_key)) {
        if (!this.heldByAnother(folder.host, child, projectId)) {
          this.repos.forget(folder.host, child)
        }
      }
      return true
    })
    return run()
  }

  private require(projectId: string): Project {
    const project = this.get(projectId)
    if (project === null) throw new UnknownProjectError(projectId)
    return project
  }
}
