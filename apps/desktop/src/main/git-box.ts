import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import {
  fastForward,
  fetchBranches,
  fetchedHead,
  fetchRef,
  hasCommit,
  isSafeRef,
  mapLimit,
  mapsBranch,
  parseRemoteUrl,
  readBranchInventory,
  readFetchRefspecs,
  readRemoteUrl,
  readFileAt,
  readMergeBase,
  readStatus,
  resolveWithinRoot,
  switchTo,
  type BranchEntry,
  type RemoteLocation,
  type Repo,
  type SwitchTarget,
} from '@chorus/workspace'
import { LOCAL_HOST, type Project, type ReviewMarksStore } from '@chorus/event-store'
import type { Logger } from '@chorus/shared'
import type {
  GitBoxState,
  GitBranch,
  GitFailure,
  GitRequest,
  GitRequests,
  GitResponse,
  GitReviewEnvelope,
  GitReviewOutcome,
  GitReviewReply,
  GitReviewReady,
  GitSyncNote,
  MrRow,
} from '../shared/git-ipc.js'
import { isRepoPath } from '../shared/git-ipc.js'
import type { WorkbenchReviewDiffFile } from '../shared/workbench-ipc.js'
import type {
  GitLabDirectory,
  GitLabFailure,
  GitLabReviewFile,
  GitLabReviewSnapshot,
} from './gitlab-client.js'
import { positionFor } from './gitlab-client.js'
import type { EditorPort } from './host-ports.js'
import { mainT } from './i18n.js'
import type { ProjectRepos, RepoResolution } from './project-repos.js'

const MAX_REVIEW_TEXT_BYTES = 16 * 1024 * 1024

export interface GitProviderPort {
  handles(host: string): boolean
  connected(host: string): boolean
  requestOf(cwd: string, iid: number): Promise<{ fork: boolean; sourceBranch: string } | null>
}

export interface GitBoxDeps {
  readonly project: (projectId: string) => Project | null
  readonly projects: () => readonly Project[]
  readonly projectBusy: (projectId: string) => boolean
  readonly repos: Pick<
    ProjectRepos,
    | 'resolve'
    | 'resolveOpen'
    | 'resolvePath'
    | 'resolvePathOpen'
    | 'knownReposOf'
    | 'rootRepoOf'
    | 'projectsContaining'
  >
  readonly gitlab: GitLabDirectory
  readonly marks: ReviewMarksStore
  readonly editor: EditorPort
  readonly log?: Pick<Logger, 'error'>
  readonly now: () => number
}

const CLONE_READS = 8

interface Clone {
  readonly projectId: string
  readonly repo: string
  readonly atRoot: boolean
  readonly name: string
  readonly branch: string | null
}

interface Place {
  readonly projectId: string
  readonly repoId: string
  readonly key: string
  readonly root: string
  readonly atRoot: boolean
  readonly projectRoot: string
  readonly repoPath: string
}

interface CloneCandidate {
  readonly projectId: string
  readonly repo: Repo
  readonly name: string
  readonly atRoot: boolean
}

interface Outcome {
  readonly state: GitBoxState
  readonly failure: GitFailure | null
}

type Resolved =
  | { readonly target: SwitchTarget; readonly fastForwardSha?: string }
  | { readonly failure: GitFailure; readonly error?: string }

interface HeldReview {
  readonly root: string
  readonly location: RemoteLocation
  readonly identity: string
  readonly snapshot: GitLabReviewSnapshot
  readonly updatedSinceReview: boolean
}

type ReviewGuard =
  | { readonly session: HeldReview; readonly file: GitLabReviewFile }
  | { readonly failure: GitFailure; readonly retryAt: number | null }

type ReviewVersionGuard =
  | { readonly session: HeldReview }
  | { readonly failure: GitFailure; readonly retryAt: number | null }

export class GitBoxService {
  private readonly synced = new Map<string, number>()
  private readonly locks = new Map<string, Promise<void>>()
  private readonly reviews = new Map<string, HeldReview>()
  private readonly reviewReads = new Map<string, number>()
  private readonly fetchedReviews = new Set<string>()
  private readonly reviewRevisions = new Map<string, number>()
  private readonly reviewListeners = new Set<(state: GitReviewEnvelope) => void>()
  private revision = 0

  constructor(private readonly deps: GitBoxDeps) {}

  async state(projectId: string, repo?: string): Promise<GitBoxState> {
    const place = await this.placeOf(projectId, repo)
    return typeof place === 'string' ? unavailable(place) : this.stateAt(place)
  }

  private async stateAt(place: Place, note: GitSyncNote | null = null): Promise<GitBoxState> {
    const cwd = place.root
    const [status, branches, origin] = await Promise.all([
      readStatus({ cwd, optionalLocks: false }),
      readBranchInventory({ cwd }),
      readRemoteUrl({ cwd, remote: 'origin' }),
    ])
    if (!status.ok) return { ...unavailable('not-a-repository'), error: status.error.message }
    if (!branches.ok) return { ...unavailable('not-a-repository'), error: branches.error.message }
    const location = origin.ok ? parseRemoteUrl(origin.value) : null
    const clones = await this.clonesOf(place, location)
    const head = branches.value.find((entry) => entry.head && !entry.remote)
    const gitlab = this.deps.gitlab
    return {
      available: true,
      failure: null,
      branch: status.value.branch,
      track: head?.track ?? { kind: 'none' },
      dirty: status.value.files.slice(0, 50).map((file) => file.path),
      dirtyCount: status.value.files.length,
      branches: rowsOf(branches.value, clones),
      provider:
        location !== null && gitlab.handles(location.host)
          ? {
              kind: 'gitlab',
              host: location.host,
              path: location.path,
              connected: gitlab.connected(location.host),
            }
          : { kind: 'other', host: location?.host ?? null },
      readAt: this.deps.now(),
      syncedAt: this.synced.get(place.key) ?? null,
      syncNote: note,
      error: null,
    }
  }

