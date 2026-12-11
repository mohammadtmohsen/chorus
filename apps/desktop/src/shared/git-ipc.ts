import { z } from 'zod'

export function isRepoPath(value: string): boolean {
  return (
    value === '' ||
    (value.length <= 1024 &&
      !/^[A-Za-z]:(\/|$)/.test(value) &&
      !value.includes('\\') &&
      !value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'))
  )
}

export const RepoPath = z.string().refine(isRepoPath)

export const GitProject = z
  .object({ projectId: z.string().min(1), repo: z.string().min(1).optional() })
  .strict()

export const GitPlaced = GitProject.extend({ repoPath: RepoPath.optional() }).strict()

export const GitFailure = z.enum([
  'not-local',
  'repo-required',
  'unknown-repo',
  'not-a-repository',
  'dirty',
  'agent-busy',
  'refused-target',
  'unsupported-remote',
  'git-failed',
  'no-token',
  'unauthorized',
  'forbidden',
  'not-found',
  'rate-limited',
  'network',
  'head-moved',
  'not-gitlab',
  'not-text',
  'no-editor',
])
export type GitFailure = z.infer<typeof GitFailure>

export const GitClone = z.object({
  projectId: z.string().min(1),
  repo: z.string().min(1).nullable().default(null),
  atRoot: z.boolean().default(true),
  name: z.string(),
})

export const MrRow = z.object({
  iid: z.number().int().positive(),
  title: z.string(),
  webUrl: z.url(),
  draft: z.boolean(),
  labels: z.array(
    z.object({ name: z.string(), color: z.string().nullable(), textColor: z.string().nullable() })
  ),
  author: z.object({ username: z.string(), name: z.string() }),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  sha: z.string(),
  fork: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  notes: z.number().int().nonnegative(),
  unresolved: z.boolean(),
  reviewed: z
    .object({
      at: z.number().int(),
      newCommits: z.boolean(),
      newNotes: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  facts: z
    .object({
      approved: z.boolean(),
      approvalsLeft: z.number().int().nonnegative().nullable(),
      approvedBy: z.array(z.object({ username: z.string(), name: z.string() })).nullable(),
      reviewers: z.array(z.object({ username: z.string(), name: z.string() })).nullable(),
      resolvableDiscussionsCount: z.number().int().nonnegative().nullable(),
      resolvedDiscussionsCount: z.number().int().nonnegative().nullable(),
      conflicts: z.boolean(),
      shouldBeRebased: z.boolean(),
      mergeableDiscussionsState: z.boolean().nullable(),
    })
    .nullable(),
  diff: z
    .object({
      added: z.number().int().nonnegative(),
      removed: z.number().int().nonnegative(),
      files: z.number().int().nonnegative(),
    })
    .nullable(),
  pipeline: z
    .object({
      id: z.number().int().positive(),
      projectId: z.number().int().positive(),
      status: z.string(),
      webUrl: z.url(),
    })
    .nullable(),
  elsewhere: z.array(GitClone),
})
export type MrRow = z.infer<typeof MrRow>

export const ReviewVersion = z.object({
  id: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/),
  startSha: z.string().regex(/^[0-9a-f]{40}$/),
  display: z.object({
    baseSha: z.string().regex(/^[0-9a-f]{40}$/),
    startSha: z.string().regex(/^[0-9a-f]{40}$/),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
})
export type ReviewVersion = z.infer<typeof ReviewVersion>

export const GitReviewFile = z.object({
  path: z.string().min(1),
  oldPath: z.string(),
  status: z.enum(['added', 'removed', 'modified', 'renamed']),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  binary: z.boolean(),
  collapsed: z.boolean(),
  tooLarge: z.boolean(),
  commentable: z.boolean(),
  threads: z.number().int().nonnegative(),
})
export type GitReviewFile = z.infer<typeof GitReviewFile>

export const GitReviewThread = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  oldPath: z.string(),
  oldLine: z.number().int().positive().nullable(),
  newLine: z.number().int().positive().nullable(),
  resolved: z.boolean(),
  notes: z.array(
    z.object({
      id: z.number().int().positive(),
      body: z.string(),
      author: MrRow.shape.author,
      createdAt: z.number().int(),
    })
  ),
})
export type GitReviewThread = z.infer<typeof GitReviewThread>

export const GitReviewReady = z.object({
  kind: z.literal('ready'),
  mr: MrRow.pick({
    iid: true,
    title: true,
    webUrl: true,
    author: true,
    sourceBranch: true,
    targetBranch: true,
    labels: true,
    fork: true,
  }).extend({ description: z.string() }),
  version: ReviewVersion,
  pipeline: MrRow.shape.pipeline,
  approvals: z
    .object({
      approved: z.boolean(),
      approvalsRequired: z.number().int().nonnegative().nullable(),
      approvalsLeft: z.number().int().nonnegative().nullable(),
      approvers: z.array(z.string()),
      userHasApproved: z.boolean(),
      userCanApprove: z.boolean(),
    })
    .nullable(),
  files: z.array(GitReviewFile),
  threads: z.array(GitReviewThread),
  complete: z.boolean(),
  updatedSinceReview: z.boolean(),
})
export type GitReviewReady = z.infer<typeof GitReviewReady>

export const GitReview = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('preparing') }),
  z.object({
    kind: z.literal('failed'),
    failure: GitFailure,
    retryAt: z.number().int().nullable(),
  }),
  GitReviewReady,
])
export type GitReview = z.infer<typeof GitReview>

