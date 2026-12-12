import { testHostPorts } from './test-host-ports.js'
import type { AgentAdapter } from '@chorus/agent-protocol'
import { FakeAdapter } from '@chorus/orchestrator'
import { Logger, type AgentId } from '@chorus/shared'
import { canonicalKey, platformCaseSensitivity } from '@chorus/event-store'
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChorusRuntime } from './runtime.js'
import type { ProjectTrafficState } from './project-traffic.js'
import type { TerminalRef } from './terminal.js'

const { spawnRequested } = vi.hoisted(() => ({
  spawnRequested: vi.fn(() => {
    throw new Error('a native shell was about to spawn')
  }),
}))

vi.mock('./shell.js', () => ({ resolveShell: spawnRequested }))

const PROFILING = 'CHORUS_PROFILE_READONLY'

let runtime: ChorusRuntime
let quit: Promise<void> | null
let profiling: string | undefined

beforeEach(() => {
  profiling = process.env[PROFILING]
  Reflect.deleteProperty(process.env, PROFILING)
  spawnRequested.mockClear()
  quit = null
  runtime = ChorusRuntime.open(
    testHostPorts(mkdtempSync(join(tmpdir(), 'chorus-shells-'))),
    new Logger(),
    new Map<AgentId, AgentAdapter>([
      ['claude', new FakeAdapter({ id: 'claude' })],
      ['codex', new FakeAdapter({ id: 'codex' })],
    ])
  )
})

afterEach(async () => {
  if (profiling === undefined) {
    Reflect.deleteProperty(process.env, PROFILING)
  } else {
    process.env[PROFILING] = profiling
  }
  await (quit ?? runtime.close())
  vi.restoreAllMocks()
})

const shell = (projectId: string): TerminalRef => ({ scope: 'shell', projectId, id: 'main' })

const localProject = (prefix: string): string =>
  runtime.projects.adopt(mkdtempSync(join(tmpdir(), prefix))).project.id

describe('project shells through the runtime', () => {
  it('opens none for a project it does not know', async () => {
    expect(await runtime.attachTerminal(shell('missing'))).toBeNull()
    expect(runtime.describeTerminal(shell('missing'))).toBeNull()
  })

  it('opens none for a remote project', async () => {
    const agentCwd = mkdtempSync(join(tmpdir(), 'chorus-shells-remote-'))
    const { project } = runtime.projects.adoptRemote({ host: 'tpa-be', root: 'C:/api', agentCwd })
    expect(await runtime.attachTerminal(shell(project.id))).toBeNull()
    expect(runtime.describeTerminal(shell(project.id))).toBeNull()
  })

  it('opens none once its traffic is disposed, while the project still exists', async () => {
    const projectId = localProject('chorus-shells-local-')
    await runtime.disposeProjectTraffic(projectId)
    expect(runtime.projects.get(projectId)).not.toBeNull()
    expect(await runtime.attachTerminal(shell(projectId))).toBeNull()
    expect(runtime.describeTerminal(shell(projectId))).toBeNull()
  })

  it('opens none in read-only profiling, though the project is local and present', async () => {
    const projectId = localProject('chorus-shells-profiling-')
    process.env[PROFILING] = '1'
    expect(await runtime.attachTerminal(shell(projectId))).toBeNull()
    expect(runtime.projects.get(projectId)).not.toBeNull()
    expect(spawnRequested).not.toHaveBeenCalled()
  })

  it('opens none once the project is forgotten', async () => {
    const projectId = localProject('chorus-shells-gone-')
    await runtime.forgetProject(projectId)
    expect(await runtime.attachTerminal(shell(projectId))).toBeNull()
  })
})

describe('project shells while teardown is still under way', () => {
  it('refuses a first shell as soon as removal starts, with the project still there', async () => {
    const projectId = localProject('chorus-shells-removing-')
    const removal = runtime.forgetProject(projectId)
    const attach = runtime.attachTerminal(shell(projectId))
    expect(runtime.projects.get(projectId)).not.toBeNull()
    expect(await attach).toBeNull()
    expect(spawnRequested).not.toHaveBeenCalled()
    await removal
  })

  it('refuses a first shell as soon as traffic disposal starts', async () => {
    const projectId = localProject('chorus-shells-disposing-')
    const disposal = runtime.disposeProjectTraffic(projectId)
    const attach = runtime.attachTerminal(shell(projectId))
    expect(runtime.projects.get(projectId)).not.toBeNull()
    expect(await attach).toBeNull()
    expect(spawnRequested).not.toHaveBeenCalled()
    await disposal
  })

  it('refuses a first shell as soon as quit starts', async () => {
    const projectId = localProject('chorus-shells-quitting-')
    quit = runtime.close()
    const attach = runtime.attachTerminal(shell(projectId))
    expect(await attach).toBeNull()
    expect(spawnRequested).not.toHaveBeenCalled()
    await quit
  })
})

