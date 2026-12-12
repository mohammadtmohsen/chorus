import { networkInterfaces } from 'node:os'
import type { IpcRegistrar, ShellClient, ShellRequest } from './shell-client.js'
import {
  RUN_CHANNELS,
  RUN_CONTRACT,
  RUN_PUSH_CHANNEL,
  type RunChannel,
  type DevPortRefusal,
  type RunCommandsShape,
  type RunPush,
  type RunApp,
  type RunRequest,
  type RunState,
} from '../shared/run-ipc.js'
import { runAvailable, type ProjectRunner, type RunProject } from './project-run.js'
import type { ProjectRepos } from './project-repos.js'
import type { DetectedApp, DetectedScripts } from './project-scripts.js'
import type { ShellRole } from './traffic-ipc.js'

export interface RunIpcDeps {
  readonly runner: Pick<
    ProjectRunner,
    'run' | 'restart' | 'stop' | 'stopRecording' | 'snapshot' | 'subscribe'
  >
  readonly project: (projectId: string, repo: string | undefined) => RunProject | null
  readonly repos: Pick<ProjectRepos, 'resolveOpen'>
  readonly isAdopted: (projectId: string) => boolean
  readonly setCommands: (
    projectId: string,
    repo: string | undefined,
    commands: RunCommandsShape | null
  ) => void
  readonly sharing?: (
    projectId: string,
    repo: string | undefined
  ) => readonly { readonly projectId: string; readonly repo?: string }[]
  readonly live?: (projectId: string, repo: string) => boolean
  readonly setDevPort: (
    projectId: string,
    repo: string | undefined,
    port: number | null
  ) => DevPortRefusal | null
  readonly suggestDevPort: () => number | null
  readonly detect: (root: string) => Promise<DetectedScripts>
  readonly detectApp?: (root: string) => Promise<DetectedApp>
  readonly lanAddress?: () => string | null
  readonly platform: NodeJS.Platform
}

export function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    const found = addresses?.find((each) => each.family === 'IPv4' && !each.internal)
    if (found !== undefined) return found.address
  }
  return null
}

export function deviceUrlOf(
  app: DetectedApp,
  devPort: number | null,
  address: string | null
): string | null {
  if (devPort === null || address === null) return null
  const metro = `http://${address}:${String(devPort)}`
  if (!app.devClient) return `exp://${address}:${String(devPort)}`
  return app.scheme === null
    ? null
    : `${app.scheme}://expo-development-client/?url=${encodeURIComponent(metro)}`
}

const WHILE_LIVE: ReadonlySet<RunChannel> = new Set<RunChannel>([
  'run:state',
  'run:stop',
  'run:stopRecording',
])

export class RunIpc {
  private readonly shells = new Map<
    string,
    { readonly webContents: ShellClient; readonly role: ShellRole }
  >()
  private readonly deps: RunIpcDeps
  private readonly unsubscribe: () => void
  private readonly apps = new Map<string, DetectedApp | 'pending'>()

  constructor(
    deps: RunIpcDeps,
    private readonly registrar: IpcRegistrar
  ) {
    this.deps = deps
    for (const channel of RUN_CHANNELS) this.register(channel)
    this.unsubscribe = deps.runner.subscribe((change) => {
      this.announce(change.projectId, change.repo)
    })
  }

  registerShell(webContents: ShellClient, role: ShellRole): void {
    this.shells.set(webContents.id, { webContents, role })
  }

  releaseShell(webContents: ShellClient): void {
    this.shells.delete(webContents.id)
  }

  close(): void {
    this.unsubscribe()
    for (const channel of RUN_CHANNELS) this.registrar.removeHandler(channel)
    this.shells.clear()
  }

  private register(channel: RunChannel): void {
    this.registrar.handle(channel, async (event: ShellRequest, raw: unknown) => {
      const parsed = RUN_CONTRACT[channel].request.safeParse(raw)
      if (!parsed.success) {
        throw new Error(`Invalid request on "${channel}": ${parsed.error.message}`)
      }
      const result = await this.handle(channel, event, parsed.data)
      const checked = RUN_CONTRACT[channel].response.safeParse(result)
      if (!checked.success) {
        throw new Error(`Invalid response on "${channel}": ${checked.error.message}`)
      }
      return checked.data
    })
  }

