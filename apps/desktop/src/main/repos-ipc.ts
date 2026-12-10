import type { IpcRegistrar, ShellClient, ShellRequest } from './shell-client.js'
import {
  REPOS_CHANNELS,
  REPOS_CONTRACT,
  REPOS_PUSH_CHANNEL,
  type ReposChannel,
  type ReposPush,
  type ReposRequest,
} from '../shared/repos-ipc.js'
import type { ProjectRepos } from './project-repos.js'
import type { ShellRole } from './traffic-ipc.js'

export interface ReposIpcDeps {
  readonly repos: Pick<ProjectRepos, 'state' | 'subscribe'>
  readonly isAdopted: (projectId: string) => boolean
}

export class ReposIpc {
  private readonly shells = new Map<
    string,
    { readonly webContents: ShellClient; readonly role: ShellRole }
  >()
  private readonly unsubscribe: () => void

  constructor(
    private readonly deps: ReposIpcDeps,
    private readonly registrar: IpcRegistrar
  ) {
    for (const channel of REPOS_CHANNELS) this.register(channel)
    this.unsubscribe = deps.repos.subscribe((projectId, state) => {
      this.announce({ projectId, ...state })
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
    for (const channel of REPOS_CHANNELS) this.registrar.removeHandler(channel)
    this.shells.clear()
  }

  private register(channel: ReposChannel): void {
    this.registrar.handle(channel, async (event: ShellRequest, raw: unknown) => {
      const parsed = REPOS_CONTRACT[channel].request.safeParse(raw)
      if (!parsed.success) {
        throw new Error(`Invalid request on "${channel}": ${parsed.error.message}`)
      }
      const result = await this.handle(event, parsed.data)
      const checked = REPOS_CONTRACT[channel].response.safeParse(result)
      if (!checked.success) {
        throw new Error(`Invalid response on "${channel}": ${checked.error.message}`)
      }
      return checked.data
    })
  }

  private async handle(
    event: ShellRequest,
    request: ReposRequest<'repos:state'>
  ): Promise<unknown> {
    const role = this.role(event)
    if (role === null) throw new Error('Repos are not available to this document')
    if (!this.mayInspect(role, request.projectId)) {
      throw new Error('That project is not this shell’s to inspect')
    }
    return this.deps.repos.state(request.projectId, request.refresh === true)
  }

  private announce(push: ReposPush): void {
    for (const shell of this.shells.values()) {
      if (shell.webContents.isGone() || !this.mayInspect(shell.role, push.projectId)) continue
      shell.webContents.send(REPOS_PUSH_CHANNEL, push)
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