describe('project shell Traffic preparation', () => {
  it('waits for preparation before opening a shell', async () => {
    const projectId = localProject('chorus-shells-prepare-')
    const registry = runtime.trafficRegistry()
    const prepare = registry.prepare.bind(registry)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const preparing = vi.spyOn(registry, 'prepare').mockImplementation(async (id) => {
      await gate
      return await prepare(id)
    })
    const opening = runtime.attachTerminal(shell(projectId)).catch((error: unknown) => error)
    expect(preparing).toHaveBeenCalledExactlyOnceWith(projectId, undefined)
    expect(spawnRequested).not.toHaveBeenCalled()
    release()
    expect(await opening).toEqual(new Error('a native shell was about to spawn'))
    expect(spawnRequested).toHaveBeenCalledTimes(1)
  })

  it('logs preparation failure and still tries to open the shell', async () => {
    const projectId = localProject('chorus-shells-prepare-failure-')
    vi.spyOn(runtime.trafficRegistry(), 'prepare').mockRejectedValue(new Error('listener failed'))
    const warn = vi.spyOn(runtime.log, 'warn')
    await expect(runtime.attachTerminal(shell(projectId))).rejects.toThrow(
      'a native shell was about to spawn'
    )
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ projectId, message: 'listener failed' })
    )
    expect(spawnRequested).toHaveBeenCalledTimes(1)
  })
})

const capturing = (port: number): ProjectTrafficState => ({
  capturing: true,
  port,
  wantedPort: port,
  address: null,
  origin: 'http://127.0.0.1:3000',
  access: 'loopback',
  envVar: 'API_URL',
  source: { kind: 'off' },
  failure: null,
  forwardedDevices: 0,
})

describe('a child repository’s shell', () => {
  const childShell = (projectId: string, repo: string): TerminalRef => ({
    scope: 'shell',
    projectId,
    id: 's2',
    repo,
  })

  it('waits for discovery, then opens in the child’s folder with the child’s Traffic', async () => {
    const projectId = localProject('chorus-shells-child-')
    const root = runtime.projects.get(projectId)?.canonicalRoot ?? ''
    const child = { id: 'child-key', root: join(root, 'mobile'), name: 'mobile', worktreeOf: null }
    const found = { kind: 'repo' as const, repo: child, atRoot: false, projectRoot: root }
    let discovered: () => void = () => undefined
    const discovery = new Promise<void>((resolve) => {
      discovered = resolve
    })
    const resolveOpen = vi.fn(async () => {
      await discovery
      return found
    })
    runtime.useRepos({ resolve: () => found, resolveOpen, knownReposOf: () => [child] })
    const registry = runtime.trafficRegistry()
    const preparing = vi.spyOn(registry, 'prepare')
    vi.spyOn(registry, 'state').mockImplementation((_projectId, repo) =>
      capturing(repo === child.id ? 30_101 : 30_100)
    )
    const ref = childShell(projectId, child.id)

    const opening = runtime.attachTerminal(ref).catch((error: unknown) => error)
    expect(resolveOpen).toHaveBeenCalledWith(projectId, child.id)
    expect(preparing).not.toHaveBeenCalled()
    discovered()
    expect(await opening).toEqual(new Error('a native shell was about to spawn'))
    expect(preparing).toHaveBeenCalledWith(projectId, child.id)

    const service = Reflect.get(runtime, 'terminals') as unknown as object
    const cwdFor = Reflect.get(service, 'cwdFor') as (of: TerminalRef) => string | null
    const envFor = Reflect.get(service, 'envFor') as (of: TerminalRef) => NodeJS.ProcessEnv
    expect(cwdFor(ref)).toBe(child.root)
    expect(cwdFor(shell(projectId))).toBe(root)
    expect(envFor(ref)['API_URL']).toBe('http://127.0.0.1:30101')
    expect(envFor(shell(projectId))['API_URL']).toBe('http://127.0.0.1:30100')
  })

  it('opens none for a repository discovery does not list', async () => {
    const projectId = localProject('chorus-shells-unknown-')
    runtime.useRepos({
      resolve: () => ({ kind: 'unknown-repo' }),
      resolveOpen: () => Promise.resolve({ kind: 'unknown-repo' }),
      knownReposOf: () => null,
    })
    expect(await runtime.attachTerminal(childShell(projectId, 'gone'))).toBeNull()
    expect(spawnRequested).not.toHaveBeenCalled()
  })
})

