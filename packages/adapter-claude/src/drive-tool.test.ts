import type { Options, PermissionResult, Query } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import {
  DRIVE_READ_ONLY,
  DRIVE_READ_TOOL_NAMES,
  DRIVE_TOOL_NAMES,
  DRIVE_READ_FILE_OUTPUT_BYTES,
  PROJECT_FAILURE_BYTES,
  readOnlyDrive,
  runDriveTool,
  type DriveAccess,
  type DriveFileFull,
  type DriveResult,
  type SessionOpts,
} from '@chorus/agent-protocol'
import { AsyncQueue } from '@chorus/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeAdapter } from './claude-adapter.js'
import { DRIVE_READ_TOOL_IDS, DRIVE_TOOL_IDS, driveMcpServer, driveTools } from './drive-tool.js'

vi.mock(import('./drive-tool.js'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, driveMcpServer: vi.fn(actual.driveMcpServer) }
})

const BASE: SessionOpts = {
  cwd: process.cwd(),
  sandbox: { mode: 'workspaceWrite', writableRoots: [process.cwd()], networkAccess: false },
}
const ID = '0123456789abcdef01234567'
const adapters: ClaudeAdapter[] = []
const closeServers: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
  await Promise.all(closeServers.splice(0).map((close) => close()))
})

function binding() {
  const write = vi.fn(() => ({
    ok: false as const,
    code: 'name-taken' as const,
    message: 'Already exists',
  }))
  const access: DriveAccess = {
    read: () => ({ ok: false, code: 'not-found', message: 'Missing file' }),
    write,
  }
  return { access, write }
}

async function optionsFor(
  opts: SessionOpts,
  how: 'start' | 'resume' | 'fork' = 'start',
  id: 'claude' | 'deepseek' = 'claude'
) {
  let captured: Options | undefined
  const adapter = new ClaudeAdapter({
    id,
    createQuery: (options) => {
      captured = options
      const messages = new AsyncQueue<unknown>()
      return {
        [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
        interrupt: () => Promise.resolve(),
        setModel: () => Promise.resolve(),
        close: () => {
          messages.close()
        },
      } as unknown as Query
    },
  })
  adapters.push(adapter)
  if (how === 'start') await adapter.start(opts)
  else if (how === 'resume') await adapter.resume('saved', opts)
  else await adapter.fork('saved', { ...opts, inherits: 'config' })
  if (captured === undefined) throw new Error('No query was opened')
  return captured
}

const ask = (options: Options, name: string): Promise<PermissionResult | null> => {
  if (options.canUseTool === undefined) throw new Error('No permission callback')
  return options.canUseTool(
    name,
    {},
    { signal: new AbortController().signal, toolUseID: 'tool', requestId: 'request' }
  )
}

const handler = (access: DriveAccess, name: string) => {
  const found = driveTools(access).find((tool) => tool.name === name)
  if (found === undefined) throw new Error(`No ${name} tool`)
  return found.handler as (
    args: unknown,
    extra: unknown
  ) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>
}

const RPC_REPLY = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
})
const TOOL_REPLY = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  isError: z.boolean().optional(),
})
const TOOL_LIST = z.object({
  tools: z.array(z.object({ name: z.string(), inputSchema: z.record(z.string(), z.unknown()) })),
})