export const GitReviewEnvelope = z.object({
  projectId: z.string().min(1),
  repo: z.string().min(1).nullable().default(null),
  atRoot: z.boolean().default(true),
  repoPath: RepoPath.nullable().default(null),
  revision: z.number().int().nonnegative(),
  review: GitReviewReady.nullable(),
})
export type GitReviewEnvelope = z.infer<typeof GitReviewEnvelope>

export const GitReviewOutcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('preparing') }),
  z.object({
    kind: z.literal('failed'),
    failure: GitFailure,
    retryAt: z.number().int().nullable(),
  }),
])
export type GitReviewOutcome = z.infer<typeof GitReviewOutcome>

export const GitReviewReply = GitReviewEnvelope.extend({ outcome: GitReviewOutcome })
export type GitReviewReply = z.infer<typeof GitReviewReply>

export const GIT_REVIEW_PUSH_CHANNEL = 'git:reviewChanged'

export const GitReviewRequest = GitProject.extend({ iid: z.number().int().positive() }).strict()
const GitPlacedReviewRequest = GitPlaced.extend({ iid: z.number().int().positive() }).strict()
export const GitReviewVersionRequest = GitPlacedReviewRequest.extend({
  versionId: z.number().int().positive(),
}).strict()
export const GitReviewFileRequest = GitReviewVersionRequest.extend({
  path: z.string().min(1),
}).strict()
export const GitOpenDiffRequest = GitReviewFileRequest.extend({
  replace: z.string().min(1).optional(),
}).strict()
export const GitReviewFileReadRequest = GitReviewFileRequest.extend({
  side: z.enum(['original', 'modified']),
}).strict()

const GitCommentBody = z.string().refine((body) => body.trim().length > 0)
export const GitCommentRequest = GitReviewFileRequest.extend({
  side: z.enum(['original', 'modified']),
  line: z.number().int().positive(),
  body: GitCommentBody,
}).strict()
export const GitReplyRequest = GitPlacedReviewRequest.extend({
  discussionId: z.string().min(1),
  body: GitCommentBody,
}).strict()
export const GitResolveRequest = GitPlacedReviewRequest.extend({
  discussionId: z.string().min(1),
  resolved: z.boolean(),
}).strict()

const GitDiffResult = z.object({
  failure: GitFailure.nullable(),
  retryAt: z.number().int().nullable(),
  error: z.string().nullable(),
})

export const GitRequests = z.object({
  rows: z.array(MrRow),
  complete: z.boolean(),
  fetchedAt: z.number().int().nullable(),
  failure: GitFailure.nullable(),
  retryAt: z.number().int().nullable(),
  username: z.string().nullable(),
  protectedBranches: z.array(z.string()),
  defaultBranch: z.string().nullable(),
})
export type GitRequests = z.infer<typeof GitRequests>

export const GitTrack = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('gone') }),
  z.object({
    kind: z.literal('tracking'),
    ahead: z.number().int().nonnegative(),
    behind: z.number().int().nonnegative(),
  }),
])

export const GitBranch = z.object({
  name: z.string().min(1),
  kind: z.enum(['local', 'remote']),
  head: z.boolean(),
  sha: z.string(),
  changedAt: z.number().int(),
  author: z.string().nullable(),
  upstream: z.string().nullable(),
  track: GitTrack,
  elsewhere: z.array(GitClone),
})
export type GitBranch = z.infer<typeof GitBranch>

export const GitProvider = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('gitlab'),
    host: z.string(),
    path: z.string(),
    connected: z.boolean(),
  }),
  z.object({ kind: z.literal('other'), host: z.string().nullable() }),
])

export const GitSyncNote = z.enum([
  'fetched',
  'fast-forwarded',
  'up-to-date',
  'ahead',
  'diverged',
  'dirty',
  'no-upstream',
  'gone',
  'other-remote',
  'agent-busy',
])
export type GitSyncNote = z.infer<typeof GitSyncNote>

export const GitBoxState = z.object({
  available: z.boolean(),
  failure: GitFailure.nullable(),
  branch: z.string().nullable(),
  track: GitTrack,
  dirty: z.array(z.string()).max(50),
  dirtyCount: z.number().int().nonnegative(),
  branches: z.array(GitBranch),
  provider: GitProvider,
  readAt: z.number().int().nullable(),
  syncedAt: z.number().int().nullable(),
  syncNote: GitSyncNote.nullable(),
  error: z.string().nullable(),
})
export type GitBoxState = z.infer<typeof GitBoxState>