describe('a shell’s dev port', () => {
  it('gives a child repository’s shell the child’s dev port, and the project’s shell its own', () => {
    const projectId = localProject('chorus-shells-child-dev-port-')
    const project = runtime.projects.get(projectId)
    const root = project?.canonicalRoot ?? ''
    const child = { id: 'child-key', root: join(root, 'mobile'), name: 'mobile', worktreeOf: null }
    const found = { kind: 'repo' as const, repo: child, atRoot: false, projectRoot: root }
    runtime.useRepos({
      resolve: () => found,
      resolveOpen: () => Promise.resolve(found),
      knownReposOf: () => [child],
    })
    runtime.projects.setDevPort(projectId, 32_000)
    runtime.projects.setFolderDevPort(
      { host: project?.host ?? '', key: child.id, root: child.root },
      32_001
    )
    const service = Reflect.get(runtime, 'terminals') as unknown as object
    const envFor = Reflect.get(service, 'envFor') as (of: TerminalRef) => NodeJS.ProcessEnv
    const childShell: TerminalRef = { scope: 'shell', projectId, id: 's2', repo: child.id }
    expect(envFor(childShell)['PORT']).toBe('32001')
    expect(envFor(childShell)['RCT_METRO_PORT']).toBe('32001')
    expect(envFor(shell(projectId))['PORT']).toBe('32000')
    expect(envFor(shell(projectId))['RCT_METRO_PORT']).toBe('32000')
  })

  it('gives a shell the project’s dev port as PORT and RCT_METRO_PORT', () => {
    const projectId = localProject('chorus-shells-dev-port-')
    runtime.projects.setDevPort(projectId, 32_000)
    const service = Reflect.get(runtime, 'terminals') as unknown as object
    const envFor = Reflect.get(service, 'envFor') as (of: TerminalRef) => NodeJS.ProcessEnv
    expect(envFor(shell(projectId))['PORT']).toBe('32000')
    expect(envFor(shell(projectId))['RCT_METRO_PORT']).toBe('32000')
  })
})

