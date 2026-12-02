import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { GitLabClient, GitLabDirectory, hunksOf, positionFor } from './gitlab-client.js'
import type { MrDiffItem } from './gitlab-client.js'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {
    throw new Error('Promise resolver is unavailable')
  }
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

const Value = z.object({ value: z.number() })
const location = { host: 'gitlab.com', path: 'group/project' }
const version = {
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

const mergedDisplay = {
  baseSha: 'd'.repeat(40),
  startSha: 'd'.repeat(40),
  headSha: 'e'.repeat(40),
}

function diffItem(overrides: Partial<MrDiffItem> = {}): MrDiffItem {
  return {
    old_path: 'src/file.ts',
    new_path: 'src/file.ts',
    a_mode: '100644',
    b_mode: '100644',
    diff: '@@ -1,2 +1,2 @@\n before\n-old\n+new\n',
    new_file: false,
    renamed_file: false,
    deleted_file: false,
    ...overrides,
  }
}

function discussionNote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    system: false,
    type: 'DiffNote',
    body: 'Initial comment',
    author: { name: 'Reviewer', username: 'reviewer' },
    created_at: '2026-11-09T10:24:00Z',
    resolved: false,
    position: {
      head_sha: version.headSha,
      base_sha: version.baseSha,
      start_sha: version.startSha,
      old_path: 'src/file.ts',
      new_path: 'src/file.ts',
      old_line: 2,
      new_line: 2,
    },
    ...overrides,
  }
}

function reviewRequest(
  overrides: {
    versions?: unknown
    document?: unknown
    discussions?: unknown
    approvals?: unknown
    state?: string
    hasConflicts?: boolean
    mergeRef?: unknown
    commit?: unknown
    comparison?: unknown
  } = {}
): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi.fn<typeof fetch>().mockImplementation((url) => {
    const address = urlOf(url)
    let value: unknown
    if (address.endsWith('/user')) {
      value = { username: 'me' }
    } else if (address.includes('/versions?')) {
      value = overrides.versions ?? [{ id: version.id }]
    } else if (address.endsWith(`/versions/${String(version.id)}`)) {
      value = overrides.document ?? {
        id: version.id,
        head_commit_sha: version.headSha,
        base_commit_sha: version.baseSha,
        start_commit_sha: version.startSha,
        state: 'collected',
        real_size: '1',
        diffs: [diffItem()],
      }
    } else if (address.includes('/discussions?')) {
      value = overrides.discussions ?? []
    } else if (address.endsWith('/approvals')) {
      value = overrides.approvals ?? {
        approved: true,
        approvals_required: 1,
        approvals_left: 0,
        approved_by: [{ user: { username: 'me', name: 'Reviewer Name' } }],
        user_can_approve: false,
      }
    } else if (address.endsWith('/merge_ref')) {
      if (overrides.mergeRef === undefined) {
        return Promise.resolve(new Response(null, { status: 400 }))
      }
      value = overrides.mergeRef
    } else if (address.includes('/repository/commits/')) {
      value = overrides.commit ?? {
        id: mergedDisplay.headSha,
        parent_ids: [mergedDisplay.baseSha, version.headSha],
      }
    } else if (address.includes('/repository/compare?')) {
      value = overrides.comparison ?? { compare_timeout: false, diffs: [diffItem()] }
    } else if (address.endsWith('/merge_requests/7')) {
      value = {
        iid: 7,
        state: overrides.state ?? 'opened',
        has_conflicts: overrides.hasConflicts ?? false,
        title: 'A recorded review',
        web_url: 'https://gitlab.com/group/project/-/merge_requests/7',
        draft: false,
        sha: 'd'.repeat(40),
        source_branch: 'feature/review',
        target_branch: 'main',
        source_project_id: 10,
        target_project_id: 10,
        created_at: '2026-11-07T10:00:00Z',
        updated_at: '2026-11-09T10:00:00Z',
        user_notes_count: 4,
        blocking_discussions_resolved: false,
        author: { username: 'teammate', name: 'Teammate' },
        reviewers: [{ username: 'me', name: 'Reviewer' }],
        labels: [{ name: 'In Review', color: '#123456', text_color: '#fff' }],
        description: null,
        diff_refs: null,
        head_pipeline: {
          id: 501,
          project_id: 99,
          sha: 'e'.repeat(40),
          status: 'success',
          web_url: 'https://gitlab.com/another/project/-/pipelines/501',
        },
      }
    } else {
      throw new Error(`Unexpected recorded request: ${address}`)
    }
    return Promise.resolve(new Response(JSON.stringify(value)))
  })
}

