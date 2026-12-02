import { createHash } from 'node:crypto'
import { parseDiff, parseRemoteUrl, readRemoteUrl } from '@chorus/workspace'
import type { DiffFile, RemoteLocation } from '@chorus/workspace'
import { z } from 'zod'
import type {
  GitReviewFile,
  GitReviewReady,
  GitReviewThread,
  MrRow,
  ReviewVersion,
} from '../shared/git-ipc.js'
import type { GitProviderPort } from './git-box.js'

export type GitLabFailure =
  | 'no-token'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'rate-limited'
  | 'network'
  | 'invalid-response'

export type GitLabResult<T> =
  | { readonly ok: true; readonly value: T; readonly fetchedAt: number }
  | {
      readonly ok: false
      readonly failure: GitLabFailure
      readonly retryAt: number | null
      readonly error?: string
      readonly status?: number
    }

export interface Paged<T> {
  readonly items: T[]
  readonly complete: boolean
}

const FAILURE_BY_STATUS: Readonly<Record<number, GitLabFailure>> = {
  400: 'invalid-response',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  409: 'conflict',
  422: 'invalid-response',
}

const PAGE = 100
const TTL_MS = 60_000
const DETAIL_LIMIT = 40
const DETAIL_CONCURRENCY = 4
const FACTS_BATCH_SIZE = 3
const FACTS_PEOPLE_LIMIT = 10
const DIFF_FALLBACK_STATUSES = new Set([400, 403, 404, 409])

interface CacheEntry {
  readonly project: string
  readonly at: number
  readonly value: unknown
}

interface InflightEntry {
  readonly project: string
  readonly promise: Promise<GitLabResult<unknown>>
}

export function fingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

export class GitLabClient {
  private readonly inflight = new Map<string, InflightEntry>()
  private readonly cache = new Map<string, CacheEntry>()
  private readonly generations = new Map<string, number>()
  private coolUntil = 0

  constructor(
    private readonly host: string,
    private readonly token: string,
    private readonly now: () => number = Date.now,
    private readonly request: typeof fetch = fetch
  ) {}

  get<T>(
    project: string,
    path: string,
    schema: z.ZodType<T>,
    ttlMs: number
  ): Promise<GitLabResult<T>> {
    return this.cached(project, path, ttlMs, () => this.send('GET', path, undefined, schema))
  }

  graphql<T>(
    project: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
    schema: z.ZodType<T>,
    ttlMs: number
  ): Promise<GitLabResult<T>> {
    const body = { query, variables }
    return this.cached(project, `graphql\u0000${JSON.stringify(body)}`, ttlMs, () =>
      this.send('POST', '/graphql', body, schema, 'graphql')
    )
  }

  private cached<T>(
    project: string,
    path: string,
    ttlMs: number,
    run: () => Promise<GitLabResult<T>>
  ): Promise<GitLabResult<T>> {
    const key = `${project}\u0000${path}`
    const cached = this.cache.get(key)
    if (cached !== undefined && this.now() - cached.at < ttlMs) {
      return Promise.resolve({ ok: true, value: cached.value as T, fetchedAt: cached.at })
    }
    const running = this.inflight.get(key)
    if (running !== undefined) return running.promise as Promise<GitLabResult<T>>
    const generation = this.generationOf(project)
    const started = run().then((result) => {
      if (result.ok && this.generationOf(project) === generation) {
        this.cache.set(key, { project, at: result.fetchedAt, value: result.value })
      }
      return result
    })
    this.inflight.set(key, { project, promise: started })
    const release = (): void => {
      if (this.inflight.get(key)?.promise === started) this.inflight.delete(key)
    }
    void started.then(release, release)
    return started
  }

  async getAll<T>(
    project: string,
    path: string,
    item: z.ZodType<T>,
    ttlMs: number,
    maxPages = 20,
    uncached = false
  ): Promise<GitLabResult<Paged<T>>> {
    const items: T[] = []
    let fetchedAt = this.now()
    const separator = path.includes('?') ? '&' : '?'
    for (let page = 1; page <= maxPages; page += 1) {
      const pagePath = `${path}${separator}per_page=${String(PAGE)}&page=${String(page)}`
      const result = uncached
        ? await this.getUncached(pagePath, z.array(item))
        : await this.get(project, pagePath, z.array(item), ttlMs)
      if (!result.ok) return result
      items.push(...result.value)
      fetchedAt = Math.min(fetchedAt, result.fetchedAt)
      if (result.value.length < PAGE) {
        return { ok: true, value: { items, complete: true }, fetchedAt }
      }
    }
    return { ok: true, value: { items, complete: false }, fetchedAt }
  }

  getUncached<T>(path: string, schema: z.ZodType<T>): Promise<GitLabResult<T>> {
    return this.send('GET', path, undefined, schema)
  }