async function inProcessServer(access: DriveAccess) {
  const sdk = driveMcpServer(access)?.['chorus_drive']
  if (sdk === undefined) throw new Error('No Drive SDK server')
  const instance = sdk.instance
  type Transport = Parameters<typeof instance.connect>[0]
  type Message = Parameters<Transport['send']>[0]
  const sent: Message[] = []
  const transport: Transport = {
    start: () => Promise.resolve(),
    send: (message) => {
      sent.push(message)
      return Promise.resolve()
    },
    close: () => {
      transport.onclose?.()
      return Promise.resolve()
    },
  }
  closeServers.push(() => instance.close())
  await instance.connect(transport)
  let requestId = 0
  const request = async (method: string, params?: Record<string, unknown>) => {
    const id = ++requestId
    transport.onmessage?.({
      jsonrpc: '2.0',
      id,
      method,
      ...(params === undefined ? {} : { params }),
    })
    return vi.waitFor(() => {
      const reply = sent.find((message) => 'id' in message && message.id === id)
      if (reply === undefined) throw new Error('No SDK transport response yet')
      return RPC_REPLY.parse(reply)
    })
  }
  await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'chorus-drive-test', version: '1.0.0' },
  })
  transport.onmessage?.({ jsonrpc: '2.0', method: 'notifications/initialized' })
  return { request }
}

describe('the chorus_drive SDK server', () => {
  it('offers exactly sixteen tools or seven reads, with no unavailable server', () => {
    const { access } = binding()
    expect(driveTools(access).map((tool) => tool.name)).toEqual(DRIVE_TOOL_NAMES)
    expect(driveTools(readOnlyDrive(access)).map((tool) => tool.name)).toEqual(
      DRIVE_READ_TOOL_NAMES
    )
    expect(driveMcpServer(undefined)).toBeUndefined()
    expect([...DRIVE_READ_TOOL_IDS]).toEqual(
      DRIVE_READ_TOOL_NAMES.map((tool) => `mcp__chorus_drive__${tool}`)
    )
    expect([...DRIVE_TOOL_IDS]).toEqual(
      DRIVE_TOOL_NAMES.map((tool) => `mcp__chorus_drive__${tool}`)
    )
  })

  it('registers on start, resume and fork for both Claude and DeepSeek', async () => {
    for (const id of ['claude', 'deepseek'] as const) {
      for (const how of ['start', 'resume', 'fork'] as const) {
        const options = await optionsFor({ ...BASE, drive: binding().access }, how, id)
        expect(Object.keys(options.mcpServers ?? {})).toContain('chorus_drive')
      }
    }
    expect(Object.keys((await optionsFor(BASE)).mcpServers ?? {})).not.toContain('chorus_drive')
  })

  it('auto-allows the exact sixteen tool ids when registered', async () => {
    const options = await optionsFor({ ...BASE, drive: binding().access })
    for (const tool of DRIVE_TOOL_IDS)
      expect(await ask(options, tool)).toMatchObject({ behavior: 'allow' })
  })

  it('permits only the seven reads in Discussion, including the bypass-permissions hook', async () => {
    const options = await optionsFor({ ...BASE, drive: binding().access, toolPolicy: 'readOnly' })
    for (const name of DRIVE_TOOL_NAMES) {
      const tool = `mcp__chorus_drive__${name}`
      const read = (DRIVE_READ_TOOL_NAMES as readonly string[]).includes(name)
      expect(await ask(options, tool)).toMatchObject({ behavior: read ? 'allow' : 'deny' })
      const hook = options.hooks?.PreToolUse?.[0]?.hooks[0]
      if (hook === undefined) throw new Error('Missing read-only tool hook')
      const result = await hook(
        {
          hook_event_name: 'PreToolUse',
          session_id: 'discussion',
          transcript_path: '/tmp/discussion.jsonl',
          cwd: process.cwd(),
          permission_mode: 'bypassPermissions',
          tool_name: tool,
          tool_use_id: 'tool',
          tool_input: {},
        },
        'tool',
        { signal: new AbortController().signal }
      )
      if (read) expect(result).toEqual({})
      else expect(result).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
    }
    for (const name of ['purge_file', 'restore_file_version'])
      expect(await ask(options, `mcp__chorus_drive__${name}`)).toMatchObject({ behavior: 'deny' })
  })

  it('marks store failures and validation errors as SDK errors', async () => {
    const { access, write } = binding()
    expect(await handler(access, 'create_folder')({ name: 'Existing' }, {})).toEqual({
      content: [{ type: 'text', text: 'name-taken: Already exists' }],
      isError: true,
    })
    write.mockClear()
    expect((await handler(access, 'trash_file')({ id: 'invalid' }, {})).isError).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect((await handler(access, 'read_file')({ id: ID }, {})).isError).toBe(true)
  })

  it('downgrades Discussion and nonpersisted forks before constructing the SDK server', async () => {
    for (const [opts, how] of [
      [{ ...BASE, toolPolicy: 'readOnly' as const }, 'start'],
      [BASE, 'fork'],
    ] as const) {
      const { access, write } = binding()
      await optionsFor({ ...opts, drive: access }, how)
      const supplied = vi.mocked(driveMcpServer).mock.calls.at(-1)?.[0]
      if (supplied === undefined) throw new Error('No Drive access was registered')
      expect(driveTools(supplied).map((tool) => tool.name)).toEqual(DRIVE_READ_TOOL_NAMES)
      expect(runDriveTool(supplied, 'write_file', { id: ID, name: 'Changed' })).toEqual({
        ok: false,
        text: DRIVE_READ_ONLY,
      })
      expect(write).not.toHaveBeenCalled()
    }
  })
})