describe('GitLabClient cache boundaries', () => {
  it('coalesces concurrent reads and reuses a successful cached response', async () => {
    const response = deferred<Response>()
    const request = vi.fn<typeof fetch>().mockReturnValue(response.promise)
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => 1_000, request)
    const first = client.get('project', '/projects/project/merge_requests', Value, 60_000)
    const second = client.get('project', '/projects/project/merge_requests', Value, 60_000)
    expect(request).toHaveBeenCalledTimes(1)

    response.resolve(new Response(JSON.stringify({ value: 1 })))
    await expect(first).resolves.toMatchObject({ ok: true, value: { value: 1 } })
    await expect(second).resolves.toMatchObject({ ok: true, value: { value: 1 } })
    await expect(
      client.get('project', '/projects/project/merge_requests', Value, 60_000)
    ).resolves.toMatchObject({ ok: true, value: { value: 1 } })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[1]?.headers).toEqual({ 'PRIVATE-TOKEN': 'fictional-token' })
  })

  it('does not join or cache an older read after invalidation', async () => {
    const oldResponse = deferred<Response>()
    const newResponse = deferred<Response>()
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(oldResponse.promise)
      .mockReturnValueOnce(newResponse.promise)
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => 1_000, request)
    const path = '/projects/project/merge_requests'
    const oldRead = client.get('project', path, Value, 60_000)
    client.invalidate('project')
    const newRead = client.get('project', path, Value, 60_000)

    expect(request).toHaveBeenCalledTimes(2)
    oldResponse.resolve(new Response(JSON.stringify({ value: 1 })))
    await oldRead
    const joinedRead = client.get('project', path, Value, 60_000)
    expect(request).toHaveBeenCalledTimes(2)
    newResponse.resolve(new Response(JSON.stringify({ value: 2 })))
    await expect(newRead).resolves.toMatchObject({ ok: true, value: { value: 2 } })
    await expect(joinedRead).resolves.toMatchObject({ ok: true, value: { value: 2 } })
    await expect(client.get('project', path, Value, 60_000)).resolves.toMatchObject({
      ok: true,
      value: { value: 2 },
    })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('keeps uncached reads separate from cached and in-flight reads', async () => {
    const stale = deferred<Response>()
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(new Response(JSON.stringify({ value: 2 })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ value: 3 })))
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => 1_000, request)
    const path = '/projects/p/merge_requests/7/versions'
    const cached = client.get('p', path, Value, 60_000)
    await expect(client.getUncached(path, Value)).resolves.toMatchObject({
      ok: true,
      value: { value: 2 },
    })
    stale.resolve(new Response(JSON.stringify({ value: 1 })))
    await cached
    await expect(client.getUncached(path, Value)).resolves.toMatchObject({
      ok: true,
      value: { value: 3 },
    })
    await expect(client.get('p', path, Value, 60_000)).resolves.toMatchObject({
      ok: true,
      value: { value: 1 },
    })
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('keeps the longest cooldown shared across project requests', async () => {
    const longResponse = deferred<Response>()
    const shortResponse = deferred<Response>()
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(longResponse.promise)
      .mockReturnValueOnce(shortResponse.promise)
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => 1_000, request)
    const first = client.get('one', '/projects/one/merge_requests', Value, 0)
    const second = client.get('two', '/projects/two/merge_requests', Value, 0)
    longResponse.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
    await first
    shortResponse.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }))
    await second

    await expect(client.get('three', '/projects/three/merge_requests', Value, 0)).resolves.toEqual({
      ok: false,
      failure: 'rate-limited',
      retryAt: 121_000,
    })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('uses a minute for non-numeric Retry-After and handles invalid JSON', async () => {
    let now = 1_000
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'Retry-After': 'later' } })
      )
      .mockResolvedValueOnce(new Response('not-json'))
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => now, request)
    await expect(client.get('p', '/projects/p/merge_requests', Value, 0)).resolves.toEqual({
      ok: false,
      failure: 'rate-limited',
      retryAt: 61_000,
      status: 429,
    })
    now = 61_001
    await expect(client.get('p', '/projects/p/merge_requests', Value, 0)).resolves.toEqual({
      ok: false,
      failure: 'invalid-response',
      retryAt: null,
    })
  })

  it('reports an incomplete result when pagination reaches its bound', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(Array.from({ length: 100 }, (_, i) => i))))
    const client = new GitLabClient('gitlab.com', 'fictional-token', () => 1_000, request)
    const result = await client.getAll('p', '/projects/p/merge_requests', z.number(), 60_000, 1)
    expect(result).toMatchObject({ ok: true, value: { complete: false } })
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('GitLabDirectory credentials', () => {
  it('does not return an old account response after the token is cleared', async () => {
    const listed = deferred<Response>()
    const request = vi.fn<typeof fetch>().mockImplementation((url) => {
      if (urlOf(url).endsWith('/user')) {
        return Promise.resolve(new Response(JSON.stringify({ username: 'first' })))
      }
      if (urlOf(url).includes('/repository/branches')) {
        return Promise.resolve(new Response('[]'))
      }
      return listed.promise
    })
    let token: string | null = 'fictional-first-token'
    const directory = new GitLabDirectory({ token: () => token, now: () => 1_000, request })
    const reading = directory.requests(location)
    token = null
    listed.resolve(new Response('[]'))
    await expect(reading).resolves.toEqual({ ok: false, failure: 'no-token', retryAt: null })
    await expect(directory.requests(location)).resolves.toEqual({
      ok: false,
      failure: 'no-token',
      retryAt: null,
    })
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('uses a new account client after a token change', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      const headers = options?.headers as Record<string, string>
      const username = headers['PRIVATE-TOKEN'] === 'fictional-first-token' ? 'first' : 'second'
      const value = urlOf(url).endsWith('/user') ? { username } : []
      return Promise.resolve(new Response(JSON.stringify(value)))
    })
    let token = 'fictional-first-token'
    const directory = new GitLabDirectory({ token: () => token, now: () => 1_000, request })
    await expect(directory.requests(location)).resolves.toMatchObject({
      ok: true,
      value: { username: 'first' },
    })
    token = 'fictional-second-token'
    await expect(directory.requests(location)).resolves.toMatchObject({
      ok: true,
      value: { username: 'second' },
    })
    expect(request).toHaveBeenCalledTimes(6)
  })

  it.each(['ready', 'failed', 'partial', 'truncated', 'nullable', 'errors'] as const)(
    'keeps the list, pipelines and line counts when facts are %s',
    async (factsState) => {
      const items = Array.from({ length: 6 }, (_, index) => ({
        iid: index + 1,
        title: `Request ${String(index + 1)}`,
        web_url: `https://gitlab.com/group/project/-/merge_requests/${String(index + 1)}`,
        draft: false,
        state: 'opened',
        sha: 'a'.repeat(40),
        source_branch: `feature/${String(index + 1)}`,
        target_branch: 'main',
        source_project_id: 10,
        target_project_id: 10,
        created_at: '2026-11-06T10:00:00Z',
        updated_at: '2026-11-08T10:00:00Z',
        user_notes_count: 0,
        blocking_discussions_resolved: true,
        author: { username: 'me', name: 'Author' },
        reviewers: [],
        labels: [],
      }))
      const detailReads: number[] = []
      const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
        const address = urlOf(url)
        if (address.endsWith('/user')) {
          return Promise.resolve(new Response(JSON.stringify({ username: 'me' })))
        }
        if (address.includes('merge_requests?')) {
          return Promise.resolve(new Response(JSON.stringify(items)))
        }
        if (address.includes('/repository/branches')) {
          return Promise.resolve(
            new Response(
              JSON.stringify([
                { name: 'main', protected: true, default: true },
                { name: 'release/1.0', protected: true, default: false },
                { name: 'feature/1', protected: false, default: false },
              ])
            )
          )
        }
        if (address.endsWith('/api/graphql')) {
          const body = JSON.parse(typeof options?.body === 'string' ? options.body : '{}') as {
            query: string
            variables: { iids: string[] }
          }
          if (body.query.includes('approvedBy')) {
            if (factsState === 'failed') return Promise.resolve(new Response(null, { status: 503 }))
            const node = {
              iid: '1',
              approved: false,
              approvalsLeft: factsState === 'nullable' ? null : 1,
              approvedBy:
                factsState === 'nullable'
                  ? null
                  : {
                      nodes: [{ username: 'me', name: 'My Name' }],
                      pageInfo: { hasNextPage: factsState === 'truncated' },
                    },
              reviewers:
                factsState === 'nullable'
                  ? null
                  : {
                      nodes: [{ username: 'reviewer', name: 'Reviewer Name' }],
                      pageInfo: { hasNextPage: false },
                    },
              resolvableDiscussionsCount: factsState === 'nullable' ? null : 4,
              resolvedDiscussionsCount: factsState === 'nullable' ? null : 1,
              conflicts: true,
              shouldBeRebased: true,
              mergeableDiscussionsState: factsState === 'nullable' ? null : false,
            }
            const nodes: unknown[] = body.variables.iids.includes('1') ? [node] : []
            if (factsState === 'partial' && body.variables.iids.includes('3')) {
              nodes.push({ iid: '3', approved: true })
            }
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  data: { project: { mergeRequests: { nodes } } },
                  ...(factsState === 'errors'
                    ? { errors: [{ message: 'Partial facts failure' }] }
                    : {}),
                })
              )
            )
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: {
                  project: {
                    mergeRequests: {
                      nodes: [
                        {
                          iid: '1',
                          diffStatsSummary: { additions: 12, deletions: 3, fileCount: 2 },
                        },
                        { iid: '3', diffStatsSummary: null },
                      ],
                    },
                  },
                },
              })
            )
          )
        }
        const iid = Number(address.split('/').at(-1))
        detailReads.push(iid)
        if (iid === 2) return Promise.resolve(new Response(null, { status: 404 }))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...items.find((item) => item.iid === iid),
              labels: ['In Review'],
              description: null,
              diff_refs: null,
              head_pipeline: {
                id: 500 + iid,
                project_id: 10,
                sha: 'a'.repeat(40),
                status: 'success',
                web_url: `https://gitlab.com/group/project/-/pipelines/${String(500 + iid)}`,
              },
            })
          )
        )
      })
      const directory = new GitLabDirectory({
        token: () => 'fictional-token',
        now: () => 1_000,
        request,
      })
      const result = await directory.requests(location)
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('The MR list should remain available')
      expect(result.value.rows.map((row) => row.iid)).toEqual([1, 2, 3, 4, 5, 6])
      expect(result.value.protectedBranches).toEqual(['main', 'release/1.0'])
      expect(result.value.defaultBranch).toBe('main')
      expect(result.value.rows.find((row) => row.iid === 2)?.pipeline).toBeNull()
      expect(result.value.rows.find((row) => row.iid === 3)?.pipeline?.id).toBe(503)
      expect(result.value.rows.find((row) => row.iid === 5)?.pipeline).toBeNull()
      expect(result.value.rows.find((row) => row.iid === 1)?.diff).toEqual({
        added: 12,
        removed: 3,
        files: 2,
      })
      expect(result.value.rows.find((row) => row.iid === 3)?.diff).toBeNull()
      expect(detailReads).toEqual([1, 2, 3, 4])
      if (factsState === 'ready' || factsState === 'partial') {
        expect(result.value.rows.find((row) => row.iid === 1)?.facts).toEqual({
          approved: false,
          approvalsLeft: 1,
          approvedBy: [{ username: 'me', name: 'My Name' }],
          reviewers: [{ username: 'reviewer', name: 'Reviewer Name' }],
          resolvableDiscussionsCount: 4,
          resolvedDiscussionsCount: 1,
          conflicts: true,
          shouldBeRebased: true,
          mergeableDiscussionsState: false,
        })
      } else if (factsState === 'nullable') {
        expect(result.value.rows.find((row) => row.iid === 1)?.facts).toEqual({
          approved: false,
          approvalsLeft: null,
          approvedBy: null,
          reviewers: null,
          resolvableDiscussionsCount: null,
          resolvedDiscussionsCount: null,
          conflicts: true,
          shouldBeRebased: true,
          mergeableDiscussionsState: null,
        })
      } else {
        expect(result.value.rows.find((row) => row.iid === 1)?.facts).toBeNull()
      }
      expect(result.value.rows.find((row) => row.iid === 3)?.facts).toBeNull()
    }
  )

  it('shares list and detail reads between clones and keeps the MR pipeline project', async () => {
    const items = Array.from({ length: 45 }, (_, index) => ({
      iid: index + 1,
      title: `Request ${String(index + 1)}`,
      web_url: `https://gitlab.com/group/project/-/merge_requests/${String(index + 1)}`,
      draft: false,
      state: 'opened',
      sha: 'a'.repeat(40),
      source_branch: `feature/${String(index + 1)}`,
      target_branch: 'main',
      source_project_id: index === 1 ? 12 : 10,
      target_project_id: 10,
      created_at: '2026-11-06T10:00:00Z',
      updated_at: '2026-11-08T10:00:00Z',
      user_notes_count: 2,
      blocking_discussions_resolved: false,
      author: { username: index === 0 ? 'me' : 'teammate', name: 'Author' },
      reviewers: index === 1 ? [{ username: 'me', name: 'Reviewer' }] : [],
      labels: [
        { name: 'In Review', color: '#1F75Cb', text_color: '#fff' },
        { name: 'Uncoloured' },
        { name: 'Odd colours', color: 'orange', text_color: 'url(https://example.com)' },
      ],
    }))
    let active = 0
    let peak = 0
    let detailReads = 0
    let listReads = 0
    let userReads = 0
    const graphqlReads: { authorization: string | undefined; iids: string[] }[] = []
    const factsReads: { authorization: string | undefined; iids: string[] }[] = []
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
      const address = urlOf(url)
      if (address.endsWith('/user')) {
        userReads += 1
        return new Response(JSON.stringify({ username: 'me' }))
      }
      if (address.includes('merge_requests?')) {
        listReads += 1
        expect(address).toContain('with_labels_details=true')
        return new Response(JSON.stringify(items))
      }
      if (address.includes('/repository/branches')) {
        return new Response('[]')
      }
      if (address.endsWith('/api/graphql')) {
        const headers = options?.headers as Record<string, string>
        const body = JSON.parse(typeof options?.body === 'string' ? options.body : '{}') as {
          query: string
          variables: { iids: string[] }
        }
        if (body.query.includes('approvedBy')) {
          factsReads.push({ authorization: headers['Authorization'], iids: body.variables.iids })
          return new Response(
            JSON.stringify({ data: { project: { mergeRequests: { nodes: [] } } } })
          )
        }
        graphqlReads.push({ authorization: headers['Authorization'], iids: body.variables.iids })
        return new Response(
          JSON.stringify({
            data: {
              project: {
                mergeRequests: {
                  nodes: body.variables.iids.map((iid) => ({
                    iid,
                    diffStatsSummary: { additions: Number(iid), deletions: 1, fileCount: 1 },
                  })),
                },
              },
            },
          })
        )
      }
      const iid = Number(address.split('/').at(-1))
      const item = items.find((row) => row.iid === iid)
      active += 1
      peak = Math.max(peak, active)
      detailReads += 1
      await Promise.resolve()
      active -= 1
      return new Response(
        JSON.stringify({
          ...item,
          labels: ['In Review'],
          description: null,
          diff_refs: null,
          head_pipeline: {
            id: 500 + iid,
            project_id: 99,
            sha: 'b'.repeat(40),
            status: 'success',
            web_url: `https://gitlab.com/another/project/-/pipelines/${String(500 + iid)}`,
          },
        })
      )
    })
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      now: () => 1_000,
      request,
    })
    const [first, second] = await Promise.all([
      directory.requests(location),
      directory.requests({ ...location }),
    ])
    expect(first).toMatchObject({
      ok: true,
      value: {
        complete: true,
        username: 'me',
        rows: expect.arrayContaining([
          expect.objectContaining({
            iid: 1,
            labels: [
              { name: 'In Review', color: '#1F75Cb', textColor: '#fff' },
              { name: 'Uncoloured', color: null, textColor: null },
              { name: 'Odd colours', color: null, textColor: null },
            ],
          }),
          expect.objectContaining({
            iid: 2,
            fork: true,
            pipeline: expect.objectContaining({ projectId: 99 }),
          }),
          expect.objectContaining({ iid: 45, pipeline: null, diff: null }),
        ]),
      },
    })
    if (!first.ok) throw new Error('The MR list should be available')
    expect(first.value.rows.find((row) => row.iid === 7)?.diff).toEqual({
      added: 7,
      removed: 1,
      files: 1,
    })
    expect(second).toEqual(first)
    expect(userReads).toBe(1)
    expect(listReads).toBe(1)
    expect(graphqlReads).toHaveLength(1)
    expect(graphqlReads[0]?.authorization).toBe('Bearer fictional-token')
    expect(graphqlReads[0]?.iids).toHaveLength(40)
    expect(factsReads.flatMap((entry) => entry.iids)).toEqual(
      Array.from({ length: 40 }, (_, index) => String(index + 1))
    )
    for (const entry of factsReads) {
      expect(entry.authorization).toBe('Bearer fictional-token')
      expect(entry.iids.length).toBeLessThanOrEqual(3)
    }
    expect(detailReads).toBe(40)
    expect(peak).toBeLessThanOrEqual(4)
  })
})