  async write<T>(
    project: string,
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    schema: z.ZodType<T>
  ): Promise<GitLabResult<T>> {
    this.invalidate(project)
    const result = await this.send(method, path, body, schema)
    this.invalidate(project)
    return result
  }

  invalidate(project: string): void {
    this.generations.set(project, this.generationOf(project) + 1)
    for (const [key, entry] of this.cache) {
      if (entry.project === project) this.cache.delete(key)
    }
    for (const [key, entry] of this.inflight) {
      if (entry.project === project) this.inflight.delete(key)
    }
  }

  private generationOf(project: string): number {
    return this.generations.get(project) ?? 0
  }

  private async send<T>(
    method: string,
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
    endpoint: 'rest' | 'graphql' = 'rest'
  ): Promise<GitLabResult<T>> {
    if (this.now() < this.coolUntil) {
      return { ok: false, failure: 'rate-limited', retryAt: this.coolUntil }
    }
    const signal = AbortSignal.timeout(20_000)
    let response: Response
    try {
      const root = endpoint === 'graphql' ? '/api' : '/api/v4'
      response = await this.request(`https://${this.host}${root}${path}`, {
        method,
        headers: {
          ...(endpoint === 'graphql'
            ? { Authorization: `Bearer ${this.token}` }
            : { 'PRIVATE-TOKEN': this.token }),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
        redirect: 'error',
      })
    } catch {
      return { ok: false, failure: 'network', retryAt: null }
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'))
      const until = this.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000
      this.coolUntil = Math.max(this.coolUntil, until)
    }
    if (!response.ok) {
      let error: string | undefined
      try {
        const decoded: unknown = await response.json()
        if (typeof decoded === 'object' && decoded !== null) {
          const record = decoded as Record<string, unknown>
          const value = record['message'] ?? record['error'] ?? record['errors']
          if (typeof value === 'string') error = value
          else if (value !== undefined) error = JSON.stringify(value)
        }
      } catch {
        error = undefined
      }
      return {
        ok: false,
        failure:
          response.status === 429
            ? 'rate-limited'
            : (FAILURE_BY_STATUS[response.status] ?? 'network'),
        retryAt: response.status === 429 ? this.coolUntil : null,
        status: response.status,
        ...(error === undefined ? {} : { error }),
      }
    }
    try {
      const decoded: unknown = response.status === 204 ? null : await response.json()
      const parsed = schema.safeParse(decoded)
      return parsed.success
        ? { ok: true, value: parsed.data, fetchedAt: this.now() }
        : { ok: false, failure: 'invalid-response', retryAt: null }
    } catch {
      return { ok: false, failure: signal.aborted ? 'network' : 'invalid-response', retryAt: null }
    }
  }
}

const Person = z.object({ username: z.string(), name: z.string() })
const User = z.object({ username: z.string() })
const Label = z.object({
  name: z.string(),
  color: z.string().optional(),
  text_color: z.string().optional(),
})

const MrListItem = z.object({
  iid: z.number().int().positive(),
  title: z.string(),
  web_url: z.string(),
  draft: z.boolean(),
  sha: z.string().nullable(),
  source_branch: z.string(),
  target_branch: z.string(),
  source_project_id: z.number().int().nullable(),
  target_project_id: z.number().int(),
  created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  updated_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  user_notes_count: z.number().int().nonnegative(),
  blocking_discussions_resolved: z.boolean(),
  author: Person,
  labels: z.array(Label),
})

const MrDetail = MrListItem.omit({ labels: true }).extend({
  state: z.string(),
  has_conflicts: z.boolean().optional(),
  labels: z.array(z.union([z.string(), Label])).default([]),
  description: z.string().nullable(),
  diff_refs: z
    .object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() })
    .nullable(),
  head_pipeline: z
    .object({
      id: z.number().int(),
      project_id: z.number().int(),
      sha: z.string(),
      status: z.string(),
      web_url: z.string(),
    })
    .nullable(),
})

const MrVersionItem = z.object({ id: z.number().int().positive() })

export const MrDiffItem = z.object({
  old_path: z.string(),
  new_path: z.string(),
  a_mode: z.string(),
  b_mode: z.string(),
  diff: z.string(),
  new_file: z.boolean(),
  renamed_file: z.boolean(),
  deleted_file: z.boolean(),
  collapsed: z.boolean().optional(),
  too_large: z.boolean().optional(),
})

export type MrDiffItem = z.infer<typeof MrDiffItem>

const MrVersion = MrVersionItem.extend({
  head_commit_sha: z.string().nullable(),
  base_commit_sha: z.string().nullable(),
  start_commit_sha: z.string().nullable(),
  state: z.string(),
  real_size: z.union([z.string(), z.number().int().nonnegative()]).nullish(),
  overflow: z.boolean().optional(),
  diffs: z.array(MrDiffItem),
})

