import { z } from 'zod'

export const RepoInfoShape = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().nullable(),
  changed: z.number().int().min(0).nullable(),
  ahead: z.number().int().min(0).nullable().optional(),
  behind: z.number().int().min(0).nullable().optional(),
  worktreeOf: z.string().min(1).nullable().optional(),
})
export type RepoInfo = z.infer<typeof RepoInfoShape>

export const ReposStateShape = z.object({
  shape: z.enum(['single', 'multi']),
  reshaped: z.boolean(),
  repos: z.array(RepoInfoShape),
})
export type ReposState = z.infer<typeof ReposStateShape>

const ReposProject = z.object({ projectId: z.string().min(1) }).strict()

export const REPOS_CONTRACT = {
  'repos:state': {
    request: ReposProject.extend({ refresh: z.boolean().optional() }).strict(),
    response: ReposStateShape,
  },
} as const

export type ReposContract = typeof REPOS_CONTRACT
export type ReposChannel = keyof ReposContract
export type ReposRequest<C extends ReposChannel> = z.infer<ReposContract[C]['request']>
export type ReposResponse<C extends ReposChannel> = z.infer<ReposContract[C]['response']>

export const REPOS_CHANNELS = Object.keys(REPOS_CONTRACT) as ReposChannel[]

export const REPOS_PUSH_CHANNEL = 'repos:changed'

export const ReposPush = ReposStateShape.extend({ projectId: z.string().min(1) })
export type ReposPush = z.infer<typeof ReposPush>

export interface ReposApi {
  readonly readProjectRepos: (
    request: ReposRequest<'repos:state'>
  ) => Promise<ReposResponse<'repos:state'>>
  readonly onProjectRepos: (listener: (push: ReposPush) => void) => () => void
}