describe('GitLab review files', () => {
  it('parses placeholder headers and keeps real paths containing a diff separator', () => {
    const file = diffItem({ old_path: 'old b/name.ts', new_path: 'new b/name.ts' })
    expect(hunksOf(file)).toMatchObject({
      path: 'new b/name.ts',
      oldPath: 'old b/name.ts',
      added: 1,
      removed: 1,
      hunks: [
        {
          lines: [
            { kind: 'context', before: 1, after: 1 },
            { kind: 'removed', before: 2 },
            { kind: 'added', after: 2 },
          ],
        },
      ],
    })
  })
})

describe('GitLab line positions', () => {
  it.each([
    ['modified', 2, { new_line: 2 }],
    ['original', 2, { old_line: 2 }],
    ['modified', 1, { old_line: 1, new_line: 1 }],
  ] as const)('maps %s line %i inside a hunk', (side, line, expected) => {
    const position = positionFor(version, diffItem(), side, line, true)
    expect(position).toEqual({
      position_type: 'text',
      base_sha: version.baseSha,
      start_sha: version.startSha,
      head_sha: version.headSha,
      old_path: 'src/file.ts',
      new_path: 'src/file.ts',
      ...expected,
    })
  })

  it.each([
    ['original', 2, 2, 2],
    ['original', 6, 6, 7],
    ['modified', 7, 6, 7],
  ] as const)('maps %s line %i outside a hunk', (side, line, oldLine, newLine) => {
    const file = diffItem({ diff: '@@ -4,2 +4,3 @@\n context\n-old\n+first\n+second\n' })
    expect(positionFor(version, file, side, line, true)).toMatchObject({
      old_line: oldLine,
      new_line: newLine,
    })
  })

  it('keeps the boundary of a zero-length insertion and maps the following unchanged line', () => {
    const file = diffItem({ diff: '@@ -3,0 +4,2 @@\n+first\n+second\n' })
    expect(positionFor(version, file, 'original', 3, true)).toMatchObject({
      old_line: 3,
      new_line: 3,
    })
    expect(positionFor(version, file, 'original', 4, true)).toMatchObject({
      old_line: 4,
      new_line: 6,
    })
  })

  it('uses both recorded paths for a renamed file', () => {
    const file = diffItem({ old_path: 'old.ts', new_path: 'new.ts', renamed_file: true })
    expect(positionFor(version, file, 'modified', 1, true)).toMatchObject({
      old_path: 'old.ts',
      new_path: 'new.ts',
      old_line: 1,
      new_line: 1,
    })
  })

  it('posts identical displayed hunks against the regular refs', () => {
    expect(
      positionFor({ ...version, display: mergedDisplay }, diffItem(), 'modified', 2, true)
    ).toMatchObject({
      base_sha: version.baseSha,
      start_sha: version.startSha,
      head_sha: version.headSha,
      new_line: 2,
    })
  })

  it('refuses a displayed file whose regular hunks do not match', () => {
    expect(
      positionFor({ ...version, display: mergedDisplay }, diffItem(), 'modified', 2, false)
    ).toBeNull()
  })
})