const MergeRef = z.object({ commit_id: z.string().regex(/^[0-9a-f]{40}$/) })
const MergeCommit = z.object({ parent_ids: z.array(z.string().regex(/^[0-9a-f]{40}$/)) })
const RepositoryCompare = z.object({
  diffs: z.array(MrDiffItem),
  compare_timeout: z.boolean(),
})

const Discussion = z
  .object({
    id: z.string().min(1),
    notes: z.array(
      z.discriminatedUnion('system', [
        z.object({ system: z.literal(true) }),
        z.object({
          system: z.literal(false),
          id: z.number().int().positive(),
          body: z.string(),
          author: Person,
          created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
          type: z.string().nullish(),
          resolved: z.boolean().optional(),
          position: z
            .object({
              base_sha: z.string().nullish(),
              start_sha: z.string().nullish(),
              head_sha: z.string().nullish(),
              old_path: z.string().nullish(),
              new_path: z.string().nullish(),
              old_line: z.number().int().positive().nullish(),
              new_line: z.number().int().positive().nullish(),
            })
            .nullish(),
        }),
      ])
    ),
  })
  .nullable()
  .catch(null)

const Approvals = z.object({
  approved: z.boolean().optional(),
  approvals_required: z.number().int().nonnegative().nullish(),
  approvals_left: z.number().int().nonnegative().nullish(),
  approved_by: z.array(z.object({ user: Person })),
  user_has_approved: z.boolean().optional(),
  user_can_approve: z.boolean().optional(),
})

const BranchItem = z.object({
  name: z.string(),
  protected: z.boolean(),
  default: z.boolean(),
})

const DIFF_STATS_QUERY = `query($path: ID!, $iids: [String!]) {
  project(fullPath: $path) {
    mergeRequests(iids: $iids, first: ${String(DETAIL_LIMIT)}) {
      nodes { iid diffStatsSummary { additions deletions fileCount } }
    }
  }
}`

const MR_FACTS_QUERY = `query($path: ID!, $iids: [String!]) {
  project(fullPath: $path) {
    mergeRequests(iids: $iids, first: ${String(FACTS_BATCH_SIZE)}) {
      nodes {
        iid approved approvalsLeft
        approvedBy(first: ${String(FACTS_PEOPLE_LIMIT)}) {
          nodes { username name }
          pageInfo { hasNextPage }
        }
        reviewers(first: ${String(FACTS_PEOPLE_LIMIT)}) {
          nodes { username name }
          pageInfo { hasNextPage }
        }
        resolvableDiscussionsCount resolvedDiscussionsCount
        conflicts shouldBeRebased mergeableDiscussionsState
      }
    }
  }
}`

const FactsPeople = z.object({
  nodes: z.array(Person).nullable(),
  pageInfo: z.object({ hasNextPage: z.boolean() }),
})

const MrFactsNode = z
  .object({
    iid: z.string().regex(/^[1-9]\d*$/),
    approved: z.boolean(),
    approvalsLeft: z.number().int().nonnegative().nullable(),
    approvedBy: FactsPeople.nullable(),
    reviewers: FactsPeople.nullable(),
    resolvableDiscussionsCount: z.number().int().nonnegative().nullable(),
    resolvedDiscussionsCount: z.number().int().nonnegative().nullable(),
    conflicts: z.boolean(),
    shouldBeRebased: z.boolean(),
    mergeableDiscussionsState: z.boolean().nullable(),
  })
  .nullable()
  .catch(null)

const MrFactsReply = z.object({
  data: z
    .object({
      project: z
        .object({
          mergeRequests: z.object({ nodes: z.array(MrFactsNode).nullable() }).nullable(),
        })
        .nullable(),
    })
    .nullable(),
  errors: z.array(z.unknown()).max(0).optional(),
})

const DiffStatsReply = z.object({
  data: z
    .object({
      project: z
        .object({
          mergeRequests: z.object({
            nodes: z.array(
              z.object({
                iid: z.string(),
                diffStatsSummary: z
                  .object({
                    additions: z.number().int().nonnegative(),
                    deletions: z.number().int().nonnegative(),
                    fileCount: z.number().int().nonnegative(),
                  })
                  .nullable(),
              })
            ),
          }),
        })
        .nullable(),
    })
    .nullable(),
})

export interface GitLabReviewFile {
  readonly raw: MrDiffItem
  readonly summary: GitReviewFile
}

export interface GitLabReviewSnapshot {
  readonly mr: GitReviewReady['mr']
  readonly version: ReviewVersion
  readonly notes: number
  readonly pipeline: MrRow['pipeline']
  readonly approvals: GitReviewReady['approvals']
  readonly files: GitLabReviewFile[]
  readonly threads: GitReviewThread[]
  readonly complete: boolean
}

