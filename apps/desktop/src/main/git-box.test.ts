import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile, stat } from 'node:fs/promises'
import type * as FileSystemModule from 'node:fs/promises'
import {
  EventStore,
  LOCAL_HOST,
  openSqlite,
  ProjectStore,
  ReviewMarksStore,
  type Project,
  type SqliteHandle,
} from '@chorus/event-store'
import * as workspace from '@chorus/workspace'
import type * as WorkspaceModule from '@chorus/workspace'
import type {
  GitRequest,
  GitResponse,
  GitReviewEnvelope,
  ReviewVersion,
} from '../shared/git-ipc.js'
import en from '../renderer/src/i18n/en.json'
import type { Repo } from '@chorus/workspace'
import { GitBoxService } from './git-box.js'
import type { RepoResolution } from './project-repos.js'
import {
  GitLabDirectory,
  type GitLabReviewFile,
  type GitLabReviewSnapshot,
  type MrDiffItem,
} from './gitlab-client.js'
import type { EditorPort } from './host-ports.js'
import { testHostPorts } from './test-host-ports.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystemModule>()
  return { ...actual, stat: vi.fn<typeof actual.stat>(), readFile: vi.fn<typeof actual.readFile>() }
})

vi.mock('@chorus/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceModule>()
  return {
    ...actual,
    fastForward: vi.fn<typeof actual.fastForward>(),
    fetchBranches: vi.fn<typeof actual.fetchBranches>(),
    fetchedHead: vi.fn<typeof actual.fetchedHead>(),
    fetchRef: vi.fn<typeof actual.fetchRef>(),
    hasCommit: vi.fn<typeof actual.hasCommit>(),
    readBranchInventory: vi.fn<typeof actual.readBranchInventory>(),
    readFetchRefspecs: vi.fn<typeof actual.readFetchRefspecs>(),
    readRemoteUrl: vi.fn<typeof actual.readRemoteUrl>(),
    readFileAt: vi.fn<typeof actual.readFileAt>(),
    readMergeBase: vi.fn<typeof actual.readMergeBase>(),
    readStatus: vi.fn<typeof actual.readStatus>(),
    switchTo: vi.fn<typeof actual.switchTo>(),
  }
})

const ROOT = '/fictional/review-project'
const NOW = 1_000
const REGULAR_FILE = { isFile: () => true } as Awaited<ReturnType<typeof stat>>
const KEY = { host: 'gitlab.com', project: 'group/project', iid: 7 }
const VERSION: ReviewVersion = {
  id: 9,
  headSha: 'b'.repeat(40),
  baseSha: 'a'.repeat(40),
  startSha: 'c'.repeat(40),
  display: {
    headSha: 'b'.repeat(40),
    baseSha: 'a'.repeat(40),
    startSha: 'c'.repeat(40),
  },
}

const DISPLAY = {
  baseSha: 'd'.repeat(40),
  startSha: 'd'.repeat(40),
  headSha: 'e'.repeat(40),
}

const latestVersion = vi.fn<GitLabDirectory['latestVersion']>()
const writeReview = vi.fn<GitLabDirectory['writeReview']>()
const hasSurface = vi.fn<EditorPort['hasSurface']>()
const openReviewDiff = vi.fn<EditorPort['openReviewDiff']>()

function reviewFile(path: string, overrides: Partial<MrDiffItem> = {}): GitLabReviewFile {
  const raw: MrDiffItem = {
    old_path: path,
    new_path: path,
    a_mode: '100644',
    b_mode: '100644',
    diff: '@@ -1 +1 @@\n-before\n+after\n',
    new_file: false,
    renamed_file: false,
    deleted_file: false,
    ...overrides,
  }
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
      added: raw.deleted_file ? 0 : 1,
      removed: raw.new_file ? 0 : 1,
      binary: raw.diff.startsWith('Binary files '),
      collapsed: raw.collapsed === true,
      tooLarge: raw.too_large === true,
      commentable: true,
      threads: 0,
    },
  }
}

function snapshot(overrides: Partial<GitLabReviewSnapshot> = {}): GitLabReviewSnapshot {
  return {
    mr: {
      iid: KEY.iid,
      title: 'Review recorded changes',
      description: 'A fictional merge request',
      webUrl: 'https://gitlab.com/group/project/-/merge_requests/7',
      author: { username: 'author', name: 'Author' },
      sourceBranch: 'feature',
      targetBranch: 'main',
      labels: [],
      fork: false,
    },
    version: VERSION,
    notes: 4,
    pipeline: null,
    approvals: {
      approved: false,
      approvalsRequired: 1,
      approvalsLeft: 1,
      approvers: [],
      userHasApproved: false,
      userCanApprove: true,
    },
    files: [reviewFile('src/a.ts'), reviewFile('src/b.ts')],
    threads: [],
    complete: true,
    ...overrides,
  }
}

let db: SqliteHandle
let project: Project
let marks: ReviewMarksStore
let directory: GitLabDirectory
let current: GitLabReviewSnapshot
let editor: EditorPort
let service: GitBoxService
let network: ReturnType<typeof vi.fn<typeof fetch>>
let others: Project[] = []

function adopted(): Project[] {
  return [project, ...others]
}

function rootRepo(of: { readonly canonicalRoot: string } = project): Repo {
  return { id: of.canonicalRoot, root: of.canonicalRoot, name: 'repo', worktreeOf: null }
}

function rootResolution(id: string, repo: string | undefined): RepoResolution {
  const owner = adopted().find((each) => each.id === id)
  return owner !== undefined && (repo === undefined || repo === owner.canonicalRoot)
    ? { kind: 'repo', repo: rootRepo(owner), atRoot: true, projectRoot: owner.canonicalRoot }
    : { kind: 'unknown-repo' }
}

function rootPlace(id: string, repoPath: string): RepoResolution {
  return repoPath === '' ? rootResolution(id, undefined) : { kind: 'unknown-repo' }
}

function createService(): GitBoxService {
  return new GitBoxService({
    project: (id) => adopted().find((each) => each.id === id) ?? null,
    projects: () => adopted(),
    projectBusy: () => false,
    repos: {
      resolve: rootResolution,
      resolveOpen: (id, repo) => Promise.resolve(rootResolution(id, repo)),
      resolvePath: rootPlace,
      resolvePathOpen: (id, repoPath) => Promise.resolve(rootPlace(id, repoPath)),
      knownReposOf: (id) => {
        const owner = adopted().find((each) => each.id === id)
        return owner === undefined ? null : [rootRepo(owner)]
      },
      rootRepoOf: (of) => rootRepo(of),
      projectsContaining: () => [],
    },
    gitlab: directory,
    marks,
    editor,
    now: () => NOW,
  })
}

function fileRequest(path = 'src/a.ts'): GitRequest<'git:openDiff'> {
  return { projectId: project.id, iid: KEY.iid, versionId: current.version.id, path }
}

function allRequest(): GitRequest<'git:openAllDiffs'> {
  return { projectId: project.id, iid: KEY.iid, versionId: current.version.id }
}

function checkedOut(branch: string | null): void {
  vi.mocked(workspace.readStatus).mockResolvedValue({
    ok: true,
    value: { branch, upstream: null, ahead: 0, behind: 0, files: [], clean: true },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  others = []
  db = openSqlite({ path: ':memory:' })
  EventStore.open(db)
  project = new ProjectStore(db).create({
    name: 'Review project',
    host: LOCAL_HOST,
    root: ROOT,
    canonicalRoot: ROOT,
    now: NOW,
  })
  marks = new ReviewMarksStore(db)
  current = snapshot()
  network = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected GitLab request'))
  directory = new GitLabDirectory({
    token: () => 'fictional-token',
    now: () => NOW,
    request: network,
  })
  vi.spyOn(directory, 'review').mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { kind: 'ready', snapshot: current },
      fetchedAt: NOW,
    })
  )
  latestVersion.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: current.version.id,
      fetchedAt: NOW,
    })
  )
  vi.spyOn(directory, 'latestVersion').mockImplementation(latestVersion)
  writeReview.mockResolvedValue({ ok: true, value: {}, fetchedAt: NOW })
  vi.spyOn(directory, 'writeReview').mockImplementation(writeReview)
  hasSurface.mockReturnValue(true)
  openReviewDiff.mockResolvedValue({ requestId: 'test-review', ok: true })
  editor = {
    ...testHostPorts(ROOT).editor,
    hasSurface,
    openReviewDiff,
  }
  vi.mocked(workspace.readRemoteUrl).mockResolvedValue({
    ok: true,
    value: 'git@gitlab.com:group/project.git',
  })
  vi.mocked(workspace.fetchRef).mockResolvedValue({ ok: true, value: undefined })
  vi.mocked(workspace.fetchedHead).mockResolvedValue({ ok: true, value: VERSION.headSha })
  vi.mocked(workspace.hasCommit).mockResolvedValue(true)
  vi.mocked(workspace.readFileAt).mockImplementation(({ ref, path }) =>
    Promise.resolve({ ok: true, value: { kind: 'text', text: `${ref}:${path}` } })
  )
  checkedOut('main')
  vi.mocked(stat).mockResolvedValue(REGULAR_FILE)
  vi.mocked(readFile).mockImplementation((path) =>
    Promise.resolve(
      `${current.version.headSha}:${typeof path === 'string' ? path.slice(ROOT.length + 1) : ''}`
    )
  )
  service = createService()
})

afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  expect(network).not.toHaveBeenCalled()
})

describe('Git box seen reviews', () => {
  it('returns the review files when approvals are unavailable', async () => {
    current = snapshot({ approvals: null })
    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: {
        kind: 'ready',
        approvals: null,
        files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }],
      },
    })
  })

  it('opens held diffs locally but still checks the remote head before commenting', async () => {
    await service.review(project.id, KEY.iid)
    latestVersion.mockResolvedValue({
      ok: true,
      value: VERSION.id + 1,
      fetchedAt: NOW,
    })
    const setSeen = vi.spyOn(marks, 'setSeen')

    await expect(service.openDiff(fileRequest())).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: null,
    })
    await expect(service.openAllDiffs(allRequest())).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: null,
      skipped: 0,
    })
    expect(latestVersion).not.toHaveBeenCalled()
    await expect(
      service.comment({ ...fileRequest(), side: 'modified', line: 1, body: 'A comment' })
    ).resolves.toEqual({ failure: 'head-moved', retryAt: null, error: null })
    expect(latestVersion).toHaveBeenCalledExactlyOnceWith(
      { host: KEY.host, path: KEY.project },
      KEY.iid
    )
    expect(setSeen).not.toHaveBeenCalled()
    expect(writeReview).not.toHaveBeenCalled()
    expect(openReviewDiff).toHaveBeenCalledTimes(2)
  })

  it('records the first open and leaves an unchanged head unflagged on reopening', async () => {
    const setSeen = vi.spyOn(marks, 'setSeen')
    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: { updatedSinceReview: false },
    })
    expect(marks.readSeen(KEY)).toEqual({
      versionId: VERSION.id,
      headSha: VERSION.headSha,
      seenAt: NOW,
      notesSeen: 4,
    })

    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: { updatedSinceReview: false },
    })
    expect(setSeen).toHaveBeenCalledTimes(2)
  })

  it('retains the previous seen flag for the session and clears it on the next open', async () => {
    await service.review(project.id, KEY.iid)
    const next = { ...VERSION, id: 10, headSha: 'd'.repeat(40) }
    current = snapshot({ version: next })
    marks = new ReviewMarksStore(db)
    service = createService()

    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: {
        kind: 'ready',
        updatedSinceReview: true,
        files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }],
      },
    })
    expect(marks.readSeen(KEY)).toEqual({
      versionId: next.id,
      headSha: next.headSha,
      seenAt: NOW,
      notesSeen: 4,
    })
    const setSeen = vi.spyOn(marks, 'setSeen')
    expect(service.activeReview(project.id).review?.updatedSinceReview).toBe(true)
    expect(setSeen).not.toHaveBeenCalled()

    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: { updatedSinceReview: false },
    })
    expect(service.activeReview(project.id).review?.updatedSinceReview).toBe(false)
  })

  it('records a ready review as seen even when the snapshot is incomplete', async () => {
    current = snapshot({ complete: false })
    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'ready' },
      review: { complete: false, updatedSinceReview: false },
    })
    expect(marks.readSeen(KEY)).toEqual({
      versionId: VERSION.id,
      headSha: VERSION.headSha,
      seenAt: NOW,
      notesSeen: 4,
    })
  })

  it.each(['preparing', 'failed'] as const)('does not mark a %s review seen', async (kind) => {
    const setSeen = vi.spyOn(marks, 'setSeen')
    const answer: Awaited<ReturnType<GitLabDirectory['review']>> =
      kind === 'preparing'
        ? { ok: true, value: { kind: 'preparing' }, fetchedAt: NOW }
        : { ok: false, failure: 'network', retryAt: null }
    vi.spyOn(directory, 'review').mockResolvedValue(answer)

    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind },
      review: null,
    })
    expect(setSeen).not.toHaveBeenCalled()
    expect(marks.readSeen(KEY)).toBeNull()
  })

  it('does not mark a ready snapshot seen when the token changes during its read', async () => {
    const setSeen = vi.spyOn(marks, 'setSeen')
    vi.spyOn(directory, 'review').mockImplementationOnce(() => {
      vi.spyOn(directory, 'identity').mockReturnValue('another-account')
      return Promise.resolve({
        ok: true,
        value: { kind: 'ready', snapshot: current },
        fetchedAt: NOW,
      })
    })

    await expect(service.review(project.id, KEY.iid)).resolves.toMatchObject({
      outcome: { kind: 'failed', failure: 'head-moved' },
      review: null,
    })
    expect(setSeen).not.toHaveBeenCalled()
    expect(marks.readSeen(KEY)).toBeNull()
  })
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let finish: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return {
    promise,
    resolve: (value) => {
      finish(value)
    },
  }
}