describe('GitLab review writes', () => {
  it.each([
    ['POST', '/discussions', { body: 'Comment', position: { new_line: 1 } }],
    ['POST', '/discussions/thread/notes', { body: 'Reply' }],
    ['PUT', '/discussions/thread', { resolved: true }],
    ['PUT', '/discussions/thread', { resolved: false }],
    ['POST', '/approve', { sha: version.headSha }],
    ['POST', '/unapprove', {}],
  ] as const)('sends %s %s with its JSON body', async (method, suffix, body) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.writeReview(location, 7, method, suffix, body)).resolves.toMatchObject({
      ok: true,
    })
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `https://gitlab.com/api/v4/projects/group%2Fproject/merge_requests/7${suffix}`,
      expect.objectContaining({ method, body: JSON.stringify(body) })
    )
  })

  it('retains GitLab position errors', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Position is invalid' }), { status: 400 })
      )
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.writeReview(location, 7, 'POST', '/discussions', {})).resolves.toEqual({
      ok: false,
      failure: 'invalid-response',
      retryAt: null,
      error: 'Position is invalid',
      status: 400,
    })
  })

  it('re-reads discussions and approvals uncached after a write', async () => {
    const fallback = reviewRequest()
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation((url, options) =>
        options?.method === 'POST' ? Promise.resolve(new Response('{}')) : fallback(url, options)
      )
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await directory.review(location, 7)
    await directory.writeReview(location, 7, 'POST', '/approve', { sha: version.headSha })
    await directory.review(location, 7, true)
    expect(request.mock.calls.filter(([url]) => urlOf(url).includes('/discussions?'))).toHaveLength(
      2
    )
    expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith('/approvals'))).toHaveLength(2)
  })
})