export function hunksOf(file: MrDiffItem): DiffFile | null {
  const head = ['diff --git a/file b/file']
  if (file.new_file) head.push(`new file mode ${file.b_mode}`)
  if (file.deleted_file) head.push(`deleted file mode ${file.a_mode}`)
  const parsed = parseDiff(`${head.join('\n')}\n${file.diff}`)[0]
  return parsed === undefined ? null : { ...parsed, path: file.new_path, oldPath: file.old_path }
}

export function positionFor(
  version: ReviewVersion,
  file: MrDiffItem,
  side: 'original' | 'modified',
  line: number,
  commentable: boolean
): Record<string, string | number> | null {
  if (!commentable || !Number.isSafeInteger(line) || line <= 0) return null
  if ((file.new_file && side === 'original') || (file.deleted_file && side === 'modified')) {
    return null
  }
  const parsed = hunksOf(file)
  if (parsed === null || parsed.binary || file.collapsed || file.too_large) return null
  const position: Record<string, string | number> = {
    position_type: 'text',
    base_sha: version.baseSha,
    start_sha: version.startSha,
    head_sha: version.headSha,
    old_path: file.old_path,
    new_path: file.new_path,
  }
  let offset = 0
  for (const hunk of parsed.hunks) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header)
    if (header === null) return null
    const before = Number(header[1])
    const beforeCount = Number(header[2] ?? 1)
    const after = Number(header[3])
    const afterCount = Number(header[4] ?? 1)
    const start = side === 'original' ? before : after
    const count = side === 'original' ? beforeCount : afterCount
    if (line < start || (count === 0 && line === start)) break
    if (count > 0 && line < start + count) {
      const at = hunk.lines.find((entry) =>
        side === 'original' ? entry.before === line : entry.after === line
      )
      if (at === undefined) return null
      if (at.before !== undefined) position['old_line'] = at.before
      if (at.after !== undefined) position['new_line'] = at.after
      return position
    }
    const delta = after + Math.max(0, afterCount - 1) - before - Math.max(0, beforeCount - 1)
    offset = side === 'original' ? delta : -delta
  }
  const other = line + offset
  if (!Number.isSafeInteger(other) || other <= 0) return null
  position['old_line'] = side === 'original' ? line : other
  position['new_line'] = side === 'modified' ? line : other
  return position
}

function labelsOf(labels: readonly (string | z.infer<typeof Label>)[]): MrRow['labels'] {
  return labels.map((value) => {
    const label: z.infer<typeof Label> = typeof value === 'string' ? { name: value } : value
    return {
      name: label.name,
      color:
        label.color !== undefined && /^#[0-9a-fA-F]{3,8}$/.test(label.color) ? label.color : null,
      textColor:
        label.text_color !== undefined && /^#[0-9a-fA-F]{3,8}$/.test(label.text_color)
          ? label.text_color
          : null,
    }
  })
}

function pipelineOf(pipeline: z.infer<typeof MrDetail>['head_pipeline']): MrRow['pipeline'] {
  return pipeline === null
    ? null
    : {
        id: pipeline.id,
        projectId: pipeline.project_id,
        status: pipeline.status,
        webUrl: pipeline.web_url,
      }
}

interface DirectoryDeps {
  readonly token: (host: string) => string | null
  readonly now?: () => number
  readonly request?: typeof fetch
}

interface AccountClient {
  readonly fingerprint: string
  readonly client: GitLabClient
  user: Promise<GitLabResult<z.infer<typeof User>>> | null
  userFailure: GitLabFailure | null
}

interface Requests {
  rows: Omit<MrRow, 'elsewhere' | 'reviewed'>[]
  complete: boolean
  username: string
  protectedBranches: string[]
  defaultBranch: string | null
}
type Failure = Extract<GitLabResult<never>, { readonly ok: false }>

export class GitLabDirectory implements GitProviderPort {
  private readonly clients = new Map<string, AccountClient>()
  private readonly waiting: (() => void)[] = []
  private activeDetails = 0
  private readonly now: () => number
  private readonly request: typeof fetch

  constructor(private readonly deps: DirectoryDeps) {
    this.now = deps.now ?? Date.now
    this.request = deps.request ?? fetch
  }

  handles(host: string): boolean {
    return host === 'gitlab.com'
  }

  connected(host: string): boolean {
    return this.clientOf(host) !== null
  }

  identity(host: string): string | null {
    return this.clientOf(host)?.fingerprint ?? null
  }