  private async handle(
    channel: RunChannel,
    event: ShellRequest,
    request: RunRequest<RunChannel>
  ): Promise<unknown> {
    const role = this.role(event)
    if (role === null) throw new Error('Run is not available to this document')
    const projectId = request.projectId
    if (!this.mayInspect(role, projectId)) {
      throw new Error('That project is not this shell’s to run')
    }
    const repo = await this.repoOf(projectId, request.repo, WHILE_LIVE.has(channel))
    const runner = this.deps.runner

    switch (channel) {
      case 'run:state':
        return this.stateOf(projectId, repo)
      case 'run:detect':
        return this.detect(projectId, repo)
      case 'run:configure': {
        const change = request as RunRequest<'run:configure'>
        const refused =
          change.devPort === undefined
            ? null
            : this.deps.setDevPort(projectId, repo, change.devPort)
        if (refused === null && change.commands !== undefined) {
          this.deps.setCommands(projectId, repo, change.commands)
        }
        for (const unit of this.deps.sharing?.(projectId, repo) ?? [{ projectId, repo }]) {
          this.announce(unit.projectId, unit.repo)
        }
        const state = this.stateOf(projectId, repo)
        return refused === null ? state : { ...state, devPortRefused: refused }
      }
      case 'run:start':
        return runner.run(projectId, (request as RunRequest<'run:start'>).commandId, repo)
      case 'run:restart':
        return runner.restart(projectId, repo)
      case 'run:stop':
        return runner.stop(projectId, repo)
      case 'run:stopRecording':
        return runner.stopRecording(projectId, repo)
    }
  }

  private async repoOf(
    projectId: string,
    asked: string | undefined,
    whileLive: boolean
  ): Promise<string | undefined> {
    if (asked === undefined) return undefined
    const resolved = await this.deps.repos.resolveOpen(projectId, asked)
    if (resolved.kind === 'repo') return resolved.atRoot ? undefined : resolved.repo.id
    if (whileLive && this.deps.live?.(projectId, asked) === true) return asked
    throw new Error('That repository is not part of this project')
  }

  private detect(projectId: string, repo: string | undefined): Promise<DetectedScripts> {
    const project = this.deps.project(projectId, repo)
    if (project === null || !this.available(project)) {
      return Promise.reject(new Error('Run is for local projects on macOS and Linux'))
    }
    return this.deps.detect(project.canonicalRoot)
  }

  private available(project: RunProject): boolean {
    return runAvailable(project, this.deps.platform)
  }

  private stateOf(projectId: string, repo: string | undefined): RunState {
    const project = this.deps.project(projectId, repo)
    const available = project !== null && this.available(project)
    return {
      ...this.deps.runner.snapshot(projectId, repo),
      commands: project?.runCommands ?? null,
      available,
      devPort: project?.devPort ?? null,
      devPortSuggestion: this.deps.suggestDevPort(),
      app: project !== null && available ? this.appOf(projectId, repo, project) : null,
      origin: project?.trafficOrigin ?? null,
    }
  }

  private appOf(projectId: string, repo: string | undefined, project: RunProject): RunApp | null {
    const detectApp = this.deps.detectApp
    if (detectApp === undefined) return null
    const root = project.canonicalRoot
    const known = this.apps.get(root)
    if (known === undefined) {
      this.apps.set(root, 'pending')
      detectApp(root).then(
        (found) => {
          this.apps.set(root, found)
          this.announce(projectId, repo)
        },
        () => {
          this.apps.delete(root)
        }
      )
      return null
    }
    if (known === 'pending') return null
    if (!known.expo) return { kind: 'web', deviceUrl: null }
    const address = (this.deps.lanAddress ?? lanAddress)()
    return { kind: 'mobile', deviceUrl: deviceUrlOf(known, project.devPort, address) }
  }

  private announce(projectId: string, repo: string | undefined): void {
    const push: RunPush = {
      projectId,
      ...(repo === undefined ? {} : { repo }),
      ...this.stateOf(projectId, repo),
    }
    for (const shell of this.shells.values()) {
      if (shell.webContents.isGone() || !this.mayInspect(shell.role, projectId)) continue
      shell.webContents.send(RUN_PUSH_CHANNEL, push)
    }
  }

  private role(event: ShellRequest): ShellRole | null {
    if (!event.isMainFrame) return null
    return this.shells.get(event.sender.id)?.role ?? null
  }

  private mayInspect(role: ShellRole, projectId: string): boolean {
    if (role.kind === 'detached') return role.projectId === projectId
    return this.deps.isAdopted(projectId)
  }
}