describe('GitLab merged-result reviews', () => {
  it('shows six comparison files instead of the regular version with 54 files', async () => {
    const regular = Array.from({ length: 54 }, (_, index) =>
      diffItem({ old_path: `regular/${String(index)}.ts`, new_path: `regular/${String(index)}.ts` })
    )
    const displayed = Array.from({ length: 6 }, (_, index) =>
      diffItem({ old_path: `merged/${String(index)}.ts`, new_path: `merged/${String(index)}.ts` })
    )
    const request = reviewRequest({
      mergeRef: { commit_id: mergedDisplay.headSha },
      document: {
        id: version.id,
        head_commit_sha: version.headSha,
        base_commit_sha: version.baseSha,
        start_commit_sha: version.startSha,
        state: 'overflow',
        real_size: '54',
        diffs: regular,
      },
      comparison: { compare_timeout: false, diffs: displayed },
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    const result = await directory.review(location, 7)
    if (!result.ok || result.value.kind !== 'ready') throw new Error('Review should be ready')
    const review = result.value.snapshot
    expect(review.version).toEqual({ ...version, display: mergedDisplay })
    expect(review.files.map((file) => file.summary.path)).toEqual([
      'merged/0.ts',
      'merged/1.ts',
      'merged/2.ts',
      'merged/3.ts',
      'merged/4.ts',
      'merged/5.ts',
    ])
    expect(review.files.map((file) => file.raw)).toEqual(displayed)
    expect(review.files.reduce((sum, file) => sum + file.summary.added, 0)).toBe(6)
    expect(review.files.reduce((sum, file) => sum + file.summary.removed, 0)).toBe(6)
    expect(review.complete).toBe(true)
    expect(request).toHaveBeenCalledWith(
      `https://gitlab.com/api/v4/projects/group%2Fproject/repository/compare?from=${mergedDisplay.baseSha}&to=${mergedDisplay.headSha}&straight=true`,
      expect.objectContaining({ method: 'GET' })
    )
  })

  it.each([
    ['merge_ref', 400],
    ['merge_ref', 403],
    ['merge_ref', 404],
    ['merge_ref', 409],
    ['commit', 404],
    ['compare', 400],
    ['compare', 403],
    ['compare', 404],
    ['compare', 409],
  ] as const)('uses the regular version when %s returns %i', async (stage, status) => {
    const fallback = reviewRequest({ mergeRef: { commit_id: mergedDisplay.headSha } })
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      const address = urlOf(url)
      if (
        (stage === 'merge_ref' && address.endsWith('/merge_ref')) ||
        (stage === 'commit' && address.includes('/repository/commits/')) ||
        (stage === 'compare' && address.includes('/repository/compare?'))
      ) {
        return Promise.resolve(new Response(null, { status }))
      }
      return fallback(url, options)
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          version,
          files: [{ raw: diffItem(), summary: { commentable: true } }],
          complete: true,
        },
      },
    })
  })

  it.each(['closed', 'merged'])('does not request a merged result for a %s MR', async (state) => {
    const request = reviewRequest({ state, mergeRef: { commit_id: mergedDisplay.headSha } })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { version, complete: true } },
    })
    expect(request.mock.calls.some(([url]) => urlOf(url).endsWith('/merge_ref'))).toBe(false)
  })

  it('uses the regular version without requesting a merge ref for a conflicted open MR', async () => {
    const request = reviewRequest({
      state: 'opened',
      hasConflicts: true,
      mergeRef: { commit_id: mergedDisplay.headSha },
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: { version, files: [{ raw: diffItem() }], complete: true },
      },
    })
    expect(request.mock.calls.some(([url]) => urlOf(url).endsWith('/merge_ref'))).toBe(false)
  })

  it.each([
    { parents: [] },
    { parents: [mergedDisplay.baseSha] },
    { parents: [mergedDisplay.baseSha, version.headSha, 'f'.repeat(40)] },
  ])('uses the regular version when merge parent count is unsupported: %o', async ({ parents }) => {
    const request = reviewRequest({
      mergeRef: { commit_id: mergedDisplay.headSha },
      commit: { parent_ids: parents },
    })
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      now: () => 1_000,
      request,
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: { version, files: [{ raw: diffItem() }], complete: true },
      },
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { version } },
    })
    expect(request.mock.calls.some(([url]) => urlOf(url).includes('/repository/compare?'))).toBe(
      false
    )
    expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith('/versions/9'))).toHaveLength(1)
  })

  it('prepares again and invalidates the version cache when the source parent moves', async () => {
    const request = reviewRequest({
      mergeRef: { commit_id: mergedDisplay.headSha },
      commit: { parent_ids: [mergedDisplay.baseSha, 'f'.repeat(40)] },
    })
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      now: () => 1_000,
      request,
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'preparing' },
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'preparing' },
    })
    expect(request.mock.calls.some(([url]) => urlOf(url).includes('/repository/compare?'))).toBe(
      false
    )
    expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith('/versions/9'))).toHaveLength(2)
  })

  it.each([
    ['merge_ref', 401, 'unauthorized'],
    ['merge_ref', 429, 'rate-limited'],
    ['compare', 401, 'unauthorized'],
    ['compare', 429, 'rate-limited'],
    ['merge_ref', 422, 'invalid-response'],
  ] as const)('retains a %s %i failure', async (stage, status, failure) => {
    const fallback = reviewRequest({ mergeRef: { commit_id: mergedDisplay.headSha } })
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      const address = urlOf(url)
      if (
        (stage === 'merge_ref' && address.endsWith('/merge_ref')) ||
        (stage === 'compare' && address.includes('/repository/compare?'))
      ) {
        return Promise.resolve(new Response(null, { status }))
      }
      return fallback(url, options)
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({ ok: false, failure })
  })

  it('retains a merge-ref network failure', async () => {
    const fallback = reviewRequest()
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation((url, options) =>
        urlOf(url).endsWith('/merge_ref')
          ? Promise.reject(new Error('Recorded network failure'))
          : fallback(url, options)
      )
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: false,
      failure: 'network',
    })
  })

  it('re-reads the merge ref when the target moves without a new regular version', async () => {
    const responses = {
      mergeRef: { commit_id: mergedDisplay.headSha },
      commit: { parent_ids: [mergedDisplay.baseSha, version.headSha] },
      comparison: { compare_timeout: false, diffs: [diffItem()] },
    }
    const request = reviewRequest(responses)
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      now: () => 1_000,
      request,
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { version: { id: 9, display: mergedDisplay } } },
    })
    const nextTarget = '0'.repeat(40)
    const nextHead = 'f'.repeat(40)
    responses.mergeRef.commit_id = nextHead
    responses.commit.parent_ids = [nextTarget, version.headSha]
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          version: {
            id: 9,
            headSha: version.headSha,
            display: { baseSha: nextTarget, startSha: nextTarget, headSha: nextHead },
          },
        },
      },
    })
    expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith('/merge_ref'))).toHaveLength(2)
  })

  it.each([
    { compare_timeout: true, diffs: [diffItem()] },
    { compare_timeout: false, diffs: [diffItem({ collapsed: true })] },
    { compare_timeout: false, diffs: [diffItem({ too_large: true })] },
  ])('keeps an incomplete displayed comparison incomplete: %o', async (comparison) => {
    const request = reviewRequest({ mergeRef: { commit_id: mergedDisplay.headSha }, comparison })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { complete: false } },
    })
  })

  it.each([
    [{}, true],
    [{ old_path: 'src/other.ts' }, false],
    [{ new_path: 'src/other.ts' }, false],
    [{ diff: '@@ -1 +1 @@\n-old\n+changed\n' }, false],
    [{ new_file: true }, false],
    [{ renamed_file: true }, false],
    [{ deleted_file: true }, false],
  ] satisfies [Partial<MrDiffItem>, boolean][])(
    'only enables comments for an identical regular entry: %o',
    async (changes, commentable) => {
      const request = reviewRequest({
        mergeRef: { commit_id: mergedDisplay.headSha },
        comparison: { compare_timeout: false, diffs: [diffItem(changes)] },
      })
      const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
      await expect(directory.review(location, 7)).resolves.toMatchObject({
        ok: true,
        value: { kind: 'ready', snapshot: { files: [{ summary: { commentable } }] } },
      })
    }
  )

  it('places regular and display threads only on identical displayed files', async () => {
    const other = diffItem({ old_path: 'other.ts', new_path: 'other.ts' })
    const regularPosition = {
      base_sha: version.baseSha,
      start_sha: version.startSha,
      head_sha: version.headSha,
      old_path: 'src/file.ts',
      new_path: 'src/file.ts',
      old_line: null,
      new_line: 2,
    }
    const displayPosition = {
      ...regularPosition,
      base_sha: mergedDisplay.baseSha,
      start_sha: mergedDisplay.startSha,
      head_sha: mergedDisplay.headSha,
    }
    const request = reviewRequest({
      mergeRef: { commit_id: mergedDisplay.headSha },
      document: {
        id: version.id,
        head_commit_sha: version.headSha,
        base_commit_sha: version.baseSha,
        start_commit_sha: version.startSha,
        state: 'collected',
        real_size: '2',
        diffs: [diffItem(), other],
      },
      comparison: {
        compare_timeout: false,
        diffs: [diffItem(), { ...other, diff: '@@ -1 +1 @@\n-old\n+different\n' }],
      },
      discussions: [
        { id: 'regular', notes: [discussionNote({ position: regularPosition })] },
        { id: 'display', notes: [discussionNote({ position: displayPosition })] },
        {
          id: 'changed-file',
          notes: [
            discussionNote({
              position: { ...displayPosition, old_path: 'other.ts', new_path: 'other.ts' },
            }),
          ],
        },
      ],
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    const result = await directory.review(location, 7)
    if (!result.ok || result.value.kind !== 'ready') throw new Error('Review should be ready')
    expect(result.value.snapshot.threads.map((thread) => thread.id)).toEqual(['regular', 'display'])
    expect(result.value.snapshot.files.map((file) => file.summary.threads)).toEqual([2, 0])
  })
})