describe('the active review', () => {
  it('numbers every change across projects and stops pushing after unsubscribe', async () => {
    const second = new ProjectStore(db).create({
      name: 'Second project',
      host: LOCAL_HOST,
      root: '/fictional/second-project',
      canonicalRoot: '/fictional/second-project',
      now: NOW,
    })
    others = [second]
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    const unsubscribe = service.subscribe(listener)
    expect(service.activeReview(project.id)).toEqual({
      projectId: project.id,
      repo: ROOT,
      atRoot: true,
      repoPath: '',
      revision: 0,
      review: null,
    })
    const ready = await service.review(project.id, KEY.iid)
    const reopened = await service.review(project.id, KEY.iid)
    const other = service.closeReview(second.id)
    const closed = service.closeReview(project.id)

    expect([ready.revision, reopened.revision, other.revision, closed.revision]).toEqual([
      1, 2, 3, 4,
    ])
    expect(listener.mock.calls.map(([state]) => state.revision)).toEqual([1, 2, 3, 4])
    expect(reopened.review).toEqual(ready.review)
    expect(service.activeReview(project.id)).toEqual(closed)
    unsubscribe()
    service.closeReview(project.id)
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('does not let a pending read restore a closed review', async () => {
    const setSeen = vi.spyOn(marks, 'setSeen')
    const pending = deferred<Awaited<ReturnType<GitLabDirectory['review']>>>()
    const entered = deferred<undefined>()
    vi.spyOn(directory, 'review').mockImplementationOnce(() => {
      entered.resolve(undefined)
      return pending.promise
    })
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    const reading = service.review(project.id, KEY.iid)
    await entered.promise
    const closed = service.closeReview(project.id)
    pending.resolve({ ok: true, value: { kind: 'ready', snapshot: current }, fetchedAt: NOW })

    await expect(reading).resolves.toEqual({
      ...closed,
      outcome: { kind: 'failed', failure: 'head-moved', retryAt: null },
    })
    expect(service.activeReview(project.id)).toEqual(closed)
    expect(listener).toHaveBeenCalledExactlyOnceWith(closed)
    expect(setSeen).not.toHaveBeenCalled()
    expect(marks.readSeen(KEY)).toBeNull()
  })

  it('keeps a newer selection when an earlier read completes last', async () => {
    const setSeen = vi.spyOn(marks, 'setSeen')
    const first = current
    const pending = deferred<Awaited<ReturnType<GitLabDirectory['review']>>>()
    const entered = deferred<undefined>()
    vi.spyOn(directory, 'review').mockImplementationOnce(() => {
      entered.resolve(undefined)
      return pending.promise
    })
    const reading = service.review(project.id, KEY.iid)
    await entered.promise
    current = snapshot({ mr: { ...first.mr, iid: 8 } })
    const newer = await service.review(project.id, 8)
    pending.resolve({ ok: true, value: { kind: 'ready', snapshot: first }, fetchedAt: NOW })

    await expect(reading).resolves.toMatchObject({
      revision: newer.revision,
      review: { mr: { iid: 8 } },
      outcome: { kind: 'failed', failure: 'head-moved' },
    })
    expect(service.activeReview(project.id).review?.mr.iid).toBe(8)
    expect(service.activeReview(project.id).revision).toBe(newer.revision)
    expect(marks.readSeen(KEY)).toBeNull()
    expect(marks.readSeen({ ...KEY, iid: 8 })).toEqual({
      versionId: VERSION.id,
      headSha: VERSION.headSha,
      seenAt: NOW,
      notesSeen: 4,
    })
    expect(setSeen).toHaveBeenCalledTimes(1)
  })

  it.each(['preparing', 'failed'] as const)(
    'keeps the last good snapshot after a same-MR %s outcome and clears it for another MR',
    async (kind) => {
      await service.review(project.id, KEY.iid)
      const setSeen = vi.spyOn(marks, 'setSeen')
      const held = service.activeReview(project.id)
      const listener = vi.fn<(state: GitReviewEnvelope) => void>()
      service.subscribe(listener)
      const answer: Awaited<ReturnType<GitLabDirectory['review']>> =
        kind === 'preparing'
          ? { ok: true, value: { kind: 'preparing' }, fetchedAt: NOW }
          : { ok: false, failure: 'network', retryAt: null }
      vi.spyOn(directory, 'review').mockResolvedValue(answer)

      const same = await service.review(project.id, KEY.iid)
      expect(same).toMatchObject({ ...held, outcome: { kind } })
      expect(listener).not.toHaveBeenCalled()
      const different = await service.review(project.id, 8)
      expect(different.review).toBeNull()
      expect(different.revision).toBe(held.revision + 1)
      expect(different.outcome.kind).toBe(kind)
      expect(listener).toHaveBeenCalledTimes(1)
      expect(setSeen).not.toHaveBeenCalled()
      expect(marks.readSeen({ ...KEY, iid: 8 })).toBeNull()
    }
  )

  it('refuses stale file actions without changing marks, the snapshot or the revision', async () => {
    await service.review(project.id, KEY.iid)
    const held = service.activeReview(project.id)
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    const setSeen = vi.spyOn(marks, 'setSeen')
    service.subscribe(listener)
    await expect(
      service.openDiff({
        ...fileRequest(),
        versionId: VERSION.id + 1,
      })
    ).resolves.toEqual({
      failure: 'head-moved',
      retryAt: null,
      error: null,
    })
    await expect(service.openDiff({ ...fileRequest(), iid: KEY.iid + 1 })).resolves.toEqual({
      failure: 'head-moved',
      retryAt: null,
      error: null,
    })
    expect(setSeen).not.toHaveBeenCalled()
    expect(latestVersion).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
    expect(service.activeReview(project.id)).toEqual(held)
  })
})

describe('Git box review writes', () => {
  const thread = {
    id: 'discussion-1',
    path: 'src/a.ts',
    oldPath: 'src/a.ts',
    oldLine: 1,
    newLine: 1,
    resolved: false,
    notes: [
      {
        id: 1,
        body: 'Existing',
        author: { name: 'Author', username: 'author' },
        createdAt: NOW,
      },
    ],
  }
  const kinds = ['comment', 'reply', 'resolve', 'reopen', 'approve', 'unapprove'] as const
  const invoke = (kind: (typeof kinds)[number]): Promise<GitResponse<'git:approve'>> => {
    const base = { projectId: project.id, iid: KEY.iid }
    switch (kind) {
      case 'comment':
        return service.comment({ ...fileRequest(), side: 'modified', line: 1, body: 'New comment' })
      case 'reply':
        return service.reply({ ...base, discussionId: thread.id, body: 'A reply' })
      case 'resolve':
      case 'reopen':
        return service.resolve({ ...base, discussionId: thread.id, resolved: kind === 'resolve' })
      case 'approve':
      case 'unapprove':
        return service.approve({ ...base, versionId: VERSION.id, approve: kind === 'approve' })
    }
  }

  it.each(kinds)('sends %s and publishes the refreshed snapshot', async (kind) => {
    current = snapshot({ threads: [thread] })
    await service.review(project.id, KEY.iid)
    const reviews = vi.spyOn(directory, 'review')
    reviews.mockClear()
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    writeReview.mockImplementationOnce(() => {
      current = { ...current, notes: 5, mr: { ...current.mr, title: 'After write' } }
      return Promise.resolve({ ok: true, value: {}, fetchedAt: NOW })
    })
    await expect(invoke(kind)).resolves.toEqual({ failure: null, retryAt: null, error: null })
    const writes = {
      comment: {
        method: 'POST',
        suffix: '/discussions',
        body: {
          body: 'New comment',
          position: {
            position_type: 'text',
            base_sha: VERSION.baseSha,
            start_sha: VERSION.startSha,
            head_sha: VERSION.headSha,
            old_path: 'src/a.ts',
            new_path: 'src/a.ts',
            new_line: 1,
          },
        },
      },
      reply: {
        method: 'POST',
        suffix: '/discussions/discussion-1/notes',
        body: { body: 'A reply' },
      },
      resolve: { method: 'PUT', suffix: '/discussions/discussion-1', body: { resolved: true } },
      reopen: { method: 'PUT', suffix: '/discussions/discussion-1', body: { resolved: false } },
      approve: { method: 'POST', suffix: '/approve', body: { sha: VERSION.headSha } },
      unapprove: { method: 'POST', suffix: '/unapprove', body: {} },
    } as const
    expect(marks.readSeen(KEY)).toEqual({
      versionId: VERSION.id,
      headSha: VERSION.headSha,
      seenAt: NOW,
      notesSeen: 5,
    })
    const expected = writes[kind]
    expect(writeReview).toHaveBeenCalledExactlyOnceWith(
      { host: KEY.host, path: KEY.project },
      KEY.iid,
      expected.method,
      expected.suffix,
      expected.body
    )
    expect(reviews).toHaveBeenCalledExactlyOnceWith(
      { host: KEY.host, path: KEY.project },
      KEY.iid,
      true
    )
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        revision: 2,
        review: expect.objectContaining({
          mr: expect.objectContaining({ title: 'After write' }),
        }),
      })
    )
  })

  it.each(kinds)('refuses %s after the review head moves', async (kind) => {
    current = snapshot({ threads: [thread] })
    await service.review(project.id, KEY.iid)
    latestVersion.mockResolvedValue({ ok: true, value: VERSION.id + 1, fetchedAt: NOW })
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    await expect(invoke(kind)).resolves.toEqual({
      failure: 'head-moved',
      retryAt: null,
      error: null,
    })
    expect(writeReview).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('maps approval conflicts to head-moved and retains GitLab error text', async () => {
    await service.review(project.id, KEY.iid)
    writeReview.mockResolvedValue({
      ok: false,
      failure: 'conflict',
      retryAt: null,
      error: 'SHA changed',
    })
    await expect(invoke('approve')).resolves.toEqual({
      failure: 'head-moved',
      retryAt: null,
      error: 'SHA changed',
    })
  })

  it.each(['comment', 'reply'] as const)(
    'keeps a rejected %s error and does not publish a failed write',
    async (kind) => {
      current = snapshot({ threads: [thread] })
      await service.review(project.id, KEY.iid)
      const listener = vi.fn<(state: GitReviewEnvelope) => void>()
      service.subscribe(listener)
      writeReview.mockResolvedValue({
        ok: false,
        failure: 'invalid-response',
        retryAt: null,
        error: 'Position is invalid',
      })
      await expect(invoke(kind)).resolves.toEqual({
        failure: 'git-failed',
        retryAt: null,
        error: 'Position is invalid',
      })
      expect(listener).not.toHaveBeenCalled()
    }
  )

  it.each(['comment', 'reply'] as const)(
    'adopts the refreshed review after an accepted %s when only display refs change',
    async (kind) => {
      current = snapshot({ version: { ...VERSION, display: DISPLAY }, threads: [thread] })
      await service.review(project.id, KEY.iid)
      const listener = vi.fn<(state: GitReviewEnvelope) => void>()
      service.subscribe(listener)
      writeReview.mockImplementationOnce(() => {
        current = {
          ...current,
          version: {
            ...current.version,
            display: { baseSha: 'f'.repeat(40), startSha: 'f'.repeat(40), headSha: '1'.repeat(40) },
          },
          threads: [
            {
              ...thread,
              notes: [
                ...thread.notes,
                {
                  id: 2,
                  body: 'Posted',
                  author: { name: 'Author', username: 'author' },
                  createdAt: NOW,
                },
              ],
            },
          ],
        }
        return Promise.resolve({ ok: true, value: {}, fetchedAt: NOW })
      })
      await expect(invoke(kind)).resolves.toEqual({ failure: null, retryAt: null, error: null })
      expect(service.activeReview(project.id).review).toMatchObject({
        version: current.version,
        threads: current.threads,
      })
      expect(listener).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          review: expect.objectContaining({ version: current.version, threads: current.threads }),
        })
      )
    }
  )

  it.each(kinds)('keeps accepted %s successful after a version change', async (kind) => {
    current = snapshot({ threads: [thread] })
    await service.review(project.id, KEY.iid)
    const held = service.activeReview(project.id)
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    writeReview.mockImplementationOnce(() => {
      current = { ...current, notes: 5, version: { ...VERSION, id: VERSION.id + 1 } }
      return Promise.resolve({ ok: true, value: {}, fetchedAt: NOW })
    })
    await expect(invoke(kind)).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: en.git.review.writeRefreshFailed,
    })
    expect(service.activeReview(project.id)).toEqual(held)
    expect(listener).not.toHaveBeenCalled()
    expect(writeReview).toHaveBeenCalledTimes(1)
    expect(marks.readSeen(KEY)?.notesSeen).toBe(4)
  })

  it.each(kinds)('keeps accepted %s successful after a failed refresh', async (kind) => {
    current = snapshot({ threads: [thread] })
    await service.review(project.id, KEY.iid)
    const held = service.activeReview(project.id)
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    vi.spyOn(directory, 'review').mockResolvedValueOnce({
      ok: false,
      failure: 'network',
      retryAt: NOW + 1_000,
      error: 'Recorded network failure',
    })
    await expect(invoke(kind)).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: en.git.review.writeRefreshFailed,
    })
    expect(service.activeReview(project.id)).toEqual(held)
    expect(listener).not.toHaveBeenCalled()
    expect(writeReview).toHaveBeenCalledTimes(1)
    expect(marks.readSeen(KEY)?.notesSeen).toBe(4)
  })

  it('keeps an accepted comment successful while GitLab prepares the review', async () => {
    await service.review(project.id, KEY.iid)
    const held = service.activeReview(project.id)
    const listener = vi.fn<(state: GitReviewEnvelope) => void>()
    service.subscribe(listener)
    vi.spyOn(directory, 'review').mockResolvedValueOnce({
      ok: true,
      value: { kind: 'preparing' },
      fetchedAt: NOW,
    })
    await expect(invoke('comment')).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: en.git.review.writeRefreshFailed,
    })
    expect(service.activeReview(project.id)).toEqual(held)
    expect(listener).not.toHaveBeenCalled()
  })

  it.each(['closed', 'identity'] as const)(
    'keeps an accepted comment successful when the session changes while posting: %s',
    async (change) => {
      await service.review(project.id, KEY.iid)
      const held = service.activeReview(project.id)
      const reviews = vi.spyOn(directory, 'review')
      reviews.mockClear()
      writeReview.mockImplementationOnce(() => {
        if (change === 'closed') service.closeReview(project.id)
        else vi.spyOn(directory, 'identity').mockReturnValue('another-account')
        return Promise.resolve({ ok: true, value: {}, fetchedAt: NOW })
      })
      await expect(invoke('comment')).resolves.toEqual({
        failure: null,
        retryAt: null,
        error: en.git.review.writeRefreshFailed,
      })
      expect(reviews).not.toHaveBeenCalled()
      if (change === 'closed') expect(service.activeReview(project.id).review).toBeNull()
      else expect(service.activeReview(project.id)).toEqual(held)
    }
  )

  it.each(['closed', 'identity'] as const)(
    'does not revive a session that changed while refreshing an accepted comment: %s',
    async (change) => {
      await service.review(project.id, KEY.iid)
      const held = service.activeReview(project.id)
      vi.spyOn(directory, 'review').mockImplementationOnce(() => {
        if (change === 'closed') service.closeReview(project.id)
        else vi.spyOn(directory, 'identity').mockReturnValue('another-account')
        return Promise.resolve({
          ok: true,
          value: { kind: 'ready', snapshot: current },
          fetchedAt: NOW,
        })
      })
      await expect(invoke('comment')).resolves.toEqual({
        failure: null,
        retryAt: null,
        error: en.git.review.writeRefreshFailed,
      })
      if (change === 'closed') expect(service.activeReview(project.id).review).toBeNull()
      else expect(service.activeReview(project.id)).toEqual(held)
    }
  )
})

