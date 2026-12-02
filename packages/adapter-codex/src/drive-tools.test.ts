import {
  DRIVE_READ_ONLY,
  DRIVE_READ_TOOL_NAMES,
  DRIVE_TOOL_NAMES,
  DRIVE_READ_FILE_OUTPUT_BYTES,
  NO_DRIVE_ACCESS,
  readOnlyDrive,
  type DriveAccess,
  type DriveFileFull,
  type SessionOpts,
} from '@chorus/agent-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './codex-adapter.js'
import type { Transport } from './transport.js'

const BASE: SessionOpts = {
  cwd: process.cwd(),
  sandbox: { mode: 'workspaceWrite', writableRoots: [process.cwd()], networkAccess: false },
}
const ID = '0123456789abcdef01234567'
const FILE: DriveFileFull = {
  id: ID,
  folderId: null,
  name: 'Notes.md',
  surface: 'md',
  mimeType: 'text/markdown',
  sizeBytes: 3,
  contentRevision: 1,
  createdAt: '2026-12-01',
  updatedAt: '2026-12-01',
  inlineContent: 'old',
}
type Message = Record<string, unknown>
interface Connection {
  sent: Message[]
  push(message: Message): void
}
const adapters: CodexAdapter[] = []
afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

function fakeCodex() {
  const connections: Connection[] = []
  const createTransport = (): Transport => {
    let onLine: ((line: string) => void) | undefined
    const connection: Connection = {
      sent: [],
      push: (message) => onLine?.(JSON.stringify(message)),
    }
    connections.push(connection)
    return {
      send: (line) => {
        const message = JSON.parse(line) as Message
        connection.sent.push(message)
        if (typeof message['id'] !== 'number' || typeof message['method'] !== 'string') return
        const params = (message['params'] ?? {}) as Message
        const result =
          message['method'] === 'thread/start'
            ? { thread: { id: 'thr_new' } }
            : message['method'] === 'thread/resume'
              ? { thread: { id: params['threadId'] } }
              : message['method'] === 'thread/fork'
                ? { thread: { id: 'thr_fork' } }
                : message['method'] === 'config/read'
                  ? { config: {} }
                  : {}
        queueMicrotask(() => onLine?.(JSON.stringify({ id: message['id'], result })))
      },
      onLine: (handler) => {
        onLine = handler
      },
      onClose: () => undefined,
      onStderr: () => undefined,
      close: () => undefined,
    }
  }
  const adapter = new CodexAdapter({ createTransport })
  adapters.push(adapter)
  return { adapter, connections }
}

const requests = (connection: Connection | undefined, method: string): Message[] =>
  (connection?.sent ?? [])
    .filter((message) => message['method'] === method)
    .map((message) => (message['params'] ?? {}) as Message)

const catalog = (connection: Connection | undefined): unknown[] => {
  const namespaces = (requests(connection, 'thread/start')[0]?.['dynamicTools'] ?? []) as Message[]
  return (
    (namespaces.find((entry) => entry['name'] === 'chorus_drive')?.['tools'] ?? []) as Message[]
  ).map((tool) => tool['name'])
}

function binding(file = FILE) {
  const calls: { method: string; args: unknown }[] = []
  const access: DriveAccess = {
    read: (method, args) => {
      calls.push({ method, args })
      return { ok: true, value: file }
    },
    write: (method, args) => {
      calls.push({ method, args })
      return { ok: true, value: file }
    },
  }
  return { access, calls }
}

let requestId = 20_000
async function reply(
  connection: Connection | undefined,
  tool: string,
  args: unknown,
  threadId = 'thr_new',
  namespace = 'chorus_drive'
): Promise<Message> {
  if (connection === undefined) throw new Error('No connection')
  const id = ++requestId
  connection.push({
    id,
    method: 'item/tool/call',
    params: { threadId, turnId: 'turn', callId: 'call', namespace, tool, arguments: args },
  })
  return vi.waitFor(() => {
    const response = connection.sent.find(
      (message) => message['id'] === id && message['method'] === undefined
    )
    if (response === undefined) throw new Error('No response yet')
    return response['result'] as Message
  })
}
const text = (result: Message): string =>
  ((result['contentItems'] as Message[])[0]?.['text'] ?? '') as string

