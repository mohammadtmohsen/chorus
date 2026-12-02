import { CodexAdapter, type Transport } from '@chorus/adapter-codex'
import {
  DRIVE_READ_ONLY,
  DRIVE_READ_TOOL_NAMES,
  DRIVE_TOOL_NAMES,
  type AgentAdapter,
  type AgentSession,
  type ForkOpts,
  type SessionOpts,
  runDriveTool,
} from '@chorus/agent-protocol'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { FakeAdapter } from '@chorus/orchestrator'
import { Logger, type AgentId } from '@chorus/shared'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChorusRuntime } from './runtime.js'
import { testHostPorts } from './test-host-ports.js'

type Message = Record<string, unknown>
interface Connection {
  sent: Message[]
  push(message: Message): void
}

class RuntimeCodex extends FakeAdapter {
  readonly connections: Connection[] = []
  private readonly provider: CodexAdapter

  constructor() {
    super({ id: 'codex' })
    this.provider = new CodexAdapter({ createTransport: () => this.transport() })
  }

  override start(opts: SessionOpts): Promise<AgentSession> {
    if (opts.toolPolicy === 'none') return super.start(opts)
    this.startedOpts.push(opts)
    return this.provider.start(opts)
  }

  override async dispose(): Promise<void> {
    await this.provider.dispose()
    await super.dispose()
  }

