import { z } from 'zod'
import { DRIVE_CALL_CHANNEL, DRIVE_RESOLVE_CHANNEL, isDriveMethod } from '@chorus/drive-protocol'
import type { DriveMethod, DriveResult } from '@chorus/drive-protocol'
import type { DriveStore } from '@chorus/drive-store'
import type { IpcRegistrar, ShellClient, ShellRequest } from './shell-client.js'

const Call = z.object({ method: z.custom<DriveMethod>(isDriveMethod), args: z.unknown() }).strict()
const Resolve = z.union([
  z.object({ kind: z.literal('file'), id: z.string() }).strict(),
  z
    .object({ kind: z.literal('notebook-asset'), notebookId: z.string(), assetId: z.string() })
    .strict(),
])

export class DriveIpc {
  private readonly shells = new Map<string, ShellClient>()

  constructor(
    store: DriveStore,
    private readonly registrar: IpcRegistrar
  ) {
    registrar.handle(DRIVE_CALL_CHANNEL, (event, raw) => {
      this.requireShell(event)
      const parsed = Call.safeParse(raw)
      const result: DriveResult<DriveMethod> = parsed.success
        ? store.call(parsed.data.method, parsed.data.args, { kind: 'person' })
        : { ok: false, code: 'invalid', message: 'invalid drive request' }
      return Promise.resolve(result)
    })
    registrar.handle(DRIVE_RESOLVE_CHANNEL, (event, raw) => {
      this.requireShell(event)
      const parsed = Resolve.safeParse(raw)
      return Promise.resolve(parsed.success ? store.resolve(parsed.data) : null)
    })
  }

  registerShell(shell: ShellClient): void {
    this.shells.set(shell.id, shell)
  }

  releaseShell(shell: ShellClient): void {
    this.shells.delete(shell.id)
  }

  close(): void {
    this.shells.clear()
    this.registrar.removeHandler(DRIVE_CALL_CHANNEL)
    this.registrar.removeHandler(DRIVE_RESOLVE_CHANNEL)
  }

  private requireShell(event: ShellRequest): void {
    const shell = this.shells.get(event.sender.id)
    if (!event.isMainFrame || shell !== event.sender || shell.isGone())
      throw new Error('drive-caller-refused')
  }
}