describe('the Codex Drive namespace', () => {
  it('registers exactly sixteen tools and opts in when Drive is the only capability', async () => {
    const target = fakeCodex()
    await target.adapter.start({ ...BASE, drive: binding().access })
    expect(catalog(target.connections[0])).toEqual(DRIVE_TOOL_NAMES)
    expect(requests(target.connections[0], 'initialize')[0]?.['capabilities']).toMatchObject({
      experimentalApi: true,
    })
  })

  it('advertises only seven reads for Discussion and a read-only binding', async () => {
    for (const opts of [
      {
        ...BASE,
        toolPolicy: 'readOnly' as const,
        sandbox: { mode: 'readOnly' as const, writableRoots: [], networkAccess: false },
        drive: binding().access,
      },
      { ...BASE, drive: readOnlyDrive(binding().access) },
    ]) {
      const target = fakeCodex()
      await target.adapter.start(opts)
      expect(catalog(target.connections[0])).toEqual(DRIVE_READ_TOOL_NAMES)
    }
  })

  it('dispatches reads and writes through the session binding', async () => {
    const target = fakeCodex()
    const { access, calls } = binding()
    await target.adapter.start({ ...BASE, drive: access })
    expect((await reply(target.connections[0], 'read_file', { id: ID }))['success']).toBe(true)
    expect(
      (
        await reply(target.connections[0], 'write_file', {
          id: ID,
          content: 'updated',
          ifMatchContentRevision: 1,
        })
      )['success']
    ).toBe(true)
    expect(calls).toEqual([
      { method: 'getFile', args: { id: ID } },
      { method: 'getFile', args: { id: ID } },
      {
        method: 'updateFile',
        args: { id: ID, patch: { inlineContent: 'updated' }, ifMatchContentRevision: 1 },
      },
    ])
  })

  it('keeps dispatch on resume without sending an unsupported new catalog', async () => {
    const target = fakeCodex()
    const { access, calls } = binding()
    await target.adapter.resume('thr_saved', { ...BASE, drive: access })
    expect(requests(target.connections[0], 'thread/resume')[0]).not.toHaveProperty('dynamicTools')
    expect(
      (await reply(target.connections[0], 'create_folder', { name: 'Saved' }, 'thr_saved'))[
        'success'
      ]
    ).toBe(true)
    expect(calls).toEqual([{ method: 'createFolder', args: { name: 'Saved', parentId: null } }])
  })

  it('refuses forged writes in Discussion on both start and resume', async () => {
    for (const how of ['start', 'resume'] as const) {
      const target = fakeCodex()
      const { access, calls } = binding()
      const opts: SessionOpts = {
        ...BASE,
        drive: access,
        toolPolicy: 'readOnly',
        sandbox: { mode: 'readOnly', writableRoots: [], networkAccess: false },
      }
      if (how === 'start') await target.adapter.start(opts)
      else await target.adapter.resume('thr_new', opts)
      const result = await reply(target.connections[0], 'create_folder', { name: 'Denied' })
      expect(result).toEqual({
        contentItems: [{ type: 'inputText', text: DRIVE_READ_ONLY }],
        success: false,
      })
      expect(calls).toEqual([])
    }
  })

  it('downgrades throwaway forks and preserves writes for kept forks', async () => {
    for (const persist of [false, true]) {
      const target = fakeCodex()
      const { access, calls } = binding()
      await target.adapter.fork('thr_parent', {
        ...BASE,
        drive: access,
        inherits: 'config',
        persist,
      })
      expect(requests(target.connections[0], 'thread/fork')[0]).not.toHaveProperty('dynamicTools')
      const result = await reply(
        target.connections[0],
        'create_folder',
        { name: 'Fork' },
        'thr_fork'
      )
      expect(result['success']).toBe(persist)
      expect(calls).toHaveLength(persist ? 1 : 0)
      if (!persist) expect(text(result)).toBe(DRIVE_READ_ONLY)
    }
  })

  it('refuses another thread, invalid arguments, wrong namespaces and forbidden tool names', async () => {
    const target = fakeCodex()
    const { access, calls } = binding()
    await target.adapter.start({ ...BASE, drive: access })
    for (const [tool, args, threadId, namespace] of [
      ['create_folder', { name: 'Other' }, 'thr_other', 'chorus_drive'],
      ['create_folder', { name: 'x', conversationId: 'forged' }, 'thr_new', 'chorus_drive'],
      ['purge_file', { id: ID }, 'thr_new', 'chorus_drive'],
      ['restore_file_version', { id: ID }, 'thr_new', 'chorus_drive'],
      ['create_folder', { name: 'Wrong' }, 'thr_new', 'other'],
    ] as const)
      expect((await reply(target.connections[0], tool, args, threadId, namespace))['success']).toBe(
        false
      )
    expect(calls).toEqual([])
  })

  it('answers missing access and store errors through the same response envelope', async () => {
    const absent = fakeCodex()
    await absent.adapter.start(BASE)
    expect(text(await reply(absent.connections[0], 'stats', {}))).toBe(NO_DRIVE_ACCESS)
    const failed = fakeCodex()
    await failed.adapter.start({
      ...BASE,
      drive: { read: () => ({ ok: false, code: 'internal', message: 'Failure '.repeat(100_000) }) },
    })
    const failure = await reply(failed.connections[0], 'stats', {})
    expect(failure['success']).toBe(false)
    expect(Buffer.byteLength(text(failure))).toBeLessThanOrEqual(1_024)
  })

  it('reads every lossless page through the strict dynamic-tool schema', async () => {
    const content = {
      image: `data:image/png;base64,${'A'.repeat(50_000)}`,
      text: 'مرحبا😀\\\n\u0000'.repeat(3_000),
    }
    const target = fakeCodex()
    await target.adapter.start({
      ...BASE,
      drive: binding({ ...FILE, inlineContent: content }).access,
    })
    const namespaces = (requests(target.connections[0], 'thread/start')[0]?.['dynamicTools'] ??
      []) as Message[]
    const tools = (namespaces.find((entry) => entry['name'] === 'chorus_drive')?.['tools'] ??
      []) as Message[]
    expect(tools.find((entry) => entry['name'] === 'read_file')?.['inputSchema']).toMatchObject({
      additionalProperties: false,
      properties: {
        offset: { type: 'integer', minimum: 0 },
        contentRevision: { type: 'integer', minimum: 1 },
      },
    })
    const exact = JSON.stringify(content)
    let joined = ''
    let offset = 0
    let pages = 0
    while (pages < 30) {
      const result = await reply(target.connections[0], 'read_file', {
        id: ID,
        offset,
        contentRevision: 1,
      })
      expect(result['success']).toBe(true)
      expect(Buffer.byteLength(text(result))).toBeLessThanOrEqual(DRIVE_READ_FILE_OUTPUT_BYTES)
      const page = JSON.parse(text(result)) as {
        content: string
        contentRevision: number
        totalChars: number
        offset: number
        nextOffset: number | null
      }
      expect(page).toMatchObject({ contentRevision: 1, offset, totalChars: exact.length })
      joined += page.content
      pages++
      if (page.nextOffset === null) break
      expect(page.nextOffset).toBeGreaterThan(offset)
      expect(pages).toBeLessThan(30)
      offset = page.nextOffset
    }
    expect(pages).toBeGreaterThan(1)
    expect(joined).toBe(exact)
    expect(JSON.parse(joined)).toEqual(content)
  })
})
