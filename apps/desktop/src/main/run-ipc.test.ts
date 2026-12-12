import { electronIpcRegistrar, electronShellClient } from './electron-shell-client.js'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { LOCAL_HOST, type RunCommands } from '@chorus/event-store'
import type { Repo } from '@chorus/workspace'
import type { RunChange, RunProject, RunSnapshot } from './project-run.js'
import type { RepoResolution } from './project-repos.js'
import type { DetectedScripts } from './project-scripts.js'
import type { ShellRole } from './traffic-ipc.js'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, raw: unknown) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, raw: unknown) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    },
  },
}))

const { RunIpc } = await import('./run-ipc.js')
const { RUN_PUSH_CHANNEL } = await import('../shared/run-ipc.js')

const COMMANDS: RunCommands = {
  version: 1,
  defaultId: 'dev',
  commands: [{ id: 'dev', label: 'dev', command: 'npm run dev' }],
}

const IDLE: RunSnapshot = { process: { kind: 'idle' }, cleanupPending: false }

const NO_DEV_PORT = { devPort: null, devPortSuggestion: 32_005 }

const MOBILE: Repo = {
  id: '/repo/p1/mobile',
  root: '/repo/p1/mobile',
  name: 'mobile',
  worktreeOf: null,
}
const P2_ROOT: Repo = { id: '/repo/p2', root: '/repo/p2', name: 'p2', worktreeOf: null }

const unitOf = (projectId: string, repo: string | undefined): string =>
  repo === undefined ? projectId : `${projectId} ${repo}`

const STANDALONE = 'mobile-standalone'

const rowOf = (projectId: string, repo: string | undefined): string =>
  projectId === STANDALONE ? unitOf('p1', MOBILE.id) : unitOf(projectId, repo)

function resolveRepo(projectId: string, repo: string | undefined): RepoResolution {
  if (projectId === 'p1' && repo === MOBILE.id) {
    return { kind: 'repo', repo: MOBILE, atRoot: false, projectRoot: '/repo/p1' }
  }
  if (projectId === 'p2' && repo === P2_ROOT.id) {
    return { kind: 'repo', repo: P2_ROOT, atRoot: true, projectRoot: '/repo/p2' }
  }
  return { kind: 'unknown-repo' }
}

const SCRIPTS: DetectedScripts = {
  manager: 'npm',
  managerSource: 'lockfile',
  conflictingLockfiles: [],
  scripts: [{ name: 'dev', command: 'npm run dev' }],
  expo: false,
  variables: [],
}

interface Sender {
  readonly id: number
  readonly mainFrame: object
  readonly sent: { channel: string; payload: unknown }[]
  readonly send: (channel: string, payload: unknown) => void
  readonly isDestroyed: () => boolean
}

function sender(id: number): Sender {
  const sent: { channel: string; payload: unknown }[] = []
  return {
    id,
    mainFrame: {},
    sent,
    send: (channel, payload) => {
      sent.push({ channel, payload })
    },
    isDestroyed: () => false,
  }
}

const eventFrom = (from: Sender, frame: object = from.mainFrame): unknown => ({
  sender: from,
  senderFrame: frame,
})

interface Harness {
  readonly ipc: InstanceType<typeof RunIpc>
  readonly projects: Map<string, RunProject>
  readonly saved: [string, RunCommands | null][]
  readonly detected: string[]
  readonly calls: string[]
  readonly emit: (change: RunChange) => void
  readonly shell: (id: number, role: ShellRole) => Sender
  readonly live: Set<string>
  readonly devPorts: [string, number | null][]
}