describe('Drive calls through the SDK transport boundary', () => {
  it('advertises exactly sixteen tools or seven reads with strict input schemas', async () => {
    const { access } = binding()
    for (const [capability, names] of [
      [access, DRIVE_TOOL_NAMES],
      [readOnlyDrive(access), DRIVE_READ_TOOL_NAMES],
    ] as const) {
      const route = await inProcessServer(capability)
      const reply = await route.request('tools/list', {})
      expect(reply.error).toBeUndefined()
      const listed = TOOL_LIST.parse(reply.result)
      expect(listed.tools.map((tool) => tool.name)).toEqual(names)
      for (const tool of listed.tools) expect(tool.inputSchema['additionalProperties']).toBe(false)
    }
  })

  it('rejects unknown argument keys before mutation and bounds invalid-schema errors', async () => {
    const { access, write } = binding()
    const route = await inProcessServer(access)
    const longKey = 'unknown😀'.repeat(20_000)
    for (const args of [
      { name: 'Folder', conversationId: 'forged' },
      { name: 'Folder', [longKey]: 'ignored by an SDK strip schema' },
      { name: 'Folder', parentId: 'invalid'.repeat(20_000) },
      { name: ['invalid'.repeat(20_000)] },
    ]) {
      const reply = await route.request('tools/call', { name: 'create_folder', arguments: args })
      expect(reply.error).toBeUndefined()
      const result = TOOL_REPLY.parse(reply.result)
      expect(result.isError).toBe(true)
      expect(result.content[0]?.text).toContain('Invalid arguments:')
      expect(Buffer.byteLength(result.content[0]?.text ?? '')).toBeLessThanOrEqual(
        PROJECT_FAILURE_BYTES
      )
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('bounds unknown tool names and extra call-envelope keys without dispatching', async () => {
    const { access, write } = binding()
    const route = await inProcessServer(access)
    const longKey = 'extra😀'.repeat(20_000)
    for (const params of [
      { name: 'unknown😀'.repeat(20_000), arguments: {} },
      { name: 'create_folder', arguments: { name: 'Folder' }, [longKey]: 'unexpected' },
      { name: '', arguments: {} },
    ]) {
      const reply = await route.request('tools/call', params)
      expect(reply.error).toBeUndefined()
      const result = TOOL_REPLY.parse(reply.result)
      expect(result.isError).toBe(true)
      expect(Buffer.byteLength(result.content[0]?.text ?? '')).toBeLessThanOrEqual(
        PROJECT_FAILURE_BYTES
      )
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('executes a valid write through the real SDK route', async () => {
    const folder = {
      id: ID,
      name: 'Folder',
      parentId: null,
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    }
    const write = vi.fn((_method: string, _args: unknown) => ({ ok: true, value: folder }))
    const access: DriveAccess = {
      read: () => ({ ok: false, code: 'not-found', message: 'Not found' }),
      write: (method, args) => write(method, args) as DriveResult<typeof method>,
    }
    const route = await inProcessServer(access)
    const reply = await route.request('tools/call', {
      name: 'create_folder',
      arguments: { name: 'Folder' },
    })
    expect(reply.error).toBeUndefined()
    const result = TOOL_REPLY.parse(reply.result)
    expect(result.isError).toBeUndefined()
    expect(result.content[0]?.text).toContain(ID)
    expect(write).toHaveBeenCalledExactlyOnceWith('createFolder', {
      name: 'Folder',
      parentId: null,
    })
  })

  it('refuses a forged write missing from the read-only advertised catalog', async () => {
    const { access, write } = binding()
    const route = await inProcessServer(readOnlyDrive(access))
    const reply = await route.request('tools/call', {
      name: 'create_folder',
      arguments: { name: 'Denied' },
    })
    expect(reply.error).toBeUndefined()
    expect(TOOL_REPLY.parse(reply.result)).toEqual({
      content: [{ type: 'text', text: DRIVE_READ_ONLY }],
      isError: true,
    })
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps malformed MCP names and arguments as bounded SDK protocol errors', async () => {
    const { access, write } = binding()
    const route = await inProcessServer(access)
    const large = 'large😀'.repeat(30_000)
    for (const params of [
      undefined,
      { name: { [large]: large }, arguments: {} },
      { name: 3, arguments: {} },
      { name: 'create_folder', arguments: large },
      { name: 'create_folder', arguments: [large] },
      { name: 'create_folder', arguments: null },
    ]) {
      const reply = await route.request('tools/call', params)
      expect(reply.result).toBeUndefined()
      expect(reply.error?.message).toContain('Invalid tools/call request:')
      expect(Buffer.byteLength(reply.error?.message ?? '')).toBeLessThanOrEqual(
        PROJECT_FAILURE_BYTES
      )
      expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(
        PROJECT_FAILURE_BYTES + 256
      )
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('reads every lossless page through the strict SDK schema', async () => {
    const content = {
      image: `data:image/png;base64,${'A'.repeat(50_000)}`,
      text: '😀\\\n\u0000'.repeat(5_000),
    }
    const file: DriveFileFull = {
      id: ID,
      folderId: null,
      name: 'File.json',
      mimeType: 'application/json',
      surface: 'json',
      sizeBytes: 1_000_000,
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
      contentRevision: 1,
      inlineContent: content,
    }
    const access: DriveAccess = { read: () => ({ ok: true, value: file }) }
    const route = await inProcessServer(access)
    const listed = TOOL_LIST.parse((await route.request('tools/list', {})).result)
    expect(listed.tools.find((entry) => entry.name === 'read_file')?.inputSchema).toMatchObject({
      additionalProperties: false,
      properties: {
        offset: { type: 'integer', minimum: 0 },
        contentRevision: { type: 'integer', minimum: 1 },
      },
    })
    const pageSchema = z.object({
      content: z.string(),
      contentRevision: z.number(),
      offset: z.number(),
      nextOffset: z.number().nullable(),
      totalChars: z.number(),
    })
    const exact = JSON.stringify(content)
    let joined = ''
    let offset = 0
    let pages = 0
    while (pages < 30) {
      const reply = await route.request('tools/call', {
        name: 'read_file',
        arguments: { id: ID, offset, contentRevision: 1 },
      })
      expect(reply.error).toBeUndefined()
      const result = TOOL_REPLY.parse(reply.result)
      expect(result.isError).toBeUndefined()
      const text = result.content[0]?.text ?? ''
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(DRIVE_READ_FILE_OUTPUT_BYTES)
      const page = pageSchema.parse(JSON.parse(text))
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
