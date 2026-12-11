import { describe, expect, it } from 'vitest'
import { GIT_CONTRACT, type GitChannel } from './git-ipc.js'

const project = { projectId: 'tpa' }

const unplaced: readonly (readonly [GitChannel, Record<string, unknown>])[] = [
  ['git:state', project],
  ['git:requests', project],
  ['git:review', { ...project, iid: 12 }],
  ['git:closeReview', project],
  ['git:fetch', project],
  ['git:sync', project],
  ['git:checkout', { ...project, target: { kind: 'local', name: 'main' } }],
]

describe('the place of a repository in a Git request', () => {
  it.each(unplaced)(
    'is refused by %s, which acts on the project or a named repo only',
    (channel, request) => {
      expect(GIT_CONTRACT[channel].request.safeParse(request).success).toBe(true)
      expect(
        GIT_CONTRACT[channel].request.safeParse({ ...request, repoPath: 'mobile' }).success
      ).toBe(false)
    }
  )

  it('is accepted by the channels the editor sends from a review', () => {
    const version = { ...project, iid: 12, versionId: 3, repoPath: 'mobile' }
    const placed: readonly (readonly [GitChannel, Record<string, unknown>])[] = [
      ['git:activeReview', { ...project, repoPath: 'mobile' }],
      ['git:reviewFile', { ...version, path: 'src/a.ts', side: 'modified' }],
      ['git:openDiff', { ...version, path: 'src/a.ts' }],
      ['git:openAllDiffs', version],
      ['git:comment', { ...version, path: 'src/a.ts', side: 'modified', line: 1, body: 'x' }],
      ['git:reply', { ...project, iid: 12, discussionId: 'd', body: 'x', repoPath: 'mobile' }],
      [
        'git:resolve',
        { ...project, iid: 12, discussionId: 'd', resolved: true, repoPath: 'mobile' },
      ],
      ['git:approve', { ...version, approve: true }],
    ]
    for (const [channel, request] of placed) {
      expect(GIT_CONTRACT[channel].request.safeParse(request).success).toBe(true)
    }
    expect(
      GIT_CONTRACT['git:activeReview'].request.safeParse({ ...project, repoPath: 'a:tools' })
        .success
    ).toBe(true)
  })

  it.each([
    '/tpa/mobile',
    '../web',
    'mobile/',
    'mobile//src',
    './mobile',
    'mobile\\src',
    'D:/repos/mobile',
  ])('refuses the malformed place %s', (repoPath) => {
    expect(
      GIT_CONTRACT['git:activeReview'].request.safeParse({ ...project, repoPath }).success
    ).toBe(false)
  })
})
