import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDriveStore, type DriveStore } from '@chorus/drive-store'
import { DriveIpc } from './drive-ipc.js'
import type { IpcRegistrar, ShellClient, ShellRequest } from './shell-client.js'

type Handler = (event: ShellRequest, raw: unknown) => Promise<unknown>
const handlers = new Map<string, Handler>()
const registrar: IpcRegistrar = {
  handle: (channel, handler) => {
    handlers.set(channel, handler)
  },
  removeHandler: (channel) => {
    handlers.delete(channel)
  },
}
const shell = (id: string): ShellClient => ({
  id,
  send: () => undefined,
  isGone: () => false,
  onGone: () => () => undefined,
})
let directory: string
let store: DriveStore
let ipc: DriveIpc
let main: ShellClient

async function invoke(
  channel: string,
  client: ShellClient,
  raw: unknown,
  isMainFrame = true
): Promise<unknown> {
  const handler = handlers.get(channel)
  if (handler === undefined) throw new Error('missing handler')
  return await handler({ sender: client, isMainFrame }, raw)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'chorus-drive-ipc-'))
  store = openDriveStore({ directory })
  main = shell('main')
  ipc = new DriveIpc(store, registrar)
  ipc.registerShell(main)
})
afterEach(() => {
  ipc.close()
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('Drive engine registrar', () => {
  it('dispatches person calls through the real store without exposing resolve on the call channel', async () => {
    const created = await invoke('drive:call', main, {
      method: 'createFolder',
      args: { parentId: null, name: 'Work' },
    })
    expect(created).toMatchObject({ ok: true, value: { name: 'Work' } })
    expect(
      await invoke('drive:call', main, { method: 'listChildren', args: { folderId: 'root' } })
    ).toMatchObject({ ok: true, value: { folders: [{ name: 'Work' }] } })
    expect(await invoke('drive:resolve', main, { kind: 'file', id: 'missing' })).toBeNull()
    expect(
      await invoke('drive:call', main, { method: 'resolve', args: { kind: 'file', id: 'missing' } })
    ).toMatchObject({ ok: false, code: 'invalid' })
  })

  it('returns invalid envelopes for unknown methods and malformed arguments', async () => {
    for (const request of [
      null,
      {},
      { method: 'unknown', args: {} },
      { method: 'createFolder', args: {} },
      { method: 'getDriveStats', args: {}, extra: true },
    ])
      expect(await invoke('drive:call', main, request)).toMatchObject({
        ok: false,
        code: 'invalid',
      })
    expect(await invoke('drive:call', main, { method: 'listAllFolders', args: {} })).toMatchObject({
      ok: true,
    })
  })

  it('rejects unregistered peers, replaced client identities and child frames for both channels', async () => {
    for (const channel of ['drive:call', 'drive:resolve']) {
      await expect(invoke(channel, shell('other'), {})).rejects.toThrow('drive-caller-refused')
      await expect(invoke(channel, shell(main.id), {})).rejects.toThrow('drive-caller-refused')
      await expect(invoke(channel, main, {}, false)).rejects.toThrow('drive-caller-refused')
    }
    ipc.releaseShell(main)
    await expect(invoke('drive:call', main, {})).rejects.toThrow('drive-caller-refused')
  })
})