describe('Git box restored review files', () => {
  it('reads a renamed original by its old path and the modified file by its new path', async () => {
    current = snapshot({
      files: [reviewFile('src/new.ts', { old_path: 'src/old.ts', renamed_file: true })],
    })
    await service.review(project.id, KEY.iid)
    await expect(
      service.reviewFile({ ...fileRequest('src/old.ts'), side: 'original' })
    ).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: null,
      text: `${VERSION.baseSha}:src/old.ts`,
    })
    await expect(
      service.reviewFile({ ...fileRequest('src/new.ts'), side: 'modified' })
    ).resolves.toMatchObject({ failure: null, text: `${VERSION.headSha}:src/new.ts` })
    expect(workspace.readFileAt).toHaveBeenNthCalledWith(1, {
      cwd: ROOT,
      ref: VERSION.baseSha,
      path: 'src/old.ts',
    })
    expect(workspace.readFileAt).toHaveBeenNthCalledWith(2, {
      cwd: ROOT,
      ref: VERSION.headSha,
      path: 'src/new.ts',
    })
    expect(latestVersion).not.toHaveBeenCalled()
    expect(openReviewDiff).not.toHaveBeenCalled()
  })

  it('refuses a different restored version without git or GitLab reads', async () => {
    await service.review(project.id, KEY.iid)
    await expect(
      service.reviewFile({ ...fileRequest(), side: 'modified', versionId: VERSION.id + 1 })
    ).resolves.toEqual({ failure: 'head-moved', retryAt: null, error: null, text: null })
    expect(latestVersion).not.toHaveBeenCalled()
    expect(workspace.fetchRef).not.toHaveBeenCalled()
    expect(workspace.readFileAt).not.toHaveBeenCalled()
  })

  it.each(['added', 'removed'] as const)('returns the empty side of a %s file', async (status) => {
    current = snapshot({
      files: [
        reviewFile('src/file.ts', {
          new_file: status === 'added',
          deleted_file: status === 'removed',
        }),
      ],
    })
    await service.review(project.id, KEY.iid)
    await expect(
      service.reviewFile({
        ...fileRequest('src/file.ts'),
        side: status === 'added' ? 'original' : 'modified',
      })
    ).resolves.toEqual({ failure: null, retryAt: null, error: null, text: '' })
    expect(latestVersion).not.toHaveBeenCalled()
    expect(workspace.readFileAt).not.toHaveBeenCalled()
  })
})