  async fetch(projectId: string, repo?: string): Promise<GitBoxState> {
    const place = await this.placeOf(projectId, repo)
    if (typeof place === 'string') return unavailable(place)
    const cwd = place.root
    const fetched = await fetchBranches({ cwd, remote: 'origin' })
    await this.invalidateRequests(cwd)
    if (!fetched.ok) {
      return {
        ...(await this.stateAt(place)),
        failure: 'git-failed',
        error: fetched.error.message,
      }
    }
    this.synced.set(place.key, this.deps.now())
    return this.stateAt(place, 'fetched')
  }

  async sync(projectId: string, repo?: string): Promise<GitBoxState> {
    const place = await this.placeOf(projectId, repo)
    if (typeof place === 'string') return unavailable(place)
    const cwd = place.root
    const fetched = await fetchBranches({ cwd, remote: 'origin' })
    await this.invalidateRequests(cwd)
    if (!fetched.ok) {
      return {
        ...(await this.stateAt(place)),
        failure: 'git-failed',
        error: fetched.error.message,
      }
    }
    this.synced.set(place.key, this.deps.now())
    const outcome = await this.exclusive(cwd, async (): Promise<Outcome> => {
      const note = await this.forwardable(place)
      if (note !== null) return { state: await this.stateAt(place, note), failure: null }
      const forwarded = await fastForward({ cwd })
      return forwarded.ok
        ? { state: await this.stateAt(place, 'fast-forwarded'), failure: null }
        : {
            state: { ...(await this.stateAt(place)), error: forwarded.error.message },
            failure: 'git-failed',
          }
    })
    return { ...outcome.state, failure: outcome.failure }
  }

  async requests(projectId: string, repo?: string): Promise<GitRequests> {
    const empty: GitRequests = {
      rows: [],
      complete: true,
      fetchedAt: null,
      failure: null,
      retryAt: null,
      username: null,
      protectedBranches: [],
      defaultBranch: null,
    }
    const place = await this.placeOf(projectId, repo)
    if (typeof place === 'string') {
      return { ...empty, failure: place === 'not-local' ? 'not-gitlab' : place }
    }
    const origin = await readRemoteUrl({ cwd: place.root, remote: 'origin' })
    const location = origin.ok ? parseRemoteUrl(origin.value) : null
    const gitlab = this.deps.gitlab
    if (location === null || !gitlab.handles(location.host)) {
      return { ...empty, failure: 'not-gitlab' }
    }
    if (!gitlab.connected(location.host)) return { ...empty, failure: 'no-token' }
    const result = await gitlab.requests(location)
    if (!result.ok) {
      const failure =
        result.failure === 'invalid-response' || result.failure === 'conflict'
          ? 'git-failed'
          : result.failure
      return { ...empty, failure, retryAt: result.retryAt }
    }
    const clones = await this.clonesOf(place, location)
    return {
      rows: result.value.rows.map((row) => ({
        ...row,
        reviewed: this.reviewed(location, row.iid, row.sha, row.notes),
        elsewhere: row.fork
          ? []
          : clones
              .filter((clone) => clone.branch === row.sourceBranch)
              .map((clone) => ({
                projectId: clone.projectId,
                repo: clone.repo,
                atRoot: clone.atRoot,
                name: clone.name,
              })),
      })),
      complete: result.value.complete,
      fetchedAt: result.fetchedAt,
      failure: null,
      retryAt: null,
      username: result.value.username,
      protectedBranches: result.value.protectedBranches,
      defaultBranch: result.value.defaultBranch,
    }
  }

  subscribe(listener: (state: GitReviewEnvelope) => void): () => void {
    this.reviewListeners.add(listener)
    return () => {
      this.reviewListeners.delete(listener)
    }
  }

  activeReview(projectId: string, repo?: string, repoPath?: string): GitReviewEnvelope {
    const place = this.knownPlace(projectId, repo, repoPath)
    return typeof place === 'string' ? emptyEnvelope(projectId) : this.envelopeOf(place)
  }

  closeReview(projectId: string, repo?: string): GitReviewEnvelope {
    const read = readKeyOf(projectId, repo)
    this.reviewReads.set(read, (this.reviewReads.get(read) ?? 0) + 1)
    const place = this.knownPlace(projectId, repo)
    if (typeof place === 'string') return emptyEnvelope(projectId)
    this.reviews.delete(place.key)
    return this.publishReview(place)
  }

  async review(projectId: string, iid: number, repo?: string): Promise<GitReviewReply> {
    const read = readKeyOf(projectId, repo)
    const ticket = (this.reviewReads.get(read) ?? 0) + 1
    this.reviewReads.set(read, ticket)
    const place = await this.placeOf(projectId, repo)
    if (typeof place === 'string') {
      return { ...emptyEnvelope(projectId), outcome: reviewFailed(place) }
    }
    const key = place.key
    const finish = (outcome: GitReviewOutcome): GitReviewReply => {
      if (this.reviewReads.get(read) !== ticket) {
        return { ...this.envelopeOf(place), outcome: reviewFailed('head-moved') }
      }
      if (this.reviews.get(key)?.snapshot.mr.iid === iid) {
        return { ...this.envelopeOf(place), outcome }
      }
      this.reviews.delete(key)
      return { ...this.publishReview(place), outcome }
    }
    const cwd = place.root
    const origin = await readRemoteUrl({ cwd, remote: 'origin' })
    const location = origin.ok ? parseRemoteUrl(origin.value) : null
    const gitlab = this.deps.gitlab
    if (location === null || !gitlab.handles(location.host)) {
      return finish(reviewFailed('not-gitlab'))
    }
    const identity = gitlab.identity(location.host)
    if (identity === null) return finish(reviewFailed('no-token'))
    const result = await gitlab.review(location, iid)
    if (this.reviewReads.get(read) !== ticket) return finish(reviewFailed('head-moved'))
    if (!result.ok) return finish(reviewFailed(gitFailure(result.failure), result.retryAt))
    if (result.value.kind === 'preparing') return finish(result.value)
    if (gitlab.identity(location.host) !== identity) return finish(reviewFailed('head-moved'))
    const { snapshot } = result.value
    const session: HeldReview = {
      root: cwd,
      location,
      identity,
      snapshot,
      updatedSinceReview: this.updatedSinceReview(location, iid, snapshot.version.headSha),
    }
    this.deps.marks.setSeen(
      { host: location.host, project: location.path, iid },
      snapshot.version.id,
      snapshot.version.headSha,
      this.deps.now(),
      snapshot.notes
    )
    this.reviews.set(key, session)
    return { ...this.publishReview(place), outcome: { kind: 'ready' } }
  }

