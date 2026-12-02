import { contextBridge, ipcRenderer } from 'electron'
import type {
  ChorusDriveBridge,
  DriveArgs,
  DriveEvent,
  DriveMethod,
  DriveResult,
  StagedBlob,
} from '@chorus/drive-protocol'

declare const window: { addEventListener(type: 'unload', listener: () => void): void }

const subscriptions = new Set<() => void>()

const bridge: ChorusDriveBridge = {
  call: async <M extends DriveMethod>(method: M, args: DriveArgs<M>): Promise<DriveResult<M>> =>
    ipcRenderer.invoke('drive:call', { method, args }) as Promise<DriveResult<M>>,
  stage: async (bytes): Promise<StagedBlob> =>
    ipcRenderer.invoke('drive:stage', bytes) as Promise<StagedBlob>,
  onChanged: (listener) => {
    const wrapped = (_event: unknown, event: DriveEvent): void => {
      listener(event)
    }
    ipcRenderer.on('drive:changed', wrapped)
    const stop = (): void => {
      ipcRenderer.removeListener('drive:changed', wrapped)
      subscriptions.delete(stop)
    }
    subscriptions.add(stop)
    return stop
  },
}

contextBridge.exposeInMainWorld('chorusDrive', bridge)
window.addEventListener('unload', () => {
  for (const stop of [...subscriptions]) stop()
})