describe('Git box editor diffs', () => {
  it.each(['closed', 'root', 'token', 'no-token', 'file'] as const)(
    'refuses the local %s mismatch without remote checks',
    async (mismatch) => {
      await service.review(project.id, KEY.iid)
      if (mismatch === 'closed') service.closeReview(project.id)
      if (mismatch === 'root') project = { ...project, canonicalRoot: '/another-project' }
      if (mismatch === 'token') vi.spyOn(directory, 'identity').mockReturnValue('another-token')
      if (mismatch === 'no-token') vi.spyOn(directory, 'identity').mockReturnValue(null)
      const request = fileRequest(mismatch === 'file' ? 'missing-from-review.ts' : 'src/a.ts')
      let failure = 'head-moved'
      if (mismatch === 'file') failure = 'refused-target'
      if (mismatch === 'no-token') failure = 'no-token'
      await expect(service.openDiff(request)).resolves.toEqual({
        failure,
        retryAt: null,
        error: null,
      })
      expect(latestVersion).not.toHaveBeenCalled()
      expect(workspace.fetchRef).not.toHaveBeenCalled()
      expect(workspace.readFileAt).not.toHaveBeenCalled()
      expect(openReviewDiff).not.toHaveBeenCalled()
    }
  )

  it('keeps edit mode but blocks comments when workspace content differs from the head', async () => {
    checkedOut('feature')
    vi.mocked(readFile).mockResolvedValue('edited on disk')
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ workspace: true, matches: false, after: '' })
    )
  })

  it('opens workspace text without sending it and checks whether it matches the head', async () => {
    checkedOut('feature')
    await service.review(project.id, KEY.iid)

    await expect(service.openDiff(fileRequest())).resolves.toMatchObject({ failure: null })

    expect(stat).toHaveBeenCalledExactlyOnceWith(`${ROOT}/src/a.ts`)
    expect(workspace.readFileAt).toHaveBeenCalledTimes(2)
    expect(workspace.readFileAt).toHaveBeenCalledWith({
      cwd: ROOT,
      ref: VERSION.baseSha,
      path: 'src/a.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledExactlyOnceWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      path: 'src/a.ts',
      oldPath: 'src/a.ts',
      before: `${VERSION.baseSha}:src/a.ts`,
      after: '',
      workspace: true,
      matches: true,
    })
  })

  it.each(['main', null])('keeps the review read-only on branch %s', async (branch) => {
    checkedOut(branch)
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())

    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ after: `${VERSION.headSha}:src/a.ts`, workspace: false })
    )
    expect(stat).not.toHaveBeenCalled()
  })

  it('keeps a fork read-only even when its source branch name matches', async () => {
    checkedOut('feature')
    current = snapshot({ mr: { ...current.mr, fork: true } })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())

    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ after: `${VERSION.headSha}:src/a.ts`, workspace: false })
    )
    expect(stat).not.toHaveBeenCalled()
  })

  it.each(['missing', 'directory'] as const)(
    'keeps a %s workspace file read-only',
    async (kind) => {
      checkedOut('feature')
      if (kind === 'missing') vi.mocked(stat).mockRejectedValue(new Error('File missing'))
      else {
        vi.mocked(stat).mockResolvedValue({
          isFile: () => false,
        } as Awaited<ReturnType<typeof stat>>)
      }
      await service.review(project.id, KEY.iid)
      await service.openDiff(fileRequest())

      expect(openReviewDiff).toHaveBeenCalledWith(
        ROOT,
        expect.objectContaining({ after: `${VERSION.headSha}:src/a.ts`, workspace: false })
      )
    }
  )

  it('keeps a path outside the project read-only', async () => {
    checkedOut('feature')
    current = snapshot({ files: [reviewFile('../outside.ts')] })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest('../outside.ts'))

    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ after: `${VERSION.headSha}:../outside.ts`, workspace: false })
    )
    expect(stat).not.toHaveBeenCalled()
  })

  it('rechecks the branch when the same review file is opened again', async () => {
    checkedOut('feature')
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())
    checkedOut('main')
    await service.openDiff(fileRequest())

    expect(openReviewDiff).toHaveBeenNthCalledWith(
      1,
      ROOT,
      expect.objectContaining({ workspace: true, after: '' })
    )
    expect(openReviewDiff).toHaveBeenNthCalledWith(
      2,
      ROOT,
      expect.objectContaining({ workspace: false, after: `${VERSION.headSha}:src/a.ts` })
    )
  })

  it('mixes editable and read-only files in one multi-file diff', async () => {
    checkedOut('feature')
    current = snapshot({
      files: [
        reviewFile('editable.ts'),
        reviewFile('removed.ts', { deleted_file: true }),
        reviewFile('missing.ts'),
        reviewFile('../outside.ts'),
      ],
    })
    vi.mocked(stat).mockImplementation((path) =>
      String(path).endsWith('/missing.ts')
        ? Promise.reject(new Error('File missing'))
        : Promise.resolve(REGULAR_FILE)
    )
    await service.review(project.id, KEY.iid)
    await expect(service.openAllDiffs(allRequest())).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: null,
      skipped: 0,
    })

    expect(openReviewDiff).toHaveBeenCalledExactlyOnceWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      title: '!7 changes',
      files: [
        {
          path: 'editable.ts',
          oldPath: 'editable.ts',
          before: `${VERSION.baseSha}:editable.ts`,
          after: '',
          workspace: true,
          matches: true,
        },
        {
          path: 'removed.ts',
          oldPath: 'removed.ts',
          before: `${VERSION.baseSha}:removed.ts`,
          after: '',
          workspace: false,
          matches: true,
        },
        {
          path: 'missing.ts',
          oldPath: 'missing.ts',
          before: `${VERSION.baseSha}:missing.ts`,
          after: `${VERSION.headSha}:missing.ts`,
          workspace: false,
          matches: true,
        },
        {
          path: '../outside.ts',
          oldPath: '../outside.ts',
          before: `${VERSION.baseSha}:../outside.ts`,
          after: `${VERSION.headSha}:../outside.ts`,
          workspace: false,
          matches: true,
        },
      ],
    })
    expect(workspace.readFileAt).toHaveBeenCalledWith({
      cwd: ROOT,
      ref: VERSION.headSha,
      path: 'editable.ts',
    })
    expect(workspace.readStatus).toHaveBeenCalledExactlyOnceWith({ cwd: ROOT })
  })

  it('counts skipped files and stops a multi-file diff at the UTF-8 text bound', async () => {
    const paths = ['first.ts', 'second.ts', 'third.ts', 'fourth.ts']
    const text = 'é'.repeat(1024 * 1024)
    current = snapshot({
      files: [
        reviewFile('image.png', { diff: 'Binary files a/image.png and b/image.png differ\n' }),
        reviewFile('large.ts', { too_large: true }),
        reviewFile('absent.ts'),
        reviewFile('detected.png'),
        ...paths.map((path) => reviewFile(path)),
        reviewFile('overflow.ts'),
        reviewFile('unread.ts'),
      ],
    })
    vi.mocked(workspace.readFileAt).mockImplementation(({ path }) => {
      if (path === 'absent.ts') return Promise.resolve({ ok: true, value: { kind: 'absent' } })
      if (path === 'detected.png') return Promise.resolve({ ok: true, value: { kind: 'binary' } })
      return Promise.resolve({ ok: true, value: { kind: 'text', text } })
    })
    await service.review(project.id, KEY.iid)

    await expect(service.openAllDiffs(allRequest())).resolves.toEqual({
      failure: null,
      retryAt: null,
      error: null,
      skipped: 6,
    })
    expect(openReviewDiff).toHaveBeenCalledExactlyOnceWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      title: '!7 changes',
      files: paths.map((path) => ({
        path,
        oldPath: path,
        before: text,
        after: text,
        workspace: false,
        matches: true,
      })),
    })
    for (const path of ['image.png', 'large.ts', 'unread.ts']) {
      expect(workspace.readFileAt).not.toHaveBeenCalledWith(expect.objectContaining({ path }))
    }
    expect(workspace.fetchRef).toHaveBeenCalledTimes(1)
  })

  it('fetches a review head once for multiple files of the same version', async () => {
    await service.review(project.id, KEY.iid)
    await expect(service.openDiff(fileRequest('src/a.ts'))).resolves.toMatchObject({
      failure: null,
    })
    await expect(service.openDiff(fileRequest('src/b.ts'))).resolves.toMatchObject({
      failure: null,
    })

    expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      remote: 'origin',
      ref: 'refs/merge-requests/7/head',
    })
    expect(workspace.fetchedHead).toHaveBeenCalledTimes(1)
    expect(workspace.readFileAt).toHaveBeenCalledTimes(4)
    expect(openReviewDiff).toHaveBeenCalledTimes(2)
  })

  it('reads a rename from the old base path and the new head path', async () => {
    current = snapshot({
      files: [reviewFile('src/new.ts', { old_path: 'src/old.ts', renamed_file: true })],
    })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest('src/new.ts'))

    expect(workspace.readFileAt).toHaveBeenNthCalledWith(1, {
      cwd: ROOT,
      ref: VERSION.baseSha,
      path: 'src/old.ts',
    })
    expect(workspace.readFileAt).toHaveBeenNthCalledWith(2, {
      cwd: ROOT,
      ref: VERSION.headSha,
      path: 'src/new.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      path: 'src/new.ts',
      oldPath: 'src/old.ts',
      before: `${VERSION.baseSha}:src/old.ts`,
      after: `${VERSION.headSha}:src/new.ts`,
      workspace: false,
      matches: true,
    })
  })

  it('opens an added file with an empty before side and reads only the head', async () => {
    current = snapshot({ files: [reviewFile('added.ts', { new_file: true })] })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest('added.ts'))

    expect(workspace.readFileAt).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      ref: VERSION.headSha,
      path: 'added.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      path: 'added.ts',
      oldPath: 'added.ts',
      before: '',
      after: `${VERSION.headSha}:added.ts`,
      workspace: false,
      matches: true,
    })
  })

  it('opens a deleted file with an empty after side and reads only the base', async () => {
    checkedOut('feature')
    current = snapshot({ files: [reviewFile('deleted.ts', { deleted_file: true })] })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest('deleted.ts'))

    expect(workspace.readFileAt).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      ref: VERSION.baseSha,
      path: 'deleted.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(ROOT, {
      iid: KEY.iid,
      versionId: VERSION.id,
      path: 'deleted.ts',
      oldPath: 'deleted.ts',
      before: `${VERSION.baseSha}:deleted.ts`,
      after: '',
      workspace: false,
      matches: true,
    })
  })

  it('refuses a binary file before fetching refs or opening an editor', async () => {
    current = snapshot({
      files: [
        reviewFile('image.png', { diff: 'Binary files a/image.png and b/image.png differ\n' }),
      ],
    })
    await service.review(project.id, KEY.iid)

    await expect(service.openDiff(fileRequest('image.png'))).resolves.toEqual({
      failure: 'not-text',
      retryAt: null,
      error: null,
    })
    expect(workspace.fetchRef).not.toHaveBeenCalled()
    expect(workspace.readFileAt).not.toHaveBeenCalled()
    expect(openReviewDiff).not.toHaveBeenCalled()
  })

  it('refuses binary content discovered by git even when the summary looked textual', async () => {
    await service.review(project.id, KEY.iid)
    vi.mocked(workspace.readFileAt).mockResolvedValueOnce({ ok: true, value: { kind: 'binary' } })

    await expect(service.openDiff(fileRequest())).resolves.toMatchObject({ failure: 'not-text' })
    expect(openReviewDiff).not.toHaveBeenCalled()
  })

  it('requires a running editor before fetching refs or reading file contents', async () => {
    await service.review(project.id, KEY.iid)
    hasSurface.mockReturnValue(false)

    await expect(service.openDiff(fileRequest())).resolves.toEqual({
      failure: 'no-editor',
      retryAt: null,
      error: null,
    })
    await expect(service.openAllDiffs(allRequest())).resolves.toEqual({
      failure: 'no-editor',
      retryAt: null,
      error: null,
      skipped: 0,
    })
    expect(workspace.fetchRef).not.toHaveBeenCalled()
    expect(workspace.readFileAt).not.toHaveBeenCalled()
    expect(openReviewDiff).not.toHaveBeenCalled()
  })
})