  private envelopeOf(place: Place): GitReviewEnvelope {
    const session = this.reviews.get(place.key)
    return {
      projectId: place.projectId,
      repo: place.repoId,
      atRoot: place.atRoot,
      repoPath: place.repoPath,
      revision: this.reviewRevisions.get(place.key) ?? 0,
      review: session === undefined ? null : this.reviewState(session),
    }
  }

  private publishReview(place: Place): GitReviewEnvelope {
    this.reviewRevisions.set(place.key, ++this.revision)
    const state = this.envelopeOf(place)
    for (const listener of this.reviewListeners) listener(state)
    return state
  }

  async comment(request: GitRequest<'git:comment'>): Promise<GitResponse<'git:comment'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null }
    return this.exclusive(`review:${place.key}`, async (): Promise<GitResponse<'git:comment'>> => {
      const guarded = await this.guardReview(request, place)
      if ('failure' in guarded) return { ...guarded, error: null }
      const { session, file } = guarded
      const position = positionFor(
        session.snapshot.version,
        file.raw,
        request.side,
        request.line,
        file.summary.commentable
      )
      if (position === null) return { failure: 'refused-target', retryAt: null, error: null }
      return this.writeReview(place, session, 'POST', '/discussions', {
        body: request.body,
        position,
      })
    })
  }

  async reply(request: GitRequest<'git:reply'>): Promise<GitResponse<'git:reply'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null }
    return this.exclusive(`review:${place.key}`, async (): Promise<GitResponse<'git:reply'>> => {
      const guarded = await this.guardDiscussion(request, place)
      if ('failure' in guarded) return { ...guarded, error: null }
      return this.writeReview(
        place,
        guarded.session,
        'POST',
        `/discussions/${encodeURIComponent(request.discussionId)}/notes`,
        { body: request.body }
      )
    })
  }

  async resolve(request: GitRequest<'git:resolve'>): Promise<GitResponse<'git:resolve'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null }
    return this.exclusive(`review:${place.key}`, async (): Promise<GitResponse<'git:resolve'>> => {
      const guarded = await this.guardDiscussion(request, place)
      if ('failure' in guarded) return { ...guarded, error: null }
      return this.writeReview(
        place,
        guarded.session,
        'PUT',
        `/discussions/${encodeURIComponent(request.discussionId)}`,
        { resolved: request.resolved }
      )
    })
  }

  async approve(request: GitRequest<'git:approve'>): Promise<GitResponse<'git:approve'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null }
    return this.exclusive(`review:${place.key}`, async (): Promise<GitResponse<'git:approve'>> => {
      const guarded = await this.guardReviewVersion(request, place)
      if ('failure' in guarded) return { ...guarded, error: null }
      return this.writeReview(
        place,
        guarded.session,
        'POST',
        request.approve ? '/approve' : '/unapprove',
        request.approve ? { sha: guarded.session.snapshot.version.headSha } : {},
        request.approve
      )
    })
  }

  private async writeReview(
    place: Place,
    session: HeldReview,
    method: 'POST' | 'PUT',
    suffix: string,
    body: unknown,
    approving = false
  ): Promise<GitResponse<'git:approve'>> {
    if (
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: 'head-moved', retryAt: null, error: null }
    }
    const result = await this.deps.gitlab.writeReview(
      session.location,
      session.snapshot.mr.iid,
      method,
      suffix,
      body
    )
    if (!result.ok) {
      return {
        failure:
          approving && result.failure === 'conflict' ? 'head-moved' : gitFailure(result.failure),
        retryAt: result.retryAt,
        error: result.error ?? null,
      }
    }
    const posted = mainT('git.review.writeRefreshFailed')
    if (
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: null, retryAt: null, error: posted }
    }
    const refreshed = await this.deps.gitlab.review(session.location, session.snapshot.mr.iid, true)
    if (!refreshed.ok) {
      return { failure: null, retryAt: null, error: posted }
    }
    if (
      refreshed.value.kind !== 'ready' ||
      refreshed.value.snapshot.version.id !== session.snapshot.version.id ||
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: null, retryAt: null, error: posted }
    }
    const snapshot = refreshed.value.snapshot
    this.deps.marks.setSeen(
      { host: session.location.host, project: session.location.path, iid: snapshot.mr.iid },
      snapshot.version.id,
      snapshot.version.headSha,
      this.deps.now(),
      snapshot.notes
    )
    this.reviews.set(place.key, { ...session, snapshot })
    this.publishReview(place)
    return { failure: null, retryAt: null, error: null }
  }

  private async guardDiscussion(
    request: GitRequest<'git:reply'> | GitRequest<'git:resolve'>,
    place: Place
  ): Promise<ReviewVersionGuard> {
    const session = this.reviews.get(place.key)
    if (
      session?.snapshot.mr.iid !== request.iid ||
      !session.snapshot.threads.some((thread) => thread.id === request.discussionId)
    ) {
      return { failure: 'head-moved', retryAt: null }
    }
    return this.guardReviewVersion(
      {
        projectId: request.projectId,
        iid: request.iid,
        versionId: session.snapshot.version.id,
      },
      place
    )
  }

  async openDiff(request: GitRequest<'git:openDiff'>): Promise<GitResponse<'git:openDiff'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null }
    const guarded = this.localReviewFile(request, place)
    if ('failure' in guarded) {
      return { failure: guarded.failure, retryAt: guarded.retryAt, error: null }
    }
    const { session, file } = guarded
    if (!this.deps.editor.hasSurface({ host: LOCAL_HOST, root: place.projectRoot })) {
      return { failure: 'no-editor', retryAt: null, error: null }
    }
    if (file.summary.binary || file.summary.tooLarge) {
      return { failure: 'not-text', retryAt: null, error: null }
    }
    const fetched = await this.exclusive(session.root, () => this.ensureReviewRefs(session))
    if (fetched.failure !== null) return fetched
    const editable = await this.onReviewBranch(session)
    const workspace = await this.workspaceReviewFile(session, file, editable)
    const matches = !workspace || (await this.matchesReviewHead(session, file))
    const { version } = session.snapshot
    const [before, after] = await Promise.all([
      file.summary.status === 'added'
        ? Promise.resolve({ ok: true, value: { kind: 'text', text: '' } } as const)
        : readFileAt({
            cwd: session.root,
            ref: version.display.baseSha,
            path: file.summary.oldPath,
          }),
      workspace || file.summary.status === 'removed'
        ? Promise.resolve({ ok: true, value: { kind: 'text', text: '' } } as const)
        : readFileAt({ cwd: session.root, ref: version.display.headSha, path: file.summary.path }),
    ])
    if (!before.ok) return { failure: 'git-failed', retryAt: null, error: before.error.message }
    if (!after.ok) return { failure: 'git-failed', retryAt: null, error: after.error.message }
    if (before.value.kind === 'absent' || after.value.kind === 'absent') {
      return { failure: 'git-failed', retryAt: null, error: null }
    }
    if (before.value.kind !== 'text' || after.value.kind !== 'text') {
      return { failure: 'not-text', retryAt: null, error: null }
    }
    if (
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: 'head-moved', retryAt: null, error: null }
    }
    try {
      const result = await this.deps.editor.openReviewDiff(place.projectRoot, {
        iid: request.iid,
        versionId: version.id,
        ...placeOfReview(place),
        path: file.summary.path,
        oldPath: file.summary.oldPath,
        before: before.value.text,
        after: after.value.text,
        workspace,
        matches,
        ...(request.replace === undefined ? {} : { replace: request.replace }),
      })
      const failure = result.failure === 'no-editor' ? 'no-editor' : 'git-failed'
      return {
        failure: result.ok ? null : failure,
        retryAt: null,
        error: result.message ?? null,
      }
    } catch {
      return { failure: 'no-editor', retryAt: null, error: null }
    }
  }

  async openAllDiffs(
    request: GitRequest<'git:openAllDiffs'>
  ): Promise<GitResponse<'git:openAllDiffs'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') return { failure: place, retryAt: null, error: null, skipped: 0 }
    const guarded = this.localReviewVersion(request, place)
    if ('failure' in guarded) {
      return { failure: guarded.failure, retryAt: guarded.retryAt, error: null, skipped: 0 }
    }
    const { session } = guarded
    if (!this.deps.editor.hasSurface({ host: LOCAL_HOST, root: place.projectRoot })) {
      return { failure: 'no-editor', retryAt: null, error: null, skipped: 0 }
    }
    const fetched = await this.exclusive(session.root, () => this.ensureReviewRefs(session))
    if (fetched.failure !== null) return { ...fetched, skipped: 0 }
    const editable = await this.onReviewBranch(session)
    const { version } = session.snapshot
    const files: WorkbenchReviewDiffFile[] = []
    let skipped = 0
    let bytes = 0
    for (const [index, file] of session.snapshot.files.entries()) {
      if (file.summary.binary || file.summary.tooLarge) {
        skipped++
        continue
      }
      const workspace = await this.workspaceReviewFile(session, file, editable)
      const matches = !workspace || (await this.matchesReviewHead(session, file))
      const [before, after] = await Promise.all([
        file.summary.status === 'added'
          ? Promise.resolve({ ok: true, value: { kind: 'text', text: '' } } as const)
          : readFileAt({
              cwd: session.root,
              ref: version.display.baseSha,
              path: file.summary.oldPath,
            }),
        workspace || file.summary.status === 'removed'
          ? Promise.resolve({ ok: true, value: { kind: 'text', text: '' } } as const)
          : readFileAt({
              cwd: session.root,
              ref: version.display.headSha,
              path: file.summary.path,
            }),
      ])
      if (!before.ok) {
        return { failure: 'git-failed', retryAt: null, error: before.error.message, skipped }
      }
      if (!after.ok) {
        return { failure: 'git-failed', retryAt: null, error: after.error.message, skipped }
      }
      if (before.value.kind !== 'text' || after.value.kind !== 'text') {
        skipped++
        continue
      }
      const size = Buffer.byteLength(before.value.text) + Buffer.byteLength(after.value.text)
      if (bytes + size > MAX_REVIEW_TEXT_BYTES) {
        skipped += session.snapshot.files.length - index
        break
      }
      bytes += size
      files.push({
        path: file.summary.path,
        oldPath: file.summary.oldPath,
        before: before.value.text,
        after: after.value.text,
        workspace,
        matches,
      })
    }
    if (
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: 'head-moved', retryAt: null, error: null, skipped }
    }
    if (files.length === 0) return { failure: null, retryAt: null, error: null, skipped }
    try {
      const result = await this.deps.editor.openReviewDiff(place.projectRoot, {
        iid: request.iid,
        versionId: version.id,
        ...placeOfReview(place),
        title: mainT('git.review.allChangesTitle', { iid: request.iid }),
        files,
      })
      const failure = result.failure === 'no-editor' ? 'no-editor' : 'git-failed'
      return {
        failure: result.ok ? null : failure,
        retryAt: null,
        error: result.message ?? null,
        skipped,
      }
    } catch {
      return { failure: 'no-editor', retryAt: null, error: null, skipped }
    }
  }

  async checkout(
    projectId: string,
    target: GitRequest<'git:checkout'>['target'],
    repo?: string
  ): Promise<Outcome> {
    const place = await this.placeOf(projectId, repo)
    if (typeof place === 'string') return { state: unavailable(place), failure: place }
    const cwd = place.root
    return this.exclusive(cwd, async (): Promise<Outcome> => {
      if (this.busy(place)) return this.refused(place, 'agent-busy')
      const status = await readStatus({ cwd })
      if (!status.ok) return this.refused(place, 'not-a-repository', status.error.message)
      if (!status.value.clean) return this.refused(place, 'dirty')
      const resolved = await this.resolveTarget(cwd, target)
      if ('failure' in resolved) return this.refused(place, resolved.failure, resolved.error)
      const current = await readStatus({ cwd })
      if (!current.ok) return this.refused(place, 'git-failed', current.error.message)
      if (!current.value.clean) return this.refused(place, 'dirty')
      if (current.value.branch !== status.value.branch) return this.refused(place, 'refused-target')
      if (this.busy(place)) return this.refused(place, 'agent-busy')
      const switched = await switchTo({ cwd, target: resolved.target })
      const forwarded =
        switched.ok && resolved.fastForwardSha !== undefined
          ? await fastForward({ cwd, sha: resolved.fastForwardSha })
          : switched
      return forwarded.ok
        ? { state: await this.stateAt(place), failure: null }
        : {
            state: { ...(await this.stateAt(place)), error: forwarded.error.message },
            failure: 'git-failed',
          }
    }).then((outcome) => {
      if (outcome.failure === null) {
        void this.reopenReview(place).catch((error: unknown) => {
          this.deps.log?.error('review diff could not be reopened after checkout', error, {
            projectId,
          })
        })
      }
      return outcome
    })
  }

  private async reopenReview(place: Place): Promise<void> {
    const session = this.reviews.get(place.key)
    if (session === undefined || !(await this.onReviewBranch(session))) return
    if (this.reviews.get(place.key) !== session) return
    const result = await this.deps.editor.openReviewDiff(place.projectRoot, {
      kind: 'reopenActive',
      iid: session.snapshot.mr.iid,
      versionId: session.snapshot.version.id,
      ...placeOfReview(place),
    })
    if (!result.ok) {
      this.deps.log?.error('review diff could not be reopened after checkout', undefined, {
        projectId: place.projectId,
        failure: result.failure,
        message: result.message,
      })
    }
  }

  private async clonesOf(place: Place, wanted: RemoteLocation | null): Promise<Clone[]> {
    if (wanted === null) return []
    const candidates = new Map<string, CloneCandidate>()
    for (const project of this.deps.projects()) {
      if (project.host !== LOCAL_HOST) continue
      const root = this.deps.repos.rootRepoOf(project)
      const repos = this.deps.repos.knownReposOf(project.id) ?? [root]
      for (const repo of repos) {
        if (repo.id === place.repoId) continue
        const atRoot = repo.id === root.id
        const known = candidates.get(repo.id)
        if (known !== undefined && (known.atRoot || !atRoot)) continue
        candidates.set(repo.id, {
          projectId: project.id,
          repo,
          name: atRoot
            ? project.name
            : mainT('git.cloneInRepo', { project: project.name, repo: repo.name }),
          atRoot,
        })
      }
    }
    const clones = await mapLimit([...candidates.values()], CLONE_READS, (candidate) =>
      cloneOf(candidate, wanted)
    )
    return clones.filter((clone): clone is Clone => clone !== null)
  }

  private busy(place: Place): boolean {
    const holders = new Set([place.projectId, ...this.deps.repos.projectsContaining(place.repoId)])
    for (const project of this.deps.projects()) {
      if (project.host === LOCAL_HOST && contains(project.canonicalRoot, place.root)) {
        holders.add(project.id)
      }
    }
    return [...holders].some((id) => this.deps.projectBusy(id))
  }

  private async onReviewBranch(session: HeldReview): Promise<boolean> {
    if (session.snapshot.mr.fork) return false
    const status = await readStatus({ cwd: session.root })
    return status.ok && status.value.branch === session.snapshot.mr.sourceBranch
  }

  private async matchesReviewHead(session: HeldReview, file: GitLabReviewFile): Promise<boolean> {
    const resolved = resolveWithinRoot(session.root, file.summary.path)
    if (!resolved.ok) return false
    try {
      const [working, head] = await Promise.all([
        readFile(resolved.value, 'utf8'),
        readFileAt({
          cwd: session.root,
          ref: session.snapshot.version.display.headSha,
          path: file.summary.path,
        }),
      ])
      return head.ok && head.value.kind === 'text' && working === head.value.text
    } catch {
      return false
    }
  }

  private async workspaceReviewFile(
    session: HeldReview,
    file: GitLabReviewFile,
    editable: boolean
  ): Promise<boolean> {
    if (!editable || file.summary.status === 'removed') return false
    const resolved = resolveWithinRoot(session.root, file.summary.path)
    if (!resolved.ok) return false
    try {
      return (await stat(resolved.value)).isFile()
    } catch {
      return false
    }
  }

  async reviewFile(request: GitRequest<'git:reviewFile'>): Promise<GitResponse<'git:reviewFile'>> {
    const place = await this.placeOf(request.projectId, request.repo, request.repoPath)
    if (typeof place === 'string') {
      return { failure: place, retryAt: null, error: null, text: null }
    }
    const guarded = this.localReviewVersion(request, place)
    if ('failure' in guarded) return { ...guarded, error: null, text: null }
    const { session } = guarded
    const file = session.snapshot.files.find((entry) =>
      request.side === 'original'
        ? entry.summary.oldPath === request.path
        : entry.summary.path === request.path
    )
    if (file === undefined) {
      return { failure: 'refused-target', retryAt: null, error: null, text: null }
    }
    if (file.summary.binary || file.summary.tooLarge) {
      return { failure: 'not-text', retryAt: null, error: null, text: null }
    }
    const fetched = await this.exclusive(session.root, () => this.ensureReviewRefs(session))
    if (fetched.failure !== null) return { ...fetched, text: null }
    const original = request.side === 'original'
    const empty =
      (original && file.summary.status === 'added') ||
      (!original && file.summary.status === 'removed')
    const content = empty
      ? ({ ok: true, value: { kind: 'text', text: '' } } as const)
      : await readFileAt({
          cwd: session.root,
          ref: original
            ? session.snapshot.version.display.baseSha
            : session.snapshot.version.display.headSha,
          path: original ? file.summary.oldPath : file.summary.path,
        })
    if (
      this.reviews.get(place.key) !== session ||
      session.root !== place.root ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: 'head-moved', retryAt: null, error: null, text: null }
    }
    if (!content.ok) {
      return { failure: 'git-failed', retryAt: null, error: content.error.message, text: null }
    }
    if (content.value.kind !== 'text') {
      return {
        failure: content.value.kind === 'absent' ? 'git-failed' : 'not-text',
        retryAt: null,
        error: null,
        text: null,
      }
    }
    return { failure: null, retryAt: null, error: null, text: content.value.text }
  }

  private localReviewFile(request: GitRequest<'git:openDiff'>, place: Place): ReviewGuard {
    const guarded = this.localReviewVersion(request, place)
    if ('failure' in guarded) return guarded
    const { session } = guarded
    const file = session.snapshot.files.find((entry) => entry.summary.path === request.path)
    return file === undefined ? { failure: 'refused-target', retryAt: null } : { session, file }
  }

  private async guardReview(
    request: GitRequest<'git:openDiff'>,
    place: Place
  ): Promise<ReviewGuard> {
    const guarded = await this.guardReviewVersion(request, place)
    if ('failure' in guarded) return guarded
    const { session } = guarded
    const file = session.snapshot.files.find((entry) => entry.summary.path === request.path)
    return file === undefined ? { failure: 'refused-target', retryAt: null } : { session, file }
  }

  private localReviewVersion(
    request: GitRequest<'git:openAllDiffs'>,
    place: Place
  ): ReviewVersionGuard {
    const session = this.reviews.get(place.key)
    if (session === undefined) return { failure: 'head-moved', retryAt: null }
    if (
      session.root !== place.root ||
      session.snapshot.mr.iid !== request.iid ||
      session.snapshot.version.id !== request.versionId
    ) {
      return { failure: 'head-moved', retryAt: null }
    }
    const identity = this.deps.gitlab.identity(session.location.host)
    if (identity === null) return { failure: 'no-token', retryAt: null }
    if (identity !== session.identity) return { failure: 'head-moved', retryAt: null }
    return { session }
  }

  private async guardReviewVersion(
    request: GitRequest<'git:openAllDiffs'>,
    place: Place
  ): Promise<ReviewVersionGuard> {
    const guarded = this.localReviewVersion(request, place)
    if ('failure' in guarded) return guarded
    const { session } = guarded
    const latest = await this.deps.gitlab.latestVersion(session.location, request.iid)
    if (!latest.ok) return { failure: gitFailure(latest.failure), retryAt: latest.retryAt }
    if (
      latest.value !== request.versionId ||
      this.reviews.get(place.key) !== session ||
      this.deps.gitlab.identity(session.location.host) !== session.identity
    ) {
      return { failure: 'head-moved', retryAt: null }
    }
    return { session }
  }

  private reviewState(session: HeldReview): GitReviewReady {
    const { snapshot } = session
    return {
      kind: 'ready',
      mr: snapshot.mr,
      version: snapshot.version,
      pipeline: snapshot.pipeline,
      approvals: snapshot.approvals,
      files: snapshot.files.map((entry) => entry.summary),
      threads: snapshot.threads,
      complete: snapshot.complete,
      updatedSinceReview: session.updatedSinceReview,
    }
  }

  private reviewed(
    location: RemoteLocation,
    iid: number,
    sha: string,
    notes: number
  ): MrRow['reviewed'] {
    const seen = this.deps.marks.readSeen({ host: location.host, project: location.path, iid })
    if (seen === null) return null
    return {
      at: seen.seenAt,
      newCommits: seen.headSha !== sha,
      newNotes: seen.notesSeen === null ? null : Math.max(0, notes - seen.notesSeen),
    }
  }

  private updatedSinceReview(location: RemoteLocation, iid: number, sha: string): boolean {
    const seen = this.deps.marks.readSeen({ host: location.host, project: location.path, iid })
    return seen !== null && seen.headSha !== sha
  }

  private async ensureReviewRefs(session: HeldReview): Promise<GitResponse<'git:openDiff'>> {
    const { version, mr } = session.snapshot
    const { display } = version
    const key = `${session.root}\u0000${display.headSha}`
    const cwd = session.root
    if (!this.fetchedReviews.has(key) || !(await hasCommit({ cwd, sha: display.headSha }))) {
      const kind = display.headSha === version.headSha ? 'head' : 'merge'
      const fetched = await fetchRef({
        cwd,
        remote: 'origin',
        ref: `refs/merge-requests/${String(mr.iid)}/${kind}`,
      })
      if (!fetched.ok) return { failure: 'git-failed', retryAt: null, error: fetched.error.message }
      const head = await fetchedHead({ cwd })
      if (!head.ok) return { failure: 'git-failed', retryAt: null, error: head.error.message }
      if (head.value !== display.headSha)
        return { failure: 'head-moved', retryAt: null, error: null }
      this.fetchedReviews.add(key)
    }
    if (!(await hasCommit({ cwd, sha: display.baseSha }))) {
      const fetched = await fetchRef({
        cwd,
        remote: 'origin',
        ref: `refs/heads/${mr.targetBranch}`,
      })
      if (!fetched.ok) return { failure: 'git-failed', retryAt: null, error: fetched.error.message }
      if (!(await hasCommit({ cwd, sha: display.baseSha }))) {
        return { failure: 'git-failed', retryAt: null, error: null }
      }
    }
    return { failure: null, retryAt: null, error: null }
  }

  private async forwardable(place: Place): Promise<GitSyncNote | null> {
    const cwd = place.root
    const [status, branches] = await Promise.all([
      readStatus({ cwd }),
      readBranchInventory({ cwd }),
    ])
    const head = branches.ok
      ? branches.value.find((entry) => entry.head && !entry.remote)
      : undefined
    const upstream = head?.upstream ?? null
    if (!status.ok || head === undefined || upstream === null) return 'no-upstream'
    if (head.name !== status.value.branch) return 'no-upstream'
    if (!upstream.startsWith('origin/')) return 'other-remote'
    if (head.track.kind === 'gone') return 'gone'
    if (head.track.kind !== 'tracking') return 'no-upstream'
    if (head.track.behind === 0) return head.track.ahead > 0 ? 'ahead' : 'up-to-date'
    if (head.track.ahead > 0) return 'diverged'
    if (!status.value.clean) return 'dirty'
    return this.busy(place) ? 'agent-busy' : null
  }

  private async resolveTarget(
    cwd: string,
    target: GitRequest<'git:checkout'>['target']
  ): Promise<Resolved> {
    if (target.kind === 'local' || target.kind === 'remote') {
      if (!isSafeRef(target.name)) return { failure: 'refused-target' }
      let upstream = target.kind === 'remote' ? target.name : null
      if (target.kind === 'local') {
        const branches = await readBranchInventory({ cwd })
        const local = branches.ok
          ? branches.value.find((entry) => !entry.remote && entry.name === target.name)
          : undefined
        if (local?.track.kind === 'tracking' && local.upstream?.startsWith('origin/') === true) {
          upstream = local.upstream.slice('origin/'.length)
        }
      }
      if (upstream !== null && isSafeRef(upstream)) {
        const specs = await readFetchRefspecs({ cwd, remote: 'origin' })
        if (specs.ok && mapsBranch(specs.value, 'origin', upstream)) {
          const fetched = await fetchRef({
            cwd,
            remote: 'origin',
            ref: `refs/heads/${upstream}`,
          })
          if (fetched.ok && target.kind === 'local') {
            const head = await fetchedHead({ cwd })
            if (head.ok) return this.resolveBranch(cwd, target.name, 'local', head.value)
          }
        }
      }
      return this.resolveBranch(cwd, target.name, target.kind)
    }
    const request = await this.deps.gitlab.requestOf(cwd, target.iid)
    if (request === null) return { failure: 'not-gitlab' }
    if (!request.fork) {
      if (!isSafeRef(request.sourceBranch)) return { failure: 'refused-target' }
      const fetched = await fetchRef({
        cwd,
        remote: 'origin',
        ref: `refs/heads/${request.sourceBranch}`,
      })
      if (!fetched.ok) return { failure: 'git-failed', error: fetched.error.message }
      const head = await fetchedHead({ cwd })
      if (!head.ok) return { failure: 'git-failed', error: head.error.message }
      return this.resolveBranch(cwd, request.sourceBranch, 'any', head.value)
    }
    const fetched = await fetchRef({
      cwd,
      remote: 'origin',
      ref: `refs/merge-requests/${String(target.iid)}/head`,
    })
    if (!fetched.ok) return { failure: 'git-failed', error: fetched.error.message }
    const fetchedSha = await fetchedHead({ cwd })
    if (!fetchedSha.ok) return { failure: 'git-failed', error: fetchedSha.error.message }
    return fetchedSha.value === target.sha
      ? { target: { kind: 'detach', sha: target.sha } }
      : { failure: 'head-moved' }
  }

  private async resolveBranch(
    cwd: string,
    name: string,
    kind: 'local' | 'remote' | 'any',
    fetchedSha?: string
  ): Promise<Resolved> {
    if (!isSafeRef(name)) return { failure: 'refused-target' }
    const branches = await readBranchInventory({ cwd })
    if (!branches.ok) return { failure: 'not-a-repository', error: branches.error.message }
    const local = branches.value.find((entry) => !entry.remote && entry.name === name)
    if (local !== undefined && kind !== 'remote') {
      const target: SwitchTarget = { kind: 'local', name }
      if (fetchedSha === undefined) return { target }
      if (local.sha === fetchedSha) return { target, fastForwardSha: fetchedSha }
      const base = await readMergeBase({ cwd, base: fetchedSha, head: local.sha })
      if (!base.ok) return { failure: 'git-failed', error: base.error.message }
      return base.value === local.sha ? { target, fastForwardSha: fetchedSha } : { target }
    }
    const remote = branches.value.some((entry) => entry.remote && entry.name === `origin/${name}`)
    if (!remote || kind === 'local') return { failure: 'refused-target' }
    const specs = await readFetchRefspecs({ cwd, remote: 'origin' })
    if (!specs.ok) return { failure: 'unsupported-remote', error: specs.error.message }
    return mapsBranch(specs.value, 'origin', name)
      ? { target: { kind: 'track', remote: 'origin', name } }
      : { failure: 'unsupported-remote' }
  }

  private exclusive<T>(root: string, run: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(root) ?? Promise.resolve()).then(run, run)
    const tail = next.then(
      () => undefined,
      () => undefined
    )
    this.locks.set(root, tail)
    void tail.then(() => {
      if (this.locks.get(root) === tail) this.locks.delete(root)
    })
    return next
  }

  private async refused(place: Place, failure: GitFailure, error?: string): Promise<Outcome> {
    return { state: { ...(await this.stateAt(place)), failure, error: error ?? null }, failure }
  }

  private async invalidateRequests(cwd: string): Promise<void> {
    const origin = await readRemoteUrl({ cwd, remote: 'origin' })
    const location = origin.ok ? parseRemoteUrl(origin.value) : null
    if (location !== null && this.deps.gitlab.handles(location.host)) {
      this.deps.gitlab.invalidate(location)
    }
  }

  private async placeOf(
    projectId: string,
    repo: string | undefined,
    repoPath?: string
  ): Promise<Place | GitFailure> {
    const before = this.deps.project(projectId)
    if (before === null) throw new Error(`No project ${projectId}`)
    if (before.host !== LOCAL_HOST) return 'not-local'
    const named = repoPath !== undefined && repoPath !== ''
    const resolved = named
      ? await this.deps.repos.resolvePathOpen(projectId, repoPath)
      : await this.deps.repos.resolveOpen(projectId, repo)
    const project = this.deps.project(projectId)
    if (project === null) throw new Error(`No project ${projectId}`)
    return this.placeFrom(project, resolved, named ? repoPath : repo)
  }

  private knownPlace(
    projectId: string,
    repo: string | undefined,
    repoPath?: string
  ): Place | GitFailure {
    const project = this.deps.project(projectId)
    if (project === null) return 'unknown-repo'
    if (project.host !== LOCAL_HOST) return 'not-local'
    const named = repoPath !== undefined && repoPath !== ''
    const resolved = named
      ? this.deps.repos.resolvePath(projectId, repoPath)
      : this.deps.repos.resolve(projectId, repo)
    return this.placeFrom(project, resolved, named ? repoPath : repo)
  }

  private placeFrom(
    project: Project,
    resolved: RepoResolution,
    asked: string | undefined
  ): Place | GitFailure {
    if (resolved.kind === 'repo') {
      const root = resolved.atRoot ? resolved.projectRoot : resolved.repo.root
      const native = resolved.atRoot ? '' : relative(resolved.projectRoot, root)
      const repoPath = native.split(sep).join('/')
      if (!resolved.atRoot && (native === '' || isAbsolute(native) || !isRepoPath(repoPath))) {
        return 'unknown-repo'
      }
      return {
        projectId: project.id,
        repoId: resolved.repo.id,
        key: `${project.id}\u0000${resolved.repo.id}`,
        root,
        atRoot: resolved.atRoot,
        projectRoot: resolved.projectRoot,
        repoPath,
      }
    }
    if (resolved.kind === 'unknown-repo' && asked === undefined) {
      const root = this.deps.repos.rootRepoOf(project)
      return {
        projectId: project.id,
        repoId: root.id,
        key: `${project.id}\u0000${root.id}`,
        root: project.canonicalRoot,
        atRoot: true,
        projectRoot: project.canonicalRoot,
        repoPath: '',
      }
    }
    return resolved.kind
  }
}