function build(platform: NodeJS.Platform = 'darwin'): Harness {
  handlers.clear()
  const projects = new Map<string, RunProject>([
    [
      'p1',
      {
        host: LOCAL_HOST,
        canonicalRoot: '/repo/p1',
        runCommands: COMMANDS,
        trafficOrigin: 'http://10.0.0.5:8080',
        trafficEnvVar: 'EXPO_PUBLIC_API_BASE_URL',
        devPort: null,
      },
    ],
    [
      'p2',
      {
        host: LOCAL_HOST,
        canonicalRoot: '/repo/p2',
        runCommands: null,
        trafficOrigin: null,
        trafficEnvVar: null,
        devPort: null,
      },
    ],
    [
      'remote',
      {
        host: 'devbox',
        canonicalRoot: '/home/me/app',
        runCommands: null,
        trafficOrigin: null,
        trafficEnvVar: null,
        devPort: null,
      },
    ],
    [
      unitOf('p1', MOBILE.id),
      {
        host: LOCAL_HOST,
        canonicalRoot: MOBILE.root,
        runCommands: null,
        trafficOrigin: null,
        trafficEnvVar: null,
        devPort: null,
      },
    ],
  ])
  const saved: [string, RunCommands | null][] = []
  const detected: string[] = []
  const calls: string[] = []
  const live = new Set<string>()
  const devPorts: [string, number | null][] = []
  let listener: (change: RunChange) => void = () => undefined
  const answer = (name: string, projectId: string): Promise<RunSnapshot> => {
    calls.push(`${name} ${projectId}`)
    return Promise.resolve(IDLE)
  }
  const ipc = new RunIpc(
    {
      runner: {
        run: (projectId, commandId, repo) =>
          answer(`run:${commandId ?? 'default'}`, unitOf(projectId, repo)),
        restart: (projectId, repo) => answer('restart', unitOf(projectId, repo)),
        stop: (projectId, repo) => answer('stop', unitOf(projectId, repo)),
        stopRecording: (projectId, repo) => answer('stopRecording', unitOf(projectId, repo)),
        snapshot: () => IDLE,
        subscribe: (next) => {
          listener = next
          return () => {
            listener = () => undefined
          }
        },
      },
      project: (projectId, repo) => projects.get(rowOf(projectId, repo)) ?? null,
      repos: {
        resolveOpen: (projectId, repo) => Promise.resolve(resolveRepo(projectId, repo)),
      },
      isAdopted: (projectId) => projects.has(projectId) || projectId === STANDALONE,
      sharing: (projectId, repo) =>
        rowOf(projectId, repo) === unitOf('p1', MOBILE.id)
          ? [{ projectId: 'p1', repo: MOBILE.id }, { projectId: STANDALONE }]
          : [{ projectId, ...(repo === undefined ? {} : { repo }) }],
      live: (projectId, repo) => live.has(unitOf(projectId, repo)),
      setDevPort: (projectId, repo, port) => {
        devPorts.push([rowOf(projectId, repo), port])
        if (port === 30_100) return { reason: 'taken', port, project: 'TPA' }
        const row = rowOf(projectId, repo)
        const current = projects.get(row)
        if (current !== undefined) projects.set(row, { ...current, devPort: port })
        return null
      },
      suggestDevPort: () => 32_005,
      setCommands: (projectId, repo, commands) => {
        const row = rowOf(projectId, repo)
        saved.push([row, commands])
        const current = projects.get(row)
        if (current !== undefined) projects.set(row, { ...current, runCommands: commands })
      },
      detect: (root) => {
        detected.push(root)
        return Promise.resolve(SCRIPTS)
      },
      platform,
    },
    electronIpcRegistrar
  )
  return {
    ipc,
    projects,
    saved,
    detected,
    calls,
    emit: (change) => {
      listener(change)
    },
    shell: (id, role) => {
      const made = sender(id)
      ipc.registerShell(electronShellClient(made as unknown as WebContents), role)
      return made
    },
    live,
    devPorts,
  }
}

const call = async (channel: string, event: unknown, raw: unknown): Promise<unknown> => {
  const handler = handlers.get(channel)
  if (handler === undefined) throw new Error(`${channel} was never registered`)
  return await handler(event, raw)
}

const pushes = (shell: Sender): unknown[] =>
  shell.sent.filter((each) => each.channel === RUN_PUSH_CHANNEL).map((each) => each.payload)