describe('Git box merged-result readers', () => {
  beforeEach(() => {
    current = snapshot({ version: { ...VERSION, display: DISPLAY } })
    vi.mocked(workspace.fetchedHead).mockResolvedValue({ ok: true, value: DISPLAY.headSha })
  })

  it('fetches the merge ref and opens its target and merged contents', async () => {
    await service.review(project.id, KEY.iid)
    await expect(service.openDiff(fileRequest())).resolves.toMatchObject({ failure: null })
    expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      remote: 'origin',
      ref: 'refs/merge-requests/7/merge',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({
        before: `${DISPLAY.baseSha}:src/a.ts`,
        after: `${DISPLAY.headSha}:src/a.ts`,
      })
    )
  })

  it('uses displayed commits for all files and restored reads', async () => {
    await service.review(project.id, KEY.iid)
    await expect(service.openAllDiffs(allRequest())).resolves.toMatchObject({ failure: null })
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({
        files: [
          expect.objectContaining({
            before: `${DISPLAY.baseSha}:src/a.ts`,
            after: `${DISPLAY.headSha}:src/a.ts`,
          }),
          expect.objectContaining({
            before: `${DISPLAY.baseSha}:src/b.ts`,
            after: `${DISPLAY.headSha}:src/b.ts`,
          }),
        ],
      })
    )
    await expect(service.reviewFile({ ...fileRequest(), side: 'original' })).resolves.toMatchObject(
      {
        failure: null,
        text: `${DISPLAY.baseSha}:src/a.ts`,
      }
    )
    await expect(service.reviewFile({ ...fileRequest(), side: 'modified' })).resolves.toMatchObject(
      {
        failure: null,
        text: `${DISPLAY.headSha}:src/a.ts`,
      }
    )
  })

  it('retains source SHA for approvals and review marks', async () => {
    await service.review(project.id, KEY.iid)
    expect(marks.readSeen(KEY)?.headSha).toBe(VERSION.headSha)
    await expect(service.approve({ ...allRequest(), approve: true })).resolves.toMatchObject({
      failure: null,
    })
    expect(writeReview).toHaveBeenCalledWith(
      { host: KEY.host, path: KEY.project },
      KEY.iid,
      'POST',
      '/approve',
      { sha: VERSION.headSha }
    )
  })

  it('compares workspace contents against the merged head while keeping the target before side', async () => {
    checkedOut('feature')
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())
    expect(workspace.readFileAt).toHaveBeenCalledWith({
      cwd: ROOT,
      ref: DISPLAY.headSha,
      path: 'src/a.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({
        before: `${DISPLAY.baseSha}:src/a.ts`,
        after: '',
        workspace: true,
        matches: false,
      })
    )
  })

  it('refuses a merge ref that moved after the snapshot', async () => {
    await service.review(project.id, KEY.iid)
    vi.mocked(workspace.fetchedHead).mockResolvedValue({ ok: true, value: VERSION.headSha })
    await expect(service.openDiff(fileRequest())).resolves.toMatchObject({ failure: 'head-moved' })
    expect(workspace.readFileAt).not.toHaveBeenCalled()
    expect(openReviewDiff).not.toHaveBeenCalled()
  })

  it('fetches a new merged head even when the regular version ID is unchanged', async () => {
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())
    const nextHead = 'f'.repeat(40)
    current = snapshot({ version: { ...VERSION, display: { ...DISPLAY, headSha: nextHead } } })
    vi.mocked(workspace.fetchedHead).mockResolvedValue({ ok: true, value: nextHead })
    await service.review(project.id, KEY.iid)
    await service.openDiff(fileRequest())
    expect(workspace.fetchRef).toHaveBeenCalledTimes(2)
    expect(openReviewDiff).toHaveBeenLastCalledWith(
      ROOT,
      expect.objectContaining({ after: `${nextHead}:src/a.ts` })
    )
  })

  it('refuses comments on a displayed file with different regular hunks', async () => {
    const file = reviewFile('src/a.ts')
    current = { ...current, files: [{ ...file, summary: { ...file.summary, commentable: false } }] }
    await service.review(project.id, KEY.iid)
    await expect(
      service.comment({ ...fileRequest(), side: 'modified', line: 1, body: 'A comment' })
    ).resolves.toMatchObject({ failure: 'refused-target' })
    expect(writeReview).not.toHaveBeenCalled()
  })

  it.each(['baseSha', 'headSha'] as const)(
    'adopts a submitted write when displayed %s changes during refresh',
    async (field) => {
      await service.review(project.id, KEY.iid)
      const listener = vi.fn<(state: GitReviewEnvelope) => void>()
      service.subscribe(listener)
      writeReview.mockImplementationOnce(() => {
        current = {
          ...current,
          version: { ...current.version, display: { ...DISPLAY, [field]: 'f'.repeat(40) } },
        }
        return Promise.resolve({ ok: true, value: {}, fetchedAt: NOW })
      })
      await expect(service.approve({ ...allRequest(), approve: true })).resolves.toEqual({
        failure: null,
        retryAt: null,
        error: null,
      })
      expect(service.activeReview(project.id).review?.version.display).toEqual(
        current.version.display
      )
      expect(listener).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          review: expect.objectContaining({ version: current.version }),
        })
      )
    }
  )
})