  async requestOf(
    cwd: string,
    iid: number
  ): Promise<{ fork: boolean; sourceBranch: string } | null> {
    const origin = await readRemoteUrl({ cwd, remote: 'origin' })
    if (!origin.ok) return null
    const location = parseRemoteUrl(origin.value)
    if (location === null) return null
    const account = this.clientOf(location.host)
    if (account === null) return null
    const detail = await this.detail(location, account, encodeURIComponent(location.path), iid)
    if (!detail.ok || this.changed(location.host, account) !== null) return null
    return {
      fork: detail.value.source_project_id !== detail.value.target_project_id,
      sourceBranch: detail.value.source_branch,
    }
  }

  invalidate(location: RemoteLocation): void {
    const account = this.clientOf(location.host)
    if (account === null) return
    account.client.invalidate(encodeURIComponent(location.path))
    if (account.userFailure !== null) {
      account.user = null
      account.userFailure = null
    }
  }

  latestVersion(location: RemoteLocation, iid: number): Promise<GitLabResult<number | null>> {
    const account = this.clientOf(location.host)
    if (account === null) {
      return Promise.resolve({ ok: false, failure: 'no-token', retryAt: null })
    }
    return this.latestVersionOf(location, account, encodeURIComponent(location.path), iid)
  }

  async writeReview(
    location: RemoteLocation,
    iid: number,
    method: 'POST' | 'PUT',
    suffix: string,
    body: unknown
  ): Promise<GitLabResult<unknown>> {
    const account = this.clientOf(location.host)
    if (account === null) return { ok: false, failure: 'no-token', retryAt: null }
    const project = encodeURIComponent(location.path)
    const result = await account.client.write(
      project,
      method,
      `/projects/${project}/merge_requests/${String(iid)}${suffix}`,
      body,
      z.unknown()
    )
    return this.changed(location.host, account) ?? result
  }