describe('who may ask', () => {
  it('refuses a document that is not a registered shell, or a frame inside one', async () => {
    const { shell } = build()
    const stranger = sender(99)
    const main = shell(1, { kind: 'main' })
    await expect(call('run:state', eventFrom(stranger), { projectId: 'p1' })).rejects.toThrow()
    await expect(call('run:state', eventFrom(main, {}), { projectId: 'p1' })).rejects.toThrow()
  })

  it('lets the main shell act on adopted projects only', async () => {
    const { shell, calls } = build()
    const main = shell(1, { kind: 'main' })
    await call('run:start', eventFrom(main), { projectId: 'p1' })
    await expect(call('run:start', eventFrom(main), { projectId: 'unknown' })).rejects.toThrow()
    expect(calls).toEqual(['run:default p1'])
  })

  it('lets a detached shell act on its own project and nothing else', async () => {
    const { shell, calls } = build()
    const detached = shell(2, { kind: 'detached', projectId: 'p2' })
    await call('run:stop', eventFrom(detached), { projectId: 'p2' })
    await expect(call('run:stop', eventFrom(detached), { projectId: 'p1' })).rejects.toThrow()
    expect(calls).toEqual(['stop p2'])
  })

  it('refuses a request that does not match the contract before anything runs', async () => {
    const { shell, calls } = build()
    const main = shell(1, { kind: 'main' })
    await expect(
      call('run:start', eventFrom(main), { projectId: 'p1', command: 'rm -rf ~' })
    ).rejects.toThrow()
    await expect(call('run:restart', eventFrom(main), { projectId: '' })).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('forgets a released shell and every handler once closed', async () => {
    const { ipc, shell } = build()
    const main = shell(1, { kind: 'main' })
    ipc.releaseShell(electronShellClient(main as unknown as WebContents))
    await expect(call('run:state', eventFrom(main), { projectId: 'p1' })).rejects.toThrow()
    ipc.close()
    expect(handlers.size).toBe(0)
  })
})

describe('what the state says', () => {
  it('carries the process, cleanup, saved commands and availability', async () => {
    const { shell } = build()
    const main = shell(1, { kind: 'main' })
    expect(await call('run:state', eventFrom(main), { projectId: 'p1' })).toEqual({
      ...IDLE,
      commands: COMMANDS,
      available: true,
      devPort: null,
      devPortSuggestion: 32_005,
      app: null,
      origin: 'http://10.0.0.5:8080',
    })
  })

  it('is not available for a remote project or on Windows, whatever the shell', async () => {
    const local = build()
    const main = local.shell(1, { kind: 'main' })
    expect(await call('run:state', eventFrom(main), { projectId: 'remote' })).toMatchObject({
      available: false,
    })
    const windows = build('win32')
    const other = windows.shell(1, { kind: 'main' })
    expect(await call('run:state', eventFrom(other), { projectId: 'p1' })).toMatchObject({
      available: false,
    })
  })

  it('detects scripts in a local project and refuses a remote one', async () => {
    const { shell, detected } = build()
    const main = shell(1, { kind: 'main' })
    await call('run:detect', eventFrom(main), { projectId: 'p1' })
    await expect(call('run:detect', eventFrom(main), { projectId: 'remote' })).rejects.toThrow()
    expect(detected).toEqual(['/repo/p1'])
  })
})

describe('telling every window', () => {
  it('pushes saved commands to the main shell and the owning detached window only', async () => {
    const { shell, saved } = build()
    const main = shell(1, { kind: 'main' })
    const owner = shell(2, { kind: 'detached', projectId: 'p2' })
    const other = shell(3, { kind: 'detached', projectId: 'p1' })
    const commands = {
      version: 1,
      defaultId: 'start',
      commands: [{ id: 'start', label: 'start', command: 'npm start' }],
    }

    const answered = await call('run:configure', eventFrom(owner), { projectId: 'p2', commands })

    expect(saved).toEqual([['p2', commands]])
    expect(answered).toMatchObject({ commands, available: true })
    expect(pushes(main)).toEqual([
      {
        projectId: 'p2',
        ...IDLE,
        commands,
        available: true,
        ...NO_DEV_PORT,
        app: null,
        origin: null,
      },
    ])
    expect(pushes(owner)).toEqual(pushes(main))
    expect(pushes(other)).toEqual([])
  })

  it('refuses commands the contract does not allow, and saves nothing', async () => {
    const { shell, saved } = build()
    const main = shell(1, { kind: 'main' })
    const duplicated = {
      version: 1,
      defaultId: 'dev',
      commands: [
        { id: 'dev', label: 'dev', command: 'npm run dev' },
        { id: 'dev', label: 'again', command: 'npm run dev' },
      ],
    }
    await expect(
      call('run:configure', eventFrom(main), { projectId: 'p1', commands: duplicated })
    ).rejects.toThrow()
    expect(saved).toEqual([])
  })

  it('forwards a run change to the windows that may see that project', () => {
    const { shell, emit } = build()
    const main = shell(1, { kind: 'main' })
    const own = shell(2, { kind: 'detached', projectId: 'p1' })
    const other = shell(3, { kind: 'detached', projectId: 'p2' })

    emit({ projectId: 'p1', ...IDLE })

    expect(pushes(main)).toHaveLength(1)
    expect(pushes(own)).toEqual([
      {
        projectId: 'p1',
        ...IDLE,
        commands: COMMANDS,
        available: true,
        ...NO_DEV_PORT,
        app: null,
        origin: 'http://10.0.0.5:8080',
      },
    ])
    expect(pushes(other)).toEqual([])
  })

  it('stops forwarding once closed', () => {
    const { ipc, shell, emit } = build()
    const main = shell(1, { kind: 'main' })
    ipc.close()
    emit({ projectId: 'p1', ...IDLE })
    expect(pushes(main)).toEqual([])
  })
})

describe('a repository named in the request', () => {
  it('runs a child repository in its own folder, and a single-repo project’s own folder when it names that', async () => {
    const { shell, calls, detected } = build()
    const main = shell(1, { kind: 'main' })
    await call('run:start', eventFrom(main), { projectId: 'p1', repo: MOBILE.id })
    await call('run:stop', eventFrom(main), { projectId: 'p2', repo: P2_ROOT.id })
    await call('run:detect', eventFrom(main), { projectId: 'p1', repo: MOBILE.id })
    expect(calls).toEqual([`run:default ${unitOf('p1', MOBILE.id)}`, 'stop p2'])
    expect(detected).toEqual([MOBILE.root])
  })

  it('refuses a repository that is not part of the project before anything runs', async () => {
    const { shell, calls } = build()
    const main = shell(1, { kind: 'main' })
    await expect(
      call('run:start', eventFrom(main), { projectId: 'p1', repo: '/elsewhere' })
    ).rejects.toThrow()
    await expect(
      call('run:start', eventFrom(main), { projectId: 'p1', repo: '/repo/p1' })
    ).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('still reaches a child discovery dropped while its run lives, for state and the two stops only', async () => {
    const { shell, calls, live } = build()
    const main = shell(1, { kind: 'main' })
    const dropped = '/repo/p1/web'
    live.add(unitOf('p1', dropped))
    const state = await call('run:state', eventFrom(main), { projectId: 'p1', repo: dropped })
    expect(state).toMatchObject({ commands: null, available: false })
    await call('run:stop', eventFrom(main), { projectId: 'p1', repo: dropped })
    await call('run:stopRecording', eventFrom(main), { projectId: 'p1', repo: dropped })
    for (const channel of ['run:start', 'run:restart', 'run:detect']) {
      await expect(
        call(channel, eventFrom(main), { projectId: 'p1', repo: dropped })
      ).rejects.toThrow('not part of this project')
    }
    expect(calls).toEqual([
      `stop ${unitOf('p1', dropped)}`,
      `stopRecording ${unitOf('p1', dropped)}`,
    ])
  })

  it('refuses a dropped child once nothing of it lives', async () => {
    const { shell, calls } = build()
    const main = shell(1, { kind: 'main' })
    await expect(
      call('run:stop', eventFrom(main), { projectId: 'p1', repo: '/repo/p1/web' })
    ).rejects.toThrow('not part of this project')
    expect(calls).toEqual([])
  })

  it('pushes a child repository’s change with its repository', () => {
    const { shell, emit } = build()
    const main = shell(1, { kind: 'main' })
    emit({ projectId: 'p1', repo: MOBILE.id, ...IDLE })
    expect(pushes(main)).toEqual([
      {
        projectId: 'p1',
        repo: MOBILE.id,
        ...IDLE,
        commands: null,
        available: true,
        ...NO_DEV_PORT,
        app: null,
        origin: null,
      },
    ])
  })
})

describe('a run-command change in a folder two projects show', () => {
  it('reaches every project showing that folder, not only the one that made it', async () => {
    const { shell } = build()
    const main = shell(1, { kind: 'main' })
    await call('run:configure', eventFrom(main), {
      projectId: 'p1',
      repo: MOBILE.id,
      commands: COMMANDS,
    })
    expect(
      pushes(main).map((push) => {
        const { projectId, repo, commands } = push as {
          projectId: string
          repo?: string
          commands: RunCommands | null
        }
        return [unitOf(projectId, repo), commands]
      })
    ).toEqual([
      [unitOf('p1', MOBILE.id), COMMANDS],
      [STANDALONE, COMMANDS],
    ])
  })
})

describe('a dev port', () => {
  it('saves the port alone and answers with it and the next free one', async () => {
    const { shell, saved, devPorts } = build()
    const main = shell(1, { kind: 'main' })
    const answer = await call('run:configure', eventFrom(main), {
      projectId: 'p1',
      devPort: 32_000,
    })
    expect(saved).toEqual([])
    expect(devPorts).toEqual([['p1', 32_000]])
    expect(answer).toMatchObject({ devPort: 32_000, devPortSuggestion: 32_005 })
    expect(answer).not.toHaveProperty('devPortRefused')
  })

  it('names the project holding a taken port, and saves nothing else from that request', async () => {
    const { shell, saved } = build()
    const main = shell(1, { kind: 'main' })
    const refused = await call('run:configure', eventFrom(main), {
      projectId: 'p2',
      commands: COMMANDS,
      devPort: 30_100,
    })
    expect(refused).toMatchObject({
      devPortRefused: { reason: 'taken', port: 30_100, project: 'TPA' },
      commands: null,
    })
    expect(saved).toEqual([])
  })

  it('refuses a request that changes nothing', async () => {
    const { shell } = build()
    const main = shell(1, { kind: 'main' })
    await expect(call('run:configure', eventFrom(main), { projectId: 'p1' })).rejects.toThrow()
  })
})