describe('Git box checkout freshness', () => {
  const localSha = 'a'.repeat(40)
  const staleSha = 'c'.repeat(40)
  let inventory: WorkspaceModule.BranchEntry[]
  const branch = (name: string, sha: string, remote = false): WorkspaceModule.BranchEntry => ({
    name,
    remote,
    head: name === 'main',
    sha,
    committedAt: NOW,
    author: 'Fixture',
    upstream: null,
    track: { kind: 'none' },
  })
  const checkout = (): ReturnType<GitBoxService['checkout']> =>
    service.checkout(project.id, { kind: 'mr', iid: KEY.iid, sha: VERSION.headSha })

  beforeEach(() => {
    inventory = [
      branch('main', staleSha),
      branch('feature', localSha),
      branch('origin/feature', staleSha, true),
    ]
    vi.spyOn(directory, 'requestOf').mockResolvedValue({ fork: false, sourceBranch: 'feature' })
    vi.mocked(workspace.readBranchInventory).mockImplementation(() =>
      Promise.resolve({ ok: true, value: inventory })
    )
    vi.mocked(workspace.readFetchRefspecs).mockResolvedValue({
      ok: true,
      value: ['+refs/heads/*:refs/remotes/origin/*'],
    })
    vi.mocked(workspace.fetchRef).mockImplementation(({ ref }) => {
      const upstream =
        ref?.startsWith('refs/heads/') === true ? `origin/${ref.slice('refs/heads/'.length)}` : null
      inventory = inventory.map((entry) =>
        entry.name === upstream ? { ...entry, sha: VERSION.headSha } : entry
      )
      return Promise.resolve({ ok: true, value: undefined })
    })
    vi.mocked(workspace.readMergeBase).mockResolvedValue({ ok: true, value: localSha })
    vi.mocked(workspace.switchTo).mockImplementation(({ target }) => {
      checkedOut(target.kind === 'detach' ? null : target.name)
      return Promise.resolve({ ok: true, value: undefined })
    })
    vi.mocked(workspace.fastForward).mockResolvedValue({ ok: true, value: undefined })
  })

  it('fetches first and fast-forwards a behind-only branch to the exact fetched SHA', async () => {
    await expect(checkout()).resolves.toMatchObject({ failure: null, state: { branch: 'feature' } })
    expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      remote: 'origin',
      ref: 'refs/heads/feature',
    })
    expect(workspace.readMergeBase).toHaveBeenCalledWith({
      cwd: ROOT,
      base: VERSION.headSha,
      head: localSha,
    })
    expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      target: { kind: 'local', name: 'feature' },
    })
    expect(workspace.fastForward).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      sha: VERSION.headSha,
    })
    expect(vi.mocked(workspace.readBranchInventory).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(workspace.fetchRef).mock.invocationCallOrder[0] ?? Infinity
    )
    expect(vi.mocked(workspace.fastForward).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(workspace.switchTo).mock.invocationCallOrder[0] ?? Infinity
    )
  })

  it.each([VERSION.headSha, 'd'.repeat(40)])(
    'switches an ahead or diverged branch without changing its commits: %s',
    async (mergeBase) => {
      vi.mocked(workspace.readMergeBase).mockResolvedValue({ ok: true, value: mergeBase })
      await expect(checkout()).resolves.toMatchObject({ failure: null })
      expect(workspace.switchTo).toHaveBeenCalledWith({
        cwd: ROOT,
        target: { kind: 'local', name: 'feature' },
      })
      expect(workspace.fastForward).not.toHaveBeenCalled()
    }
  )

  it('keeps an equal branch at the fetched SHA without needing an ancestry read', async () => {
    inventory = inventory.map((entry) =>
      entry.name === 'feature' ? { ...entry, sha: VERSION.headSha } : entry
    )
    await expect(checkout()).resolves.toMatchObject({ failure: null })
    expect(workspace.readMergeBase).not.toHaveBeenCalled()
    expect(workspace.fastForward).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      sha: VERSION.headSha,
    })
  })

  it('uses the fetched source SHA when the MR card SHA is stale', async () => {
    await expect(
      service.checkout(project.id, { kind: 'mr', iid: KEY.iid, sha: staleSha })
    ).resolves.toMatchObject({ failure: null })
    expect(workspace.fastForward).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      sha: VERSION.headSha,
    })
  })

  it('tracks the freshly fetched origin branch when no local branch exists', async () => {
    inventory = inventory.filter((entry) => entry.name !== 'feature')
    await expect(checkout()).resolves.toMatchObject({ failure: null })
    expect(inventory.find((entry) => entry.name === 'origin/feature')?.sha).toBe(VERSION.headSha)
    expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      target: { kind: 'track', remote: 'origin', name: 'feature' },
    })
    expect(workspace.fastForward).not.toHaveBeenCalled()
  })

  it('rechecks dirty state after fetching before switching or fast-forwarding', async () => {
    vi.mocked(workspace.fetchRef).mockImplementationOnce(() => {
      vi.mocked(workspace.readStatus).mockResolvedValue({
        ok: true,
        value: { branch: 'main', upstream: null, ahead: 0, behind: 0, files: [], clean: false },
      })
      return Promise.resolve({ ok: true, value: undefined })
    })
    await expect(checkout()).resolves.toMatchObject({ failure: 'dirty' })
    expect(workspace.switchTo).not.toHaveBeenCalled()
    expect(workspace.fastForward).not.toHaveBeenCalled()
  })

  describe('branches-tab checkout', () => {
    beforeEach(() => {
      inventory = inventory.map((entry): WorkspaceModule.BranchEntry =>
        entry.name === 'feature'
          ? {
              ...entry,
              upstream: 'origin/feature',
              track: { kind: 'tracking', ahead: 0, behind: 1 },
            }
          : entry
      )
    })

    const localCheckout = (): ReturnType<GitBoxService['checkout']> =>
      service.checkout(project.id, { kind: 'local', name: 'feature' })

    it('fetches a tracked origin branch and fast-forwards to its exact fetched SHA', async () => {
      const requestOf = vi.spyOn(directory, 'requestOf')
      await expect(localCheckout()).resolves.toMatchObject({
        failure: null,
        state: { branch: 'feature' },
      })
      expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        remote: 'origin',
        ref: 'refs/heads/feature',
      })
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'local', name: 'feature' },
      })
      expect(workspace.fastForward).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        sha: VERSION.headSha,
      })
      expect(requestOf).not.toHaveBeenCalled()
    })

    it.each([VERSION.headSha, 'd'.repeat(40)])(
      'switches an ahead or diverged local branch without fast-forwarding: %s',
      async (mergeBase) => {
        vi.mocked(workspace.readMergeBase).mockResolvedValue({ ok: true, value: mergeBase })
        await expect(localCheckout()).resolves.toMatchObject({ failure: null })
        expect(workspace.fetchRef).toHaveBeenCalledTimes(1)
        expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
          cwd: ROOT,
          target: { kind: 'local', name: 'feature' },
        })
        expect(workspace.fastForward).not.toHaveBeenCalled()
      }
    )

    it.each([
      { upstream: null, track: { kind: 'none' } },
      { upstream: 'origin/feature', track: { kind: 'gone' } },
      { upstream: 'backup/feature', track: { kind: 'tracking', ahead: 0, behind: 1 } },
      { upstream: 'origin/--invalid', track: { kind: 'tracking', ahead: 0, behind: 1 } },
    ] satisfies Pick<WorkspaceModule.BranchEntry, 'upstream' | 'track'>[])(
      'switches without fetching when the origin upstream is unavailable: %o',
      async (tracking) => {
        inventory = inventory.map((entry) =>
          entry.name === 'feature' ? { ...entry, ...tracking } : entry
        )
        await expect(localCheckout()).resolves.toMatchObject({ failure: null })
        expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
          cwd: ROOT,
          target: { kind: 'local', name: 'feature' },
        })
        expect(workspace.fetchRef).not.toHaveBeenCalled()
        expect(workspace.readMergeBase).not.toHaveBeenCalled()
        expect(workspace.fastForward).not.toHaveBeenCalled()
      }
    )

    it('switches locally when the fetch refspec does not map the upstream', async () => {
      vi.mocked(workspace.readFetchRefspecs).mockResolvedValue({
        ok: true,
        value: ['+refs/heads/main:refs/remotes/origin/main'],
      })
      await expect(localCheckout()).resolves.toMatchObject({ failure: null })
      expect(workspace.fetchRef).not.toHaveBeenCalled()
      expect(workspace.fastForward).not.toHaveBeenCalled()
    })

    it('still switches locally when fetching fails', async () => {
      vi.mocked(workspace.fetchRef).mockResolvedValueOnce({
        ok: false,
        error: new workspace.GitError('Recorded offline failure', ROOT),
      })
      await expect(localCheckout()).resolves.toMatchObject({
        failure: null,
        state: { branch: 'feature' },
      })
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'local', name: 'feature' },
      })
      expect(workspace.fetchedHead).not.toHaveBeenCalled()
      expect(workspace.fastForward).not.toHaveBeenCalled()
    })

    it('still switches locally when the fetched SHA cannot be read', async () => {
      vi.mocked(workspace.fetchedHead).mockResolvedValueOnce({
        ok: false,
        error: new workspace.GitError('Recorded FETCH_HEAD read failure', ROOT),
      })
      await expect(localCheckout()).resolves.toMatchObject({ failure: null })
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'local', name: 'feature' },
      })
      expect(workspace.fastForward).not.toHaveBeenCalled()
    })

    it('fetches a remote-only branch before tracking its refreshed origin ref', async () => {
      inventory = inventory.filter((entry) => entry.name !== 'feature')
      await expect(
        service.checkout(project.id, { kind: 'remote', name: 'feature' })
      ).resolves.toMatchObject({ failure: null })
      expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        remote: 'origin',
        ref: 'refs/heads/feature',
      })
      expect(inventory.find((entry) => entry.name === 'origin/feature')?.sha).toBe(VERSION.headSha)
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'track', remote: 'origin', name: 'feature' },
      })
      expect(vi.mocked(workspace.switchTo).mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(workspace.fetchRef).mock.invocationCallOrder[0] ?? Infinity
      )
    })

    it('still tracks the existing origin ref when the remote fetch fails', async () => {
      inventory = inventory.filter((entry) => entry.name !== 'feature')
      vi.mocked(workspace.fetchRef).mockResolvedValueOnce({
        ok: false,
        error: new workspace.GitError('Recorded offline failure', ROOT),
      })
      await expect(
        service.checkout(project.id, { kind: 'remote', name: 'feature' })
      ).resolves.toMatchObject({ failure: null })
      expect(workspace.fetchRef).toHaveBeenCalledTimes(1)
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'track', remote: 'origin', name: 'feature' },
      })
      expect(workspace.fastForward).not.toHaveBeenCalled()
    })

    it('fetches the upstream name when it differs from the local name', async () => {
      inventory = inventory.map((entry) =>
        entry.name === 'feature' ? { ...entry, upstream: 'origin/release/feature' } : entry
      )
      inventory.push(branch('origin/release/feature', staleSha, true))
      vi.mocked(workspace.readFetchRefspecs).mockResolvedValue({
        ok: true,
        value: ['+refs/heads/release/feature:refs/remotes/origin/release/feature'],
      })
      await expect(localCheckout()).resolves.toMatchObject({ failure: null })
      expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        remote: 'origin',
        ref: 'refs/heads/release/feature',
      })
      expect(workspace.switchTo).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        target: { kind: 'local', name: 'feature' },
      })
      expect(workspace.fastForward).toHaveBeenCalledExactlyOnceWith({
        cwd: ROOT,
        sha: VERSION.headSha,
      })
    })
  })

  it.each([false, true])('keeps MR checkout strict when fetching fails, fork=%s', async (fork) => {
    vi.spyOn(directory, 'requestOf').mockResolvedValue({ fork, sourceBranch: 'feature' })
    vi.mocked(workspace.fetchRef).mockResolvedValueOnce({
      ok: false,
      error: new workspace.GitError('Recorded offline failure', ROOT),
    })
    await expect(checkout()).resolves.toMatchObject({ failure: 'git-failed' })
    expect(workspace.switchTo).not.toHaveBeenCalled()
    expect(workspace.fastForward).not.toHaveBeenCalled()
  })

  it('keeps fork checkout on the guarded detached MR head', async () => {
    vi.spyOn(directory, 'requestOf').mockResolvedValue({ fork: true, sourceBranch: 'feature' })
    await expect(checkout()).resolves.toMatchObject({ failure: null })
    expect(workspace.fetchRef).toHaveBeenCalledExactlyOnceWith({
      cwd: ROOT,
      remote: 'origin',
      ref: 'refs/merge-requests/7/head',
    })
    expect(workspace.switchTo).toHaveBeenCalledWith({
      cwd: ROOT,
      target: { kind: 'detach', sha: VERSION.headSha },
    })
    expect(workspace.fastForward).not.toHaveBeenCalled()
  })
})

describe('Git box MR card review flags', () => {
  it.each([
    { notesSeen: 4, notes: 7, head: VERSION.headSha, newNotes: 3, newCommits: false },
    { notesSeen: 4, notes: 2, head: VERSION.headSha, newNotes: 0, newCommits: false },
    { notesSeen: null, notes: 7, head: 'd'.repeat(40), newNotes: null, newCommits: true },
    { notesSeen: 0, notes: 2, head: 'd'.repeat(40), newNotes: 2, newCommits: true },
  ])('compares notes and the source head against the saved review: %o', async (entry) => {
    marks.setSeen(KEY, VERSION.id, VERSION.headSha, NOW - 100, entry.notesSeen)
    vi.spyOn(directory, 'requests').mockResolvedValue({
      ok: true,
      fetchedAt: NOW,
      value: {
        rows: [
          {
            ...current.mr,
            draft: false,
            sha: entry.head,
            createdAt: 0,
            updatedAt: NOW,
            notes: entry.notes,
            unresolved: false,
            diff: null,
            facts: null,
            pipeline: null,
          },
        ],
        complete: true,
        username: 'me',
        protectedBranches: [],
        defaultBranch: 'main',
      },
    })
    const result = await service.requests(project.id)
    expect(result.rows[0]?.reviewed).toEqual({
      at: NOW - 100,
      newCommits: entry.newCommits,
      newNotes: entry.newNotes,
    })
  })

  it('leaves an MR with no saved review unflagged', async () => {
    vi.spyOn(directory, 'requests').mockResolvedValue({
      ok: true,
      fetchedAt: NOW,
      value: {
        rows: [
          {
            ...current.mr,
            draft: false,
            sha: VERSION.headSha,
            createdAt: 0,
            updatedAt: NOW,
            notes: 4,
            unresolved: false,
            diff: null,
            facts: null,
            pipeline: null,
          },
        ],
        complete: true,
        username: 'me',
        protectedBranches: [],
        defaultBranch: 'main',
      },
    })
    expect((await service.requests(project.id)).rows[0]?.reviewed).toBeNull()
    expect(marks.readSeen(KEY)).toBeNull()
  })
})