export const GitCheckoutTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), name: z.string().min(1) }),
  z.object({ kind: z.literal('remote'), name: z.string().min(1) }),
  z.object({
    kind: z.literal('mr'),
    iid: z.number().int().positive(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
])
export type GitCheckoutTarget = z.infer<typeof GitCheckoutTarget>

export const GIT_CONTRACT = {
  'git:state': { request: GitProject, response: GitBoxState },
  'git:requests': { request: GitProject, response: GitRequests },
  'git:review': { request: GitReviewRequest, response: GitReviewReply },
  'git:activeReview': { request: GitPlaced, response: GitReviewEnvelope },
  'git:closeReview': { request: GitProject, response: GitReviewEnvelope },
  'git:reviewFile': {
    request: GitReviewFileReadRequest,
    response: GitDiffResult.extend({ text: z.string().nullable() }),
  },
  'git:comment': { request: GitCommentRequest, response: GitDiffResult },
  'git:reply': { request: GitReplyRequest, response: GitDiffResult },
  'git:resolve': { request: GitResolveRequest, response: GitDiffResult },
  'git:approve': {
    request: GitReviewVersionRequest.extend({ approve: z.boolean() }).strict(),
    response: GitDiffResult,
  },
  'git:openDiff': {
    request: GitOpenDiffRequest,
    response: GitDiffResult,
  },
  'git:openAllDiffs': {
    request: GitReviewVersionRequest,
    response: GitDiffResult.extend({ skipped: z.number().int().nonnegative() }),
  },
  'git:fetch': { request: GitProject, response: GitBoxState },
  'git:sync': { request: GitProject, response: GitBoxState },
  'git:checkout': {
    request: GitProject.extend({ target: GitCheckoutTarget }).strict(),
    response: z.object({ state: GitBoxState, failure: GitFailure.nullable() }),
  },
} as const

export type GitContract = typeof GIT_CONTRACT
export type GitChannel = keyof GitContract
export type GitRequest<C extends GitChannel> = z.infer<GitContract[C]['request']>
export type GitResponse<C extends GitChannel> = z.infer<GitContract[C]['response']>
export const GIT_CHANNELS = Object.keys(GIT_CONTRACT) as GitChannel[]

export interface GitApi {
  readonly readGitReviewFile: (
    request: GitRequest<'git:reviewFile'>
  ) => Promise<GitResponse<'git:reviewFile'>>
  readonly commentOnGit: (request: GitRequest<'git:comment'>) => Promise<GitResponse<'git:comment'>>
  readonly replyToGitThread: (request: GitRequest<'git:reply'>) => Promise<GitResponse<'git:reply'>>
  readonly resolveGitThread: (
    request: GitRequest<'git:resolve'>
  ) => Promise<GitResponse<'git:resolve'>>
  readonly approveGitReview: (
    request: GitRequest<'git:approve'>
  ) => Promise<GitResponse<'git:approve'>>
  readonly readActiveGitReview: (
    request: GitRequest<'git:activeReview'>
  ) => Promise<GitResponse<'git:activeReview'>>
  readonly closeGitReview: (
    request: GitRequest<'git:closeReview'>
  ) => Promise<GitResponse<'git:closeReview'>>
  readonly onGitReviewChanged: (listener: (state: GitReviewEnvelope) => void) => () => void
  readonly readGitState: (request: GitRequest<'git:state'>) => Promise<GitResponse<'git:state'>>
  readonly readGitRequests: (
    request: GitRequest<'git:requests'>
  ) => Promise<GitResponse<'git:requests'>>
  readonly readGitReview: (request: GitRequest<'git:review'>) => Promise<GitResponse<'git:review'>>
  readonly openGitDiff: (
    request: GitRequest<'git:openDiff'>
  ) => Promise<GitResponse<'git:openDiff'>>
  readonly openGitAllDiffs: (
    request: GitRequest<'git:openAllDiffs'>
  ) => Promise<GitResponse<'git:openAllDiffs'>>
  readonly fetchGit: (request: GitRequest<'git:fetch'>) => Promise<GitResponse<'git:fetch'>>
  readonly syncGit: (request: GitRequest<'git:sync'>) => Promise<GitResponse<'git:sync'>>
  readonly checkoutGit: (
    request: GitRequest<'git:checkout'>
  ) => Promise<GitResponse<'git:checkout'>>
}

export function formatGitTime(timestamp: number): string {
  const date = new Date(timestamp)
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric'
  return date.toLocaleString([], options)
}

export function formatGitRequestTime(
  timestamp: number,
  now: number,
  label: 'Updated' | 'Created' | 'Reviewed' | 'CommitsSinceReview' = 'Updated'
): { readonly key: string; readonly values: { readonly count?: number; readonly time?: string } } {
  const prefix = `git.request${label}`
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000)
  if (minutes < 1) return { key: `${prefix}Now`, values: {} }
  if (minutes < 60) return { key: `${prefix}Minutes`, values: { count: minutes } }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { key: `${prefix}Hours`, values: { count: hours } }
  const days = Math.floor(hours / 24)
  if (days < 7) return { key: `${prefix}Days`, values: { count: days } }
  const date = new Date(timestamp)
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
  if (date.getFullYear() !== new Date(now).getFullYear()) options.year = 'numeric'
  return { key: `${prefix}At`, values: { time: date.toLocaleDateString([], options) } }
}