function readKeyOf(projectId: string, repo: string | undefined): string {
  return `${projectId}\u0000${repo ?? ''}`
}

function placeOfReview(place: Place): { readonly repoPath?: string } {
  return place.repoPath === '' ? {} : { repoPath: place.repoPath }
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

function emptyEnvelope(projectId: string): GitReviewEnvelope {
  return { projectId, repo: null, atRoot: true, repoPath: null, revision: 0, review: null }
}

function gitFailure(failure: GitLabFailure): GitFailure {
  return failure === 'invalid-response' || failure === 'conflict' ? 'git-failed' : failure
}

function reviewFailed(
  failure: GitFailure,
  retryAt: number | null = null
): Extract<GitReviewOutcome, { kind: 'failed' }> {
  return { kind: 'failed', failure, retryAt }
}

async function cloneOf(candidate: CloneCandidate, wanted: RemoteLocation): Promise<Clone | null> {
  const cwd = candidate.repo.root
  const [origin, status] = await Promise.all([
    readRemoteUrl({ cwd, remote: 'origin' }),
    readStatus({ cwd }),
  ])
  const location = origin.ok ? parseRemoteUrl(origin.value) : null
  if (location?.host !== wanted.host || location.path !== wanted.path) return null
  return {
    projectId: candidate.projectId,
    repo: candidate.repo.id,
    atRoot: candidate.atRoot,
    name: candidate.name,
    branch: status.ok ? status.value.branch : null,
  }
}

function rowsOf(entries: readonly BranchEntry[], clones: readonly Clone[]): GitBranch[] {
  const local = entries.filter((entry) => !entry.remote)
  const remoteRefs = new Map<string, BranchEntry>(
    entries.filter((entry) => entry.remote).map((entry) => [entry.name, entry])
  )
  const named = new Set(local.map((entry) => entry.name))
  const remote = entries
    .filter((entry) => entry.remote && entry.name.startsWith('origin/'))
    .map((entry) => ({ ...entry, name: entry.name.slice('origin/'.length) }))
    .filter((entry) => !named.has(entry.name))
  return [...local, ...remote]
    .map<GitBranch>(({ remote: isRemote, committedAt, author, ...entry }) => {
      const counterpart = isRemote
        ? undefined
        : remoteRefs.get(entry.upstream ?? `origin/${entry.name}`)
      const newer =
        counterpart !== undefined && counterpart.committedAt > committedAt ? counterpart : null
      const latestAuthor = newer?.author ?? author
      return {
        ...entry,
        kind: isRemote ? 'remote' : 'local',
        changedAt: newer?.committedAt ?? committedAt,
        author: latestAuthor === '' ? null : latestAuthor,
        elsewhere: clones
          .filter((clone) => clone.branch === entry.name)
          .map((clone) => ({
            projectId: clone.projectId,
            repo: clone.repo,
            atRoot: clone.atRoot,
            name: clone.name,
          })),
      }
    })
    .sort((a, b) => b.changedAt - a.changedAt)
}

function unavailable(failure: GitFailure): GitBoxState {
  return {
    available: false,
    failure,
    branch: null,
    track: { kind: 'none' },
    dirty: [],
    dirtyCount: 0,
    branches: [],
    provider: { kind: 'other', host: null },
    readAt: null,
    syncedAt: null,
    syncNote: null,
    error: null,
  }
}