describe('an editor terminal’s variables', () => {
  const withChild = (
    prefix: string
  ): {
    readonly projectId: string
    readonly place: { readonly host: string; readonly root: string }
    readonly root: string
    readonly child: { readonly id: string; readonly root: string }
    readonly resolveOpen: () => Promise<unknown>
  } => {
    const projectId = localProject(prefix)
    const project = runtime.projects.get(projectId)
    const root = project?.canonicalRoot ?? ''
    const childRoot = join(root, 'mobile')
    const child = {
      id: canonicalKey(childRoot, platformCaseSensitivity()),
      root: childRoot,
      name: 'mobile',
      worktreeOf: null,
    }
    const own = {
      id: canonicalKey(root, platformCaseSensitivity()),
      root,
      name: 'own',
      worktreeOf: null,
    }
    const found = { kind: 'repo' as const, repo: child, atRoot: false, projectRoot: root }
    const resolveOpen = vi.fn(() => Promise.resolve(found))
    runtime.useRepos({ resolve: () => found, resolveOpen, knownReposOf: () => [own, child] })
    runtime.projects.setDevPort(projectId, 32_000)
    runtime.projects.setFolderDevPort(
      { host: project?.host ?? '', key: child.id, root: child.root },
      32_001
    )
    return { projectId, place: { host: project?.host ?? '', root }, root, child, resolveOpen }
  }

  it('gives each terminal the variables of the deepest folder it starts in', async () => {
    const { projectId, place, root, child } = withChild('chorus-editor-terminals-')
    mkdirSync(child.root)
    symlinkSync(child.root, join(root, 'link'))
    const registry = runtime.trafficRegistry()
    const portOf = (repo: string | undefined): number => (repo === child.id ? 30_101 : 30_100)
    const preparing = vi
      .spyOn(registry, 'prepare')
      .mockImplementation((_projectId, repo) => Promise.resolve(capturing(portOf(repo))))
    vi.spyOn(registry, 'state').mockImplementation((_projectId, repo) => capturing(portOf(repo)))
    const theProject = [
      { name: 'API_URL', value: 'http://127.0.0.1:30100' },
      { name: 'PORT', value: '32000' },
      { name: 'RCT_METRO_PORT', value: '32000' },
    ]
    const theChild = [
      { name: 'API_URL', value: 'http://127.0.0.1:30101' },
      { name: 'PORT', value: '32001' },
      { name: 'RCT_METRO_PORT', value: '32001' },
    ]

    const lists = await runtime.terminalEnvAt(place, [
      null,
      root,
      `${child.root}/`,
      join(child.root, 'src', 'app'),
      join(root, 'link'),
      join(root, 'link', 'not-yet'),
      `${child.root}-old`,
      '/elsewhere',
    ])

    expect(lists).toEqual([
      theProject,
      theProject,
      theChild,
      theChild,
      theChild,
      theChild,
      theProject,
      [],
    ])
    expect(preparing.mock.calls).toEqual([
      [projectId, undefined],
      [projectId, child.id],
    ])
  })

  it.runIf(sep === '/')(
    'reads a backslash as part of a name, and follows a link before going up from it',
    async () => {
      const { place, root, child } = withChild('chorus-editor-terminals-posix-')
      mkdirSync(join(child.root, 'sub'), { recursive: true })
      symlinkSync(join(child.root, 'sub'), join(root, 'deep'))
      vi.spyOn(runtime.trafficRegistry(), 'prepare').mockResolvedValue(capturing(30_100))
      const projectVariables = await runtime.terminalEnvAt(place, [null])
      const childVariables = await runtime.terminalEnvAt(place, [child.root])

      expect(
        await runtime.terminalEnvAt(place, [`${root}\\archive`, `${root}\\`, `${root}/deep/..`])
      ).toEqual([[], [], ...childVariables])
      expect(projectVariables[0]).not.toEqual(childVariables[0])
    }
  )

  it('waits for discovery only when a terminal starts below the project’s own folder', async () => {
    const { place, root, resolveOpen } = withChild('chorus-editor-terminals-own-')
    vi.spyOn(runtime.trafficRegistry(), 'prepare').mockResolvedValue(capturing(30_100))

    await runtime.terminalEnvAt(place, [])
    await runtime.terminalEnvAt(place, [null, root, '/elsewhere'])
    expect(resolveOpen).not.toHaveBeenCalled()

    await runtime.terminalEnvAt(place, [join(root, 'mobile')])
    expect(resolveOpen).toHaveBeenCalledOnce()
  })

  it('still answers the dev port when a child’s listener throws, and logs why', async () => {
    const { projectId, place, child } = withChild('chorus-editor-terminals-failing-')
    const registry = runtime.trafficRegistry()
    vi.spyOn(registry, 'prepare').mockImplementation((_projectId, repo) =>
      repo === undefined
        ? Promise.resolve(capturing(30_100))
        : Promise.reject(new Error('listener failed'))
    )
    const warn = vi.spyOn(runtime.log, 'warn')

    const [variables] = await runtime.terminalEnvAt(place, [child.root])

    expect(variables).toEqual([
      { name: 'PORT', value: '32001' },
      { name: 'RCT_METRO_PORT', value: '32001' },
    ])
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ projectId, repo: child.id, message: 'listener failed' })
    )
  })

  it('answers only the dev port when a child’s listener finds its port in use', async () => {
    const { place, child } = withChild('chorus-editor-terminals-in-use-')
    const inUse: ProjectTrafficState = {
      ...capturing(30_101),
      capturing: false,
      port: null,
      failure: 'in-use',
    }
    const registry = runtime.trafficRegistry()
    vi.spyOn(registry, 'prepare').mockImplementation((_projectId, repo) =>
      Promise.resolve(repo === undefined ? capturing(30_100) : inUse)
    )
    vi.spyOn(registry, 'state').mockImplementation((_projectId, repo) =>
      repo === undefined ? capturing(30_100) : inUse
    )

    expect(await runtime.terminalEnvAt(place, [child.root])).toEqual([
      [
        { name: 'PORT', value: '32001' },
        { name: 'RCT_METRO_PORT', value: '32001' },
      ],
    ])
  })

  it('gives nothing to a remote project, a place it does not know, or a closing one', async () => {
    const agentCwd = mkdtempSync(join(tmpdir(), 'chorus-editor-terminals-remote-'))
    const { project } = runtime.projects.adoptRemote({ host: 'tpa-be', root: 'C:/api', agentCwd })
    const { projectId, place } = withChild('chorus-editor-terminals-closing-')
    const preparing = vi.spyOn(runtime.trafficRegistry(), 'prepare')

    expect(
      await runtime.terminalEnvAt({ host: project.host, root: project.canonicalRoot }, [null])
    ).toEqual([[]])
    expect(await runtime.terminalEnvAt({ host: place.host, root: '/missing' }, [null])).toEqual([
      [],
    ])
    const removal = runtime.forgetProject(projectId)
    expect(await runtime.terminalEnvAt(place, [null, null])).toEqual([[], []])
    await removal
    expect(preparing).not.toHaveBeenCalled()
  })
})