describe('a project with several repositories', () => {
  const MOBILE = `${ROOT}/mobile`
  const WEB = `${ROOT}/web`
  const child = (root: string): Repo => ({
    id: root,
    root,
    name: root.slice(ROOT.length + 1),
    worktreeOf: null,
  })

  function multiService(
    options: {
      readonly busy?: readonly string[]
      readonly containing?: readonly string[]
      readonly repos?: readonly Repo[]
    } = {}
  ): GitBoxService {
    const repos = options.repos ?? [child(MOBILE), child(WEB)]
    const resolution = (id: string, repo: string | undefined): RepoResolution => {
      if (id !== project.id) return { kind: 'unknown-repo' }
      if (repo === undefined) return { kind: 'repo-required' }
      const found = repos.find((each) => each.id === repo)
      return found === undefined
        ? { kind: 'unknown-repo' }
        : { kind: 'repo', repo: found, atRoot: false, projectRoot: ROOT }
    }
    const atPlace = (id: string, repoPath: string): RepoResolution =>
      resolution(id, repoPath === '' ? undefined : `${ROOT}/${repoPath}`)
    return new GitBoxService({
      project: (id) => adopted().find((each) => each.id === id) ?? null,
      projects: () => adopted(),
      projectBusy: (id) => options.busy?.includes(id) ?? false,
      repos: {
        resolve: resolution,
        resolveOpen: (id, repo) => Promise.resolve(resolution(id, repo)),
        resolvePath: atPlace,
        resolvePathOpen: (id, repoPath) => Promise.resolve(atPlace(id, repoPath)),
        knownReposOf: (id) => (id === project.id ? repos : null),
        rootRepoOf: (of) => rootRepo(of),
        projectsContaining: () => options.containing ?? [],
      },
      gitlab: directory,
      marks,
      editor,
      now: () => NOW,
    })
  }

  const branch = (name: string): workspace.BranchEntry => ({
    name,
    remote: false,
    head: true,
    sha: 'a'.repeat(40),
    committedAt: 1,
    author: 'Author',
    upstream: null,
    track: { kind: 'none' },
  })

  it('asks for a repository instead of reading the project folder', async () => {
    const multi = multiService()
    expect(await multi.state(project.id)).toMatchObject({
      available: false,
      failure: 'repo-required',
    })
    expect(await multi.state(project.id, '/elsewhere')).toMatchObject({
      available: false,
      failure: 'unknown-repo',
    })
    expect(workspace.readStatus).not.toHaveBeenCalled()
  })

  it('reads git in the chosen repository, never the project folder', async () => {
    vi.mocked(workspace.readBranchInventory).mockResolvedValue({ ok: true, value: [] })
    const state = await multiService().state(project.id, MOBILE)
    const folders = vi.mocked(workspace.readStatus).mock.calls.map(([options]) => options.cwd)
    expect(state.available).toBe(true)
    expect(folders).toContain(MOBILE)
    expect(folders).not.toContain(ROOT)
  })

  it('keeps each repository’s review apart', async () => {
    const multi = multiService()
    await multi.review(project.id, KEY.iid, MOBILE)
    expect(multi.activeReview(project.id, MOBILE)).toMatchObject({
      repo: MOBILE,
      review: { mr: { iid: KEY.iid } },
    })
    expect(multi.activeReview(project.id, WEB).review).toBeNull()
    expect(multi.activeReview(project.id).review).toBeNull()
  })

  it('opens a child repository’s changes in the project’s editor, named by its place', async () => {
    checkedOut('main')
    const multi = multiService()
    await multi.review(project.id, KEY.iid, MOBILE)
    await expect(multi.openDiff({ ...fileRequest(), repo: MOBILE })).resolves.toMatchObject({
      failure: null,
    })
    expect(hasSurface).toHaveBeenCalledWith({ host: LOCAL_HOST, root: ROOT })
    expect(workspace.readFileAt).toHaveBeenCalledWith({
      cwd: MOBILE,
      ref: VERSION.baseSha,
      path: 'src/a.ts',
    })
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ path: 'src/a.ts', repoPath: 'mobile', workspace: false })
    )
  })

  it('refuses a repository whose place in the project cannot be written', async () => {
    const moved = { ...child(MOBILE), id: '/elsewhere/mobile', root: '/elsewhere/mobile' }
    const multi = multiService({ repos: [moved, child(WEB)] })
    expect(await multi.state(project.id, moved.id)).toMatchObject({
      available: false,
      failure: 'unknown-repo',
    })
    await multi.review(project.id, KEY.iid, moved.id)
    expect(multi.activeReview(project.id, moved.id).review).toBeNull()
    expect(workspace.readStatus).not.toHaveBeenCalled()
  })

  it('answers a request that names the repository by its place in the project', async () => {
    checkedOut('main')
    const multi = multiService()
    await multi.review(project.id, KEY.iid, MOBILE)
    expect(multi.activeReview(project.id, undefined, 'mobile')).toMatchObject({
      repo: MOBILE,
      atRoot: false,
      repoPath: 'mobile',
      review: { mr: { iid: KEY.iid } },
    })
    expect(multi.activeReview(project.id, undefined, 'web').review).toBeNull()
    expect(multi.activeReview(project.id, undefined, 'elsewhere').review).toBeNull()
    await expect(
      multi.openAllDiffs({ ...allRequest(), repoPath: 'mobile' })
    ).resolves.toMatchObject({ failure: null })
    expect(openReviewDiff).toHaveBeenCalledWith(
      ROOT,
      expect.objectContaining({ repoPath: 'mobile' })
    )
  })

  it('refuses a checkout while an agent works in another project holding the repository', async () => {
    vi.mocked(workspace.readBranchInventory).mockResolvedValue({ ok: true, value: [] })
    const outcome = await multiService({ busy: ['other'], containing: ['other'] }).checkout(
      project.id,
      { kind: 'local', name: 'main' },
      MOBILE
    )
    expect(outcome.failure).toBe('agent-busy')
    expect(workspace.switchTo).not.toHaveBeenCalled()
  })

  it('lists another checkout of the same remote in this project by project and repository', async () => {
    vi.mocked(workspace.readBranchInventory).mockResolvedValue({
      ok: true,
      value: [branch('main')],
    })
    const state = await multiService().state(project.id, MOBILE)
    expect(state.branches[0]?.elsewhere).toEqual([
      { projectId: project.id, repo: WEB, atRoot: false, name: 'Review project · web' },
    ])
  })

  it('refuses a checkout while a project whose folder holds the repository works, unread or not', async () => {
    vi.mocked(workspace.readBranchInventory).mockResolvedValue({ ok: true, value: [] })
    const parent = new ProjectStore(db).create({
      name: 'Parent',
      host: LOCAL_HOST,
      root: '/fictional',
      canonicalRoot: '/fictional',
      now: NOW,
    })
    others = [parent]
    const outcome = await multiService({ busy: [parent.id] }).checkout(
      project.id,
      { kind: 'local', name: 'main' },
      MOBILE
    )
    expect(outcome.failure).toBe('agent-busy')
    expect(workspace.switchTo).not.toHaveBeenCalled()
  })
})

describe('resolving a repository for a single-repo project', () => {
  it('cancels a pending review read when the review is closed before discovery answers', async () => {
    const pending = service.review(project.id, KEY.iid)
    service.closeReview(project.id)
    await expect(pending).resolves.toMatchObject({
      outcome: { kind: 'failed', failure: 'head-moved' },
    })
    expect(service.activeReview(project.id).review).toBeNull()
  })

  it('keeps answering from the project folder when its repositories are not known', async () => {
    await service.review(project.id, KEY.iid)
    const forgetful = new GitBoxService({
      project: (id) => (id === project.id ? project : null),
      projects: () => [project],
      projectBusy: () => false,
      repos: {
        resolve: () => ({ kind: 'unknown-repo' }),
        resolveOpen: () => Promise.resolve({ kind: 'unknown-repo' }),
        resolvePath: () => ({ kind: 'unknown-repo' }),
        resolvePathOpen: () => Promise.resolve({ kind: 'unknown-repo' }),
        knownReposOf: () => null,
        rootRepoOf: (of) => rootRepo(of),
        projectsContaining: () => [],
      },
      gitlab: directory,
      marks,
      editor,
      now: () => NOW,
    })
    vi.mocked(workspace.readBranchInventory).mockResolvedValue({ ok: true, value: [] })
    await expect(forgetful.state(project.id)).resolves.toMatchObject({ available: true })
    expect(vi.mocked(workspace.readStatus).mock.calls.at(-1)?.[0].cwd).toBe(ROOT)
    expect(forgetful.activeReview(project.id)).toMatchObject({ repo: ROOT, atRoot: true })
  })
})