describe('GitLabDirectory review snapshots', () => {
  it('finds the highest version across every page and never caches the newest-version read', async () => {
    let newest = 900
    const request = vi.fn<typeof fetch>().mockImplementation((url) => {
      const address = urlOf(url)
      const items = address.endsWith('page=1')
        ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }))
        : [{ id: newest }]
      return Promise.resolve(new Response(JSON.stringify(items)))
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.latestVersion(location, 7)).resolves.toMatchObject({
      ok: true,
      value: 900,
    })
    newest = 950
    await expect(directory.latestVersion(location, 7)).resolves.toMatchObject({
      ok: true,
      value: 950,
    })
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('refuses to claim the newest version when the page bound is reached', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify(Array.from({ length: 100 }, (_, index) => ({ id: index + 1 })))
          )
        )
      )
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.latestVersion(location, 7)).resolves.toEqual({
      ok: false,
      failure: 'invalid-response',
      retryAt: null,
    })
    expect(request).toHaveBeenCalledTimes(20)
  })

  it('holds the version document and counts each matching non-system diff discussion once', async () => {
    const position = {
      head_sha: version.headSha,
      base_sha: version.baseSha,
      start_sha: version.startSha,
      old_path: 'src/file.ts',
      new_path: 'src/file.ts',
      old_line: 2,
      new_line: 2,
    }
    const note = discussionNote({ position, resolved: true })
    const reply = {
      id: 2,
      system: false,
      body: 'A reply without a position',
      author: { name: 'Author', username: 'author' },
      created_at: '2026-11-09T11:25:00Z',
    }
    const request = reviewRequest({
      versions: [{ id: 3 }, { id: 9 }, { id: 5 }],
      discussions: [
        { id: 'current', notes: [note, reply, { system: true }] },
        {
          id: 'old-head',
          notes: [{ ...note, position: { ...position, head_sha: 'd'.repeat(40) } }],
        },
        {
          id: 'old-base',
          notes: [{ ...note, position: { ...position, base_sha: 'd'.repeat(40) } }],
        },
        {
          id: 'old-start',
          notes: [{ ...note, position: { ...position, start_sha: 'd'.repeat(40) } }],
        },
        { id: 'system', notes: [{ ...note, system: true }] },
        { id: 'ordinary', notes: [{ ...note, type: 'DiscussionNote' }] },
        {
          id: 'other-path',
          notes: [{ ...note, position: { ...position, new_path: 'other.ts' } }],
        },
        {
          id: 'other-old-path',
          notes: [{ ...note, position: { ...position, old_path: 'other.ts' } }],
        },
        {
          id: 'a-reply-cannot-reanchor-the-thread',
          notes: [
            { ...note, position: { ...position, head_sha: 'd'.repeat(40) } },
            { ...note, id: 3 },
          ],
        },
      ],
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          mr: {
            iid: 7,
            description: '',
            labels: [{ name: 'In Review', color: '#123456', textColor: '#fff' }],
            fork: false,
          },
          version,
          notes: 4,
          pipeline: { id: 501, projectId: 99, status: 'success' },
          approvals: {
            approved: true,
            approvalsRequired: 1,
            approvalsLeft: 0,
            approvers: ['Reviewer Name'],
            userHasApproved: true,
            userCanApprove: false,
          },
          files: [
            {
              raw: diffItem(),
              summary: {
                path: 'src/file.ts',
                status: 'modified',
                added: 1,
                removed: 1,
                threads: 1,
              },
            },
          ],
          threads: [
            {
              id: 'current',
              path: 'src/file.ts',
              oldPath: 'src/file.ts',
              oldLine: 2,
              newLine: 2,
              resolved: true,
              notes: [
                {
                  id: 1,
                  body: 'Initial comment',
                  author: { name: 'Reviewer', username: 'reviewer' },
                  createdAt: Date.parse('2026-11-09T10:24:00Z'),
                },
                {
                  id: 2,
                  body: 'A reply without a position',
                  author: { name: 'Author', username: 'author' },
                  createdAt: Date.parse('2026-11-09T11:25:00Z'),
                },
              ],
            },
          ],
          complete: true,
        },
      },
    })
    expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith('/versions/9'))).toHaveLength(1)
    expect(request.mock.calls.filter(([url]) => urlOf(url).includes('/discussions?'))).toHaveLength(
      1
    )
    expect(request.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  })

  it.each([
    { old_line: 3, new_line: null, oldLine: 3, newLine: null },
    { old_line: null, new_line: null, oldLine: null, newLine: null },
  ])('preserves original-side and absent line anchors: %o', async (lines) => {
    const request = reviewRequest({
      discussions: [
        {
          id: 'positioned',
          notes: [
            discussionNote({
              position: {
                head_sha: version.headSha,
                base_sha: version.baseSha,
                start_sha: version.startSha,
                old_path: 'src/file.ts',
                new_path: 'src/file.ts',
                old_line: lines.old_line,
                new_line: lines.new_line,
              },
            }),
          ],
        },
      ],
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          threads: [{ id: 'positioned', oldLine: lines.oldLine, newLine: lines.newLine }],
          files: [{ summary: { threads: 1 } }],
        },
      },
    })
  })

  it.each([
    { resolved: 'invalid' },
    { position: { new_line: 'invalid' } },
    { created_at: 'invalid' },
    { author: { name: null, username: 'reviewer' } },
    { body: null },
  ])('drops a malformed thread without hiding the review: %o', async (invalid) => {
    const request = reviewRequest({
      discussions: [
        { id: 'valid', notes: [discussionNote()] },
        { id: 'malformed', notes: [discussionNote(invalid)] },
      ],
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          threads: [{ id: 'valid', resolved: false }],
          files: [{ summary: { path: 'src/file.ts', threads: 1 } }],
          complete: true,
        },
      },
    })
  })

  it.each([401, 403, 404])('retains review files when approvals return %i', async (status) => {
    const fallback = reviewRequest()
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      if (urlOf(url).endsWith('/approvals')) {
        return Promise.resolve(new Response(null, { status }))
      }
      return fallback(url, options)
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: {
          approvals: null,
          files: [{ summary: { path: 'src/file.ts', added: 1, removed: 1 } }],
        },
      },
    })
  })

  it('retains review files when the approvals response is invalid', async () => {
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      request: reviewRequest({ approvals: {} }),
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: {
        kind: 'ready',
        snapshot: { approvals: null, files: [{ summary: { path: 'src/file.ts' } }] },
      },
    })
  })

  it.each(['network', 'rate-limited'] as const)(
    'keeps an approvals %s failure as a review failure',
    async (failure) => {
      const fallback = reviewRequest()
      const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
        if (urlOf(url).endsWith('/approvals')) {
          return failure === 'network'
            ? Promise.reject(new Error('Recorded network failure'))
            : Promise.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
        }
        return fallback(url, options)
      })
      const directory = new GitLabDirectory({
        token: () => 'fictional-token',
        now: () => 1_000,
        request,
      })
      await expect(directory.review(location, 7)).resolves.toMatchObject({
        ok: false,
        failure,
        retryAt: failure === 'rate-limited' ? 61_000 : null,
      })
    }
  )

  it('discards a review when the token changes during an unavailable approvals read', async () => {
    const fallback = reviewRequest()
    const pending = deferred<Response>()
    const started = deferred<undefined>()
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      if (urlOf(url).endsWith('/approvals')) {
        started.resolve(undefined)
        return pending.promise
      }
      return fallback(url, options)
    })
    let token = 'fictional-first-token'
    const directory = new GitLabDirectory({ token: () => token, request })
    const reading = directory.review(location, 7)
    await started.promise
    token = 'fictional-second-token'
    pending.resolve(new Response(null, { status: 404 }))
    await expect(reading).resolves.toEqual({
      ok: false,
      failure: 'unauthorized',
      retryAt: null,
    })
  })

  it('shares snapshot and annotation reads between clones and repeated reviews', async () => {
    const request = reviewRequest()
    const directory = new GitLabDirectory({
      token: () => 'fictional-token',
      now: () => 1_000,
      request,
    })
    const [first, second] = await Promise.all([
      directory.review(location, 7),
      directory.review({ ...location }, 7),
    ])
    expect(first).toMatchObject({ ok: true, value: { kind: 'ready' } })
    expect(second).toEqual(first)
    await expect(directory.review(location, 7)).resolves.toEqual(first)
    expect(request.mock.calls.filter(([url]) => urlOf(url).includes('/versions?'))).toHaveLength(3)
    for (const suffix of [
      '/versions/9',
      '/merge_requests/7',
      '/discussions?per_page=100&page=1',
      '/approvals',
      '/user',
    ]) {
      expect(request.mock.calls.filter(([url]) => urlOf(url).endsWith(suffix))).toHaveLength(1)
    }
  })

  it('refreshes a collecting version without waiting for the cache TTL', async () => {
    const fallback = reviewRequest()
    let versionReads = 0
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      if (urlOf(url).endsWith('/versions/9')) {
        versionReads += 1
        if (versionReads === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: version.id,
                head_commit_sha: version.headSha,
                base_commit_sha: version.baseSha,
                start_commit_sha: version.startSha,
                state: 'collecting',
                real_size: '0',
                diffs: [],
              })
            )
          )
        }
      }
      return fallback(url, options)
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'preparing' },
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { complete: true } },
    })
    expect(versionReads).toBe(2)
  })

  it('retries a failed user read on review refresh and retains the successful user', async () => {
    const fallback = reviewRequest()
    let userReads = 0
    const request = vi.fn<typeof fetch>().mockImplementation((url, options) => {
      if (urlOf(url).endsWith('/user')) {
        userReads += 1
        if (userReads === 1) return Promise.reject(new Error('Recorded transient failure'))
      }
      return fallback(url, options)
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toEqual({
      ok: false,
      failure: 'network',
      retryAt: null,
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready' },
    })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready' },
    })
    expect(userReads).toBe(2)
  })

  it('answers preparing before requesting annotations when there is no version', async () => {
    const request = reviewRequest({ versions: [] })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'preparing' },
    })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    { state: 'overflow' },
    { overflow: true },
    { real_size: '2' },
    { diffs: [diffItem({ collapsed: true })] },
    { diffs: [diffItem({ too_large: true })] },
  ])('keeps an incomplete diff from claiming a complete snapshot: %o', async (overrides) => {
    const request = reviewRequest({
      document: {
        id: version.id,
        head_commit_sha: version.headSha,
        base_commit_sha: version.baseSha,
        start_commit_sha: version.startSha,
        state: 'collected',
        real_size: '1',
        diffs: [diffItem()],
        ...overrides,
      },
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { complete: false } },
    })
  })

  it('keeps a bounded discussion list from claiming a complete snapshot', async () => {
    const request = reviewRequest({
      discussions: Array.from({ length: 100 }, (_, index) => ({
        id: String(index),
        notes: [],
      })),
    })
    const directory = new GitLabDirectory({ token: () => 'fictional-token', request })
    await expect(directory.review(location, 7)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'ready', snapshot: { complete: false } },
    })
    expect(request.mock.calls.filter(([url]) => urlOf(url).includes('/discussions?'))).toHaveLength(
      20
    )
  })

  it('discards a version read after an account switch and exposes the current identity', async () => {
    const pending = deferred<Response>()
    const request = vi.fn<typeof fetch>().mockReturnValue(pending.promise)
    let token: string | null = 'fictional-first-token'
    const directory = new GitLabDirectory({ token: () => token, request })
    const first = directory.identity('gitlab.com')
    const reading = directory.latestVersion(location, 7)
    token = 'fictional-second-token'
    expect(directory.identity('gitlab.com')).not.toBe(first)
    pending.resolve(new Response(JSON.stringify([{ id: 9 }])))
    await expect(reading).resolves.toEqual({
      ok: false,
      failure: 'unauthorized',
      retryAt: null,
    })
    token = null
    expect(directory.identity('gitlab.com')).toBeNull()
  })
})