  private transport(): Transport {
    let onLine: ((line: string) => void) | undefined
    const connection: Connection = {
      sent: [],
      push: (message) => onLine?.(JSON.stringify(message)),
    }
    this.connections.push(connection)
    const threadId = `drive-thread-${String(this.connections.length)}`
    return {
      send: (line) => {
        const message = JSON.parse(line) as Message
        connection.sent.push(message)
        if (typeof message['id'] !== 'number' || typeof message['method'] !== 'string') return
        const result =
          message['method'] === 'thread/start'
            ? { thread: { id: threadId } }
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
}

class CapturingForkAdapter extends FakeAdapter {
  readonly forkOpts: ForkOpts[] = []

  override fork(sessionRef: string, opts: ForkOpts): Promise<AgentSession> {
    this.forkOpts.push(opts)
    return super.fork(sessionRef, opts)
  }
}

const runtimes: ChorusRuntime[] = []
const directories: string[] = []
const temporary = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'chorus-drive-runtime-'))
  directories.push(directory)
  return directory
}
const open = (directory: string, adapter: AgentAdapter, log = new Logger()): ChorusRuntime => {
  const runtime = ChorusRuntime.open(
    testHostPorts(directory),
    log,
    new Map<AgentId, AgentAdapter>([['codex', adapter]])
  )
  runtimes.push(runtime)
  return runtime
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const startRequest = (connection: Connection | undefined): Message =>
  (connection?.sent.find((message) => message['method'] === 'thread/start')?.['params'] ??
    {}) as Message

const tools = (connection: Connection | undefined): unknown[] => {
  const namespaces = (startRequest(connection)['dynamicTools'] ?? []) as Message[]
  const drive = namespaces.find((entry) => entry['name'] === 'chorus_drive')
  return ((drive?.['tools'] ?? []) as Message[]).map((entry) => entry['name'])
}

let toolCallId = 30_000
async function call(
  connection: Connection | undefined,
  tool: string,
  args: unknown,
  threadId: string
): Promise<Message> {
  if (connection === undefined) throw new Error('Missing provider connection')
  const id = ++toolCallId
  connection.push({
    id,
    method: 'item/tool/call',
    params: {
      threadId,
      turnId: 'turn',
      callId: 'call',
      namespace: 'chorus_drive',
      tool,
      arguments: args,
    },
  })
  return vi.waitFor(() => {
    const reply = connection.sent.find(
      (message) => message['id'] === id && message['method'] === undefined
    )
    if (reply === undefined) throw new Error('No tool reply yet')
    return reply['result'] as Message
  })
}

function personFile(runtime: ChorusRuntime): DriveFileFull {
  const created = runtime.drive.call(
    'createEditableFile',
    { folderId: null, name: 'Plan', kind: 'md' },
    { kind: 'person' }
  )
  if (!created.ok) throw new Error(created.message)
  const written = runtime.drive.call(
    'updateFile',
    {
      id: created.value.id,
      patch: { inlineContent: 'Before the agent' },
      ifMatchContentRevision: created.value.contentRevision,
    },
    { kind: 'person' }
  )
  if (!written.ok || written.value === null) throw new Error('Could not prepare the original file')
  return written.value
}

describe('Drive failure isolation', () => {
  it.each(['corrupt', 'symlink'] as const)(
    'keeps conversations usable with a real %s drive.db and preserves the rejected data',
    async (kind) => {
      const directory = temporary()
      const driveDirectory = join(directory, 'drive')
      mkdirSync(driveDirectory)
      const rejected = join(driveDirectory, 'drive.db')
      const target = kind === 'corrupt' ? rejected : join(directory, 'untrusted.db')
      const original = Buffer.from('This is rejected Drive data. Leave it intact.\0\xff', 'utf8')
      writeFileSync(target, original)
      if (kind === 'symlink') symlinkSync(target, rejected)
      const log = new Logger()
      const warn = vi.spyOn(log, 'warn')
      const adapter = new FakeAdapter({ id: 'codex' })
      const runtime = open(directory, adapter, log)
      expect(warn).toHaveBeenCalledWith('drive unavailable', { error: expect.any(String) })
      expect(runtime.drive.call('listAllFolders', {}, { kind: 'person' })).toEqual({
        ok: false,
        code: 'internal',
        message: 'drive unavailable',
      })
      expect(runtime.drive.resolve({ kind: 'file', id: '0123456789abcdef01234567' })).toBeNull()
      expect(runtime.drive.stagingDirectory()).toBe(join(driveDirectory, 'staging'))
      const started = await runtime.startConversationIn({
        cwd: process.cwd(),
        agents: ['codex'],
        title: 'Conversation survives unavailable Drive',
      })
      await runtime.send(started.conversationId, '@codex Explain the code.')
      expect(
        runtime.store
          .read(started.conversationId)
          .some((event) => event.payload.type === 'user.message')
      ).toBe(true)
      expect(
        adapter.sessions.some((session) =>
          session.sent.some((input) => input.text.includes('Explain the code.'))
        )
      ).toBe(true)
      expect(readFileSync(target)).toEqual(original)
      expect(
        readdirSync(driveDirectory).some(
          (name) => name.includes('recovered') || name.includes('corrupt')
        )
      ).toBe(false)
      await runtime.close()
      runtimes.splice(runtimes.indexOf(runtime), 1)
      const reopened = open(directory, new FakeAdapter({ id: 'codex' }))
      expect(
        reopened.store
          .read(started.conversationId)
          .some((event) => event.payload.type === 'user.message')
      ).toBe(true)
      expect(readFileSync(target)).toEqual(original)
    }
  )
})

describe('runtime Drive bindings through the Codex adapter', () => {
  it('writes through the real store and keeps a restorable version with agent and conversation provenance', async () => {
    const adapter = new RuntimeCodex()
    const runtime = open(temporary(), adapter)
    const file = personFile(runtime)
    const started = await runtime.startConversationIn({
      cwd: process.cwd(),
      agents: ['codex'],
      title: 'Drive agent write',
    })
    await runtime.send(started.conversationId, '@codex Update the saved plan.')
    await vi.waitFor(() => {
      expect(tools(adapter.connections[0])).toEqual(DRIVE_TOOL_NAMES)
    })
    const result = await call(
      adapter.connections[0],
      'write_file',
      { id: file.id, content: 'After the agent', ifMatchContentRevision: file.contentRevision },
      'drive-thread-1'
    )
    expect(result['success']).toBe(true)
    const changed = runtime.drive.call('getFile', { id: file.id }, { kind: 'person' })
    expect(changed).toMatchObject({
      ok: true,
      value: { inlineContent: 'After the agent', contentRevision: 3 },
    })
    const versions = runtime.drive.call('listFileVersions', { id: file.id }, { kind: 'person' })
    expect(versions).toMatchObject({
      ok: true,
      value: [
        {
          contentRevision: 2,
          writtenBy: 'agent',
          agentId: 'codex',
          conversationId: started.conversationId,
        },
      ],
    })
    expect(
      runtime.drive.call(
        'restoreFileVersion',
        { id: file.id, contentRevision: 2, ifMatchContentRevision: 3 },
        { kind: 'person' }
      )
    ).toMatchObject({ ok: true, value: { inlineContent: 'Before the agent', contentRevision: 4 } })
  })

  it('gives an actual runtime Discussion session exactly seven reads and refuses forged writes', async () => {
    const adapter = new RuntimeCodex()
    const runtime = open(temporary(), adapter)
    const file = personFile(runtime)
    const started = await runtime.startConversationIn({
      cwd: process.cwd(),
      agents: ['codex'],
      title: 'Drive discussion',
    })
    await runtime.send(
      started.conversationId,
      '@codex Explain the saved plan.',
      undefined,
      'discussion'
    )
    await vi.waitFor(() => {
      expect(adapter.connections.some((connection) => tools(connection).length === 7)).toBe(true)
    })
    const connection = adapter.connections.find((entry) => tools(entry).length === 7)
    expect(tools(connection)).toEqual(DRIVE_READ_TOOL_NAMES)
    if (connection === undefined) throw new Error('Missing Discussion connection')
    const index = adapter.connections.indexOf(connection)
    const threadId = `drive-thread-${String(index + 1)}`
    expect((await call(connection, 'read_file', { id: file.id }, threadId))['success']).toBe(true)
    const denied = await call(
      connection,
      'write_file',
      { id: file.id, content: 'Denied', ifMatchContentRevision: file.contentRevision },
      threadId
    )
    expect(denied).toEqual({
      contentItems: [{ type: 'inputText', text: DRIVE_READ_ONLY }],
      success: false,
    })
    expect(runtime.drive.call('getFile', { id: file.id }, { kind: 'person' })).toMatchObject({
      ok: true,
      value: { inlineContent: 'Before the agent', contentRevision: 2 },
    })
    expect(runtime.drive.call('listFileVersions', { id: file.id }, { kind: 'person' })).toEqual({
      ok: true,
      value: [],
    })
  })

  it('attributes a promoted conversation’s Drive writes to its own id without adding note or progress capabilities', async () => {
    const adapter = new CapturingForkAdapter({ id: 'codex' })
    const runtime = open(temporary(), adapter)
    const file = personFile(runtime)
    const parent = await runtime.startConversationIn({
      cwd: process.cwd(),
      agents: ['codex'],
      title: 'Parent conversation',
    })
    const source = runtime.store.append({
      conversationId: parent.conversationId,
      actor: 'codex',
      payload: {
        type: 'agent.message.completed',
        itemRef: 'reply',
        text: 'The plan keeps prior content.',
      },
    })
    if (source === null) throw new Error('Could not append the source reply')
    const { asideId } = await runtime.openAside({
      conversationId: parent.conversationId,
      sourceEventId: source.id,
      excerpt: 'The plan keeps prior content.',
    })
    await runtime.promoteAside(asideId, 'workspace-write')
    const opts = adapter.forkOpts.find((entry) => entry.persist === true)
    expect(opts?.note).toBeUndefined()
    expect(opts?.progress).toBeUndefined()
    expect(
      runDriveTool(opts?.drive, 'write_file', {
        id: file.id,
        content: 'Saved by the promoted conversation',
        ifMatchContentRevision: file.contentRevision,
      }).ok
    ).toBe(true)
    expect(
      runtime.drive.call('listFileVersions', { id: file.id }, { kind: 'person' })
    ).toMatchObject({
      ok: true,
      value: [
        { writtenBy: 'agent', agentId: 'codex', conversationId: asideId, contentRevision: 2 },
      ],
    })
  })
})