  async review(
    location: RemoteLocation,
    iid: number,
    fresh = false
  ): Promise<
    GitLabResult<{ kind: 'preparing' } | { kind: 'ready'; snapshot: GitLabReviewSnapshot }>
  > {
    const account = this.clientOf(location.host)
    if (account === null) return { ok: false, failure: 'no-token', retryAt: null }
    if (account.userFailure !== null) {
      account.user = null
      account.userFailure = null
    }
    const project = encodeURIComponent(location.path)
    const latest = await this.latestVersionOf(location, account, project, iid)
    const switched = this.changed(location.host, account)
    if (switched !== null) return switched
    if (!latest.ok) return latest
    if (latest.value === null) {
      return { ok: true, value: { kind: 'preparing' }, fetchedAt: latest.fetchedAt }
    }
    const root = `/projects/${project}/merge_requests/${String(iid)}`
    const [versioned, detail, discussions, approvals, user] = await Promise.all([
      account.client.get(project, `${root}/versions/${String(latest.value)}`, MrVersion, TTL_MS),
      this.detail(location, account, project, iid),
      account.client.getAll(project, `${root}/discussions`, Discussion, TTL_MS, 20, fresh),
      fresh
        ? account.client.getUncached(`${root}/approvals`, Approvals)
        : account.client.get(project, `${root}/approvals`, Approvals, TTL_MS),
      this.userOf(account),
    ])
    const changed = this.changed(location.host, account)
    if (changed !== null) return changed
    if (!versioned.ok) return versioned
    if (!detail.ok) return detail
    if (!discussions.ok) return discussions
    if (
      !approvals.ok &&
      (approvals.failure === 'rate-limited' || approvals.failure === 'network')
    ) {
      return approvals
    }
    if (!user.ok) return user
    const source = versioned.value
    if (source.id !== latest.value) {
      return { ok: false, failure: 'invalid-response', retryAt: null }
    }
    let fetchedAt = Math.min(
      latest.fetchedAt,
      versioned.fetchedAt,
      detail.fetchedAt,
      discussions.fetchedAt,
      approvals.ok ? approvals.fetchedAt : Infinity
    )
    if (
      !source.head_commit_sha ||
      !source.base_commit_sha ||
      !source.start_commit_sha ||
      source.state === 'collecting'
    ) {
      account.client.invalidate(project)
      return { ok: true, value: { kind: 'preparing' }, fetchedAt }
    }
    const version: ReviewVersion = {
      id: source.id,
      headSha: source.head_commit_sha,
      baseSha: source.base_commit_sha,
      startSha: source.start_commit_sha,
      display: {
        baseSha: source.base_commit_sha,
        startSha: source.start_commit_sha,
        headSha: source.head_commit_sha,
      },
    }
    let diffs = source.diffs
    let diffComplete =
      source.state === 'collected' &&
      source.overflow !== true &&
      (source.real_size === undefined ||
        source.real_size === null ||
        Number(source.real_size) === diffs.length)
    if (detail.value.state === 'opened' && detail.value.has_conflicts !== true) {
      const merged = await account.client.getUncached(`${root}/merge_ref`, MergeRef)
      const afterMerge = this.changed(location.host, account)
      if (afterMerge !== null) return afterMerge
      if (!merged.ok) {
        if (merged.status === undefined || !DIFF_FALLBACK_STATUSES.has(merged.status)) return merged
      } else {
        fetchedAt = Math.min(fetchedAt, merged.fetchedAt)
        const commit = await account.client.get(
          project,
          `/projects/${project}/repository/commits/${merged.value.commit_id}`,
          MergeCommit,
          TTL_MS
        )
        const afterCommit = this.changed(location.host, account)
        if (afterCommit !== null) return afterCommit
        if (!commit.ok) {
          if (commit.status === undefined || !DIFF_FALLBACK_STATUSES.has(commit.status)) {
            return commit
          }
        } else {
          fetchedAt = Math.min(fetchedAt, commit.fetchedAt)
          const parents = commit.value.parent_ids
          const target = parents[0]
          if (parents.length === 2 && target !== undefined) {
            if (parents[1] !== version.headSha) {
              account.client.invalidate(project)
              return { ok: true, value: { kind: 'preparing' }, fetchedAt }
            }
            const compared = await account.client.get(
              project,
              `/projects/${project}/repository/compare?from=${target}&to=${merged.value.commit_id}&straight=true`,
              RepositoryCompare,
              TTL_MS
            )
            const afterCompare = this.changed(location.host, account)
            if (afterCompare !== null) return afterCompare
            if (!compared.ok) {
              if (compared.status === undefined || !DIFF_FALLBACK_STATUSES.has(compared.status)) {
                return compared
              }
            } else {
              fetchedAt = Math.min(fetchedAt, compared.fetchedAt)
              diffs = compared.value.diffs
              diffComplete = !compared.value.compare_timeout
              version.display = {
                baseSha: target,
                startSha: target,
                headSha: merged.value.commit_id,
              }
            }
          }
        }
      }
    }
    const commentable = new Set(
      diffs.filter(
        (file) =>
          diffs === source.diffs ||
          source.diffs.some(
            (regular) =>
              regular.old_path === file.old_path &&
              regular.new_path === file.new_path &&
              regular.diff === file.diff &&
              regular.new_file === file.new_file &&
              regular.renamed_file === file.renamed_file &&
              regular.deleted_file === file.deleted_file
          )
      )
    )
    const threads = discussions.value.items.flatMap((discussion): GitReviewThread[] => {
      if (discussion === null) return []
      const first = discussion.notes[0]
      if (first?.system !== false || first.type !== 'DiffNote') return []
      const position = first.position
      if (
        position === null ||
        position === undefined ||
        ![version, version.display].some(
          (refs) =>
            position.head_sha === refs.headSha &&
            position.base_sha === refs.baseSha &&
            position.start_sha === refs.startSha
        )
      ) {
        return []
      }
      const file = diffs.find(
        (entry) =>
          commentable.has(entry) &&
          entry.old_path === position.old_path &&
          entry.new_path === position.new_path
      )
      if (file === undefined) return []
      return [
        {
          id: discussion.id,
          path: file.new_path,
          oldPath: file.old_path,
          oldLine: position.old_line ?? null,
          newLine: position.new_line ?? null,
          resolved: first.resolved ?? false,
          notes: discussion.notes.flatMap((note) =>
            note.system
              ? []
              : [
                  {
                    id: note.id,
                    body: note.body,
                    author: note.author,
                    createdAt: Date.parse(note.created_at),
                  },
                ]
          ),
        },
      ]
    })
    const files: GitLabReviewFile[] = diffs.map((raw) => {
      const parsed = hunksOf(raw)
      const collapsed = raw.collapsed === true
      const tooLarge = raw.too_large === true
      const binary =
        parsed?.binary === true ||
        (raw.diff === '' &&
          raw.a_mode === raw.b_mode &&
          !raw.new_file &&
          !raw.deleted_file &&
          !raw.renamed_file &&
          !collapsed &&
          !tooLarge)
      return {
        raw,
        summary: {
          path: raw.new_path,
          oldPath: raw.old_path,
          status: raw.new_file
            ? 'added'
            : raw.deleted_file
              ? 'removed'
              : raw.renamed_file
                ? 'renamed'
                : 'modified',
          added: parsed?.added ?? 0,
          removed: parsed?.removed ?? 0,
          binary,
          collapsed,
          tooLarge,
          commentable: commentable.has(raw),
          threads: threads.filter(
            (thread) => thread.oldPath === raw.old_path && thread.path === raw.new_path
          ).length,
        },
      }
    })
    const mr = detail.value
    const complete =
      diffComplete &&
      discussions.value.complete &&
      files.every((file) => !file.summary.collapsed && !file.summary.tooLarge)
    return {
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          mr: {
            iid: mr.iid,
            title: mr.title,
            description: mr.description ?? '',
            webUrl: mr.web_url,
            author: mr.author,
            sourceBranch: mr.source_branch,
            targetBranch: mr.target_branch,
            labels: labelsOf(mr.labels),
            fork: mr.source_project_id !== mr.target_project_id,
          },
          version,
          notes: mr.user_notes_count,
          pipeline: pipelineOf(mr.head_pipeline),
          approvals: approvals.ok
            ? {
                approved: approvals.value.approved ?? approvals.value.approvals_left === 0,
                approvalsRequired: approvals.value.approvals_required ?? null,
                approvalsLeft: approvals.value.approvals_left ?? null,
                approvers: approvals.value.approved_by.map((entry) => entry.user.name),
                userHasApproved:
                  approvals.value.user_has_approved ??
                  approvals.value.approved_by.some(
                    (entry) => entry.user.username === user.value.username
                  ),
                userCanApprove: approvals.value.user_can_approve ?? false,
              }
            : null,
          files,
          threads,
          complete,
        },
      },
      fetchedAt,
    }
  }

  async requests(location: RemoteLocation): Promise<GitLabResult<Requests>> {
    const account = this.clientOf(location.host)
    if (account === null) return { ok: false, failure: 'no-token', retryAt: null }
    const project = encodeURIComponent(location.path)
    const branchesRead = account.client.getAll(
      project,
      `/projects/${project}/repository/branches`,
      BranchItem,
      TTL_MS
    )
    const [user, listed] = await Promise.all([
      this.userOf(account),
      account.client.getAll(
        project,
        `/projects/${project}/merge_requests?state=opened&scope=all` +
          '&order_by=created_at&sort=desc&with_labels_details=true',
        MrListItem,
        TTL_MS
      ),
    ])
    const changed = this.changed(location.host, account)
    if (changed !== null) return changed
    if (!user.ok) return user
    if (!listed.ok) return listed
    const visible = listed.value.items.slice(0, DETAIL_LIMIT)
    const statsRead = this.diffStats(
      account,
      project,
      location.path,
      visible.map((item) => item.iid)
    )
    const factsRead = this.requestFacts(
      location,
      account,
      project,
      visible.map((item) => item.iid)
    )
    const pipelines = new Map<number, z.infer<typeof MrDetail>['head_pipeline']>()
    let fetchedAt = listed.fetchedAt
    for (let start = 0; start < visible.length; start += DETAIL_CONCURRENCY) {
      const details = await Promise.all(
        visible
          .slice(start, start + DETAIL_CONCURRENCY)
          .map((item) => this.detail(location, account, project, item.iid))
      )
      const switched = this.changed(location.host, account)
      if (switched !== null) return switched
      let failed = false
      for (const detail of details) {
        if (!detail.ok) {
          failed = true
          continue
        }
        pipelines.set(detail.value.iid, detail.value.head_pipeline)
        fetchedAt = Math.min(fetchedAt, detail.fetchedAt)
      }
      if (failed) break
    }
    const [stats, branches, facts] = await Promise.all([statsRead, branchesRead, factsRead])
    const statsChanged = this.changed(location.host, account)
    if (statsChanged !== null) return statsChanged
    const branchItems = branches.ok ? branches.value.items : []
    const username = user.value.username
    const rows: Omit<MrRow, 'elsewhere' | 'reviewed'>[] = listed.value.items.map((item) => {
      const pipeline = pipelines.get(item.iid)
      return {
        iid: item.iid,
        title: item.title,
        webUrl: item.web_url,
        draft: item.draft,
        labels: labelsOf(item.labels),
        author: item.author,
        sourceBranch: item.source_branch,
        targetBranch: item.target_branch,
        sha: item.sha ?? '',
        fork: item.source_project_id !== item.target_project_id,
        createdAt: Date.parse(item.created_at),
        updatedAt: Date.parse(item.updated_at),
        notes: item.user_notes_count,
        unresolved: !item.blocking_discussions_resolved,
        diff: stats.get(item.iid) ?? null,
        facts: facts.get(item.iid) ?? null,
        pipeline: pipeline === undefined || pipeline === null ? null : pipelineOf(pipeline),
      }
    })
    rows.sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt)
    return {
      ok: true,
      value: {
        rows,
        complete: listed.value.complete,
        username,
        protectedBranches: branchItems.filter((item) => item.protected).map((item) => item.name),
        defaultBranch: branchItems.find((item) => item.default)?.name ?? null,
      },
      fetchedAt,
    }
  }

  private clientOf(host: string): AccountClient | null {
    if (!this.handles(host)) return null
    const token = this.deps.token(host)
    if (token === null || token.length === 0) {
      this.clients.delete(host)
      return null
    }
    const identity = fingerprint(token)
    const previous = this.clients.get(host)
    if (previous?.fingerprint === identity) return previous
    const account: AccountClient = {
      fingerprint: identity,
      client: new GitLabClient(host, token, this.now, this.request),
      user: null,
      userFailure: null,
    }
    this.clients.set(host, account)
    return account
  }

  private changed(host: string, account: AccountClient): Failure | null {
    const current = this.clientOf(host)
    if (current === account) return null
    return { ok: false, failure: current === null ? 'no-token' : 'unauthorized', retryAt: null }
  }

  private userOf(account: AccountClient): Promise<GitLabResult<z.infer<typeof User>>> {
    account.user ??= account.client.get('', '/user', User, Infinity).then((result) => {
      account.userFailure = result.ok ? null : result.failure
      return result
    })
    return account.user
  }

  private async requestFacts(
    location: RemoteLocation,
    account: AccountClient,
    project: string,
    iids: readonly number[]
  ): Promise<Map<number, NonNullable<MrRow['facts']>>> {
    const facts = new Map<number, NonNullable<MrRow['facts']>>()
    const groupSize = FACTS_BATCH_SIZE * DETAIL_CONCURRENCY
    for (let start = 0; start < iids.length; start += groupSize) {
      const batches: number[][] = []
      const end = Math.min(start + groupSize, iids.length)
      for (let offset = start; offset < end; offset += FACTS_BATCH_SIZE) {
        batches.push(iids.slice(offset, offset + FACTS_BATCH_SIZE))
      }
      const results = await Promise.all(
        batches.map((batch) =>
          account.client.graphql(
            project,
            MR_FACTS_QUERY,
            { path: location.path, iids: batch.map(String) },
            MrFactsReply,
            TTL_MS
          )
        )
      )
      if (this.changed(location.host, account) !== null) return new Map()
      for (const result of results) {
        if (!result.ok) continue
        for (const node of result.value.data?.project?.mergeRequests?.nodes ?? []) {
          if (
            node === null ||
            node.approvedBy?.pageInfo.hasNextPage === true ||
            node.reviewers?.pageInfo.hasNextPage === true
          ) {
            continue
          }
          const { iid, approvedBy, reviewers, ...rest } = node
          facts.set(Number(iid), {
            ...rest,
            approvedBy: approvedBy?.nodes ?? null,
            reviewers: reviewers?.nodes ?? null,
          })
        }
      }
    }
    return facts
  }

  private async diffStats(
    account: AccountClient,
    project: string,
    path: string,
    iids: readonly number[]
  ): Promise<Map<number, NonNullable<MrRow['diff']>>> {
    const stats = new Map<number, NonNullable<MrRow['diff']>>()
    if (iids.length === 0) return stats
    const result = await account.client.graphql(
      project,
      DIFF_STATS_QUERY,
      { path, iids: iids.map(String) },
      DiffStatsReply,
      TTL_MS
    )
    if (!result.ok) return stats
    for (const node of result.value.data?.project?.mergeRequests.nodes ?? []) {
      const summary = node.diffStatsSummary
      if (summary === null) continue
      stats.set(Number(node.iid), {
        added: summary.additions,
        removed: summary.deletions,
        files: summary.fileCount,
      })
    }
    return stats
  }

  private async latestVersionOf(
    location: RemoteLocation,
    account: AccountClient,
    project: string,
    iid: number
  ): Promise<GitLabResult<number | null>> {
    const listed = await account.client.getAll(
      project,
      `/projects/${project}/merge_requests/${String(iid)}/versions`,
      MrVersionItem,
      0,
      20,
      true
    )
    const changed = this.changed(location.host, account)
    if (changed !== null) return changed
    if (!listed.ok) return listed
    if (!listed.value.complete) {
      return { ok: false, failure: 'invalid-response', retryAt: null }
    }
    return {
      ok: true,
      value: listed.value.items.reduce<number | null>(
        (highest, item) => (highest === null || item.id > highest ? item.id : highest),
        null
      ),
      fetchedAt: listed.fetchedAt,
    }
  }

  private async detail(
    location: RemoteLocation,
    account: AccountClient,
    project: string,
    iid: number
  ): Promise<GitLabResult<z.infer<typeof MrDetail>>> {
    if (this.activeDetails >= DETAIL_CONCURRENCY) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve)
      })
    } else {
      this.activeDetails += 1
    }
    try {
      const changed = this.changed(location.host, account)
      if (changed !== null) return changed
      const result = await account.client.get(
        project,
        `/projects/${project}/merge_requests/${String(iid)}`,
        MrDetail,
        TTL_MS
      )
      return this.changed(location.host, account) ?? result
    } finally {
      const next = this.waiting.shift()
      if (next === undefined) this.activeDetails -= 1
      else next()
    }
  }
}
