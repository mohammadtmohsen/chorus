import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type {
  BrowserWindow,
  DownloadItem,
  Event,
  IpcMainInvokeEvent,
  WebContents,
  WebContentsViewConstructorOptions,
  WindowOpenHandlerResponse,
} from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DRIVE_PARTITION } from '@chorus/drive-protocol'
import type { DriveCallRequest } from '@chorus/drive-protocol'
import { DRIVE_VIEW_ID } from '../shared/drive-ipc.js'
import type { DriveGeometry } from '../shared/drive-ipc.js'
import { DriveSurfaces } from './drive-surface.js'
import { registerShellWindow } from './shell-windows.js'

interface FakeContents extends EventEmitter {
  destroyed: boolean
  readonly mainFrame: { url: string }
  readonly loads: string[]
  readonly zooms: number[]
  readonly sent: { channel: string; payload: unknown }[]
  open: ((details: { url: string }) => WindowOpenHandlerResponse) | null
  isDestroyed(): boolean
  close(): void
}
interface FakeView {
  readonly webContents: FakeContents
  readonly options: WebContentsViewConstructorOptions
  bounds: DriveGeometry['rect']
  visible: boolean
}
interface Participant {
  readonly id: string
  readonly shown: () => boolean
  readonly view: { setVisible(visible: boolean): void }
}
type Handler = (event: IpcMainInvokeEvent, raw: unknown) => unknown

const harness = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  views: [] as FakeView[],
  participants: new Set<Participant>(),
  overlay: false,
  scale: 1,
  scaled: null as ((scale: number) => void) | null,
  external: vi.fn(),
  partition: vi.fn(),
  downloads: null as ((event: Event, item: DownloadItem, contents: WebContents) => void) | null,
  permissions: null as
    | ((contents: WebContents, permission: string, callback: (allowed: boolean) => void) => void)
    | null,
}))

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const driveSession = new Emitter()
  return {
    BrowserWindow: {},
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        harness.handlers.set(channel, handler)
      },
      removeHandler: (channel: string) => {
        harness.handlers.delete(channel)
      },
    },
    shell: {
      openExternal: (url: string) => {
        harness.external(url)
        return Promise.resolve()
      },
    },
    session: {
      fromPartition: (partition: string) => {
        harness.partition(partition)
        return Object.assign(driveSession, {
          setPermissionRequestHandler: (callback: typeof harness.permissions) => {
            harness.permissions = callback
          },
          setPermissionCheckHandler: vi.fn(),
          on: (channel: string, listener: (...args: unknown[]) => void) => {
            if (channel === 'will-download') harness.downloads = listener
            driveSession.addListener(channel, listener)
          },
        })
      },
    },
    WebContentsView: class {
      readonly options: WebContentsViewConstructorOptions
      bounds = { x: 0, y: 0, width: 0, height: 0 }
      visible = false
      readonly webContents = new (class extends Emitter {
        destroyed = false
        readonly mainFrame = { url: 'chorus-drive://app/' }
        readonly loads: string[] = []
        readonly zooms: number[] = []
        readonly sent: { channel: string; payload: unknown }[] = []
        open: ((details: { url: string }) => WindowOpenHandlerResponse) | null = null
        isDestroyed(): boolean {
          return this.destroyed
        }
        setZoomFactor(scale: number): void {
          this.zooms.push(scale)
        }
        loadURL(url: string): Promise<void> {
          this.loads.push(url)
          return Promise.resolve()
        }
        setWindowOpenHandler(
          callback: (details: { url: string }) => WindowOpenHandlerResponse
        ): void {
          this.open = callback
        }
        send(channel: string, payload: unknown): void {
          this.sent.push({ channel, payload })
        }
        close(): void {
          this.destroyed = true
          this.emit('destroyed')
        }
      })()
      constructor(options: WebContentsViewConstructorOptions) {
        this.options = options
        harness.views.push(this)
      }
      setVisible(visible: boolean): void {
        this.visible = visible
      }
      setBounds(bounds: DriveGeometry['rect']): void {
        this.bounds = bounds
      }
    },
  }
})
vi.mock('./workbench-surface.js', () => ({
  registerOverlayParticipant: (participant: Participant) => {
    harness.participants.add(participant)
    participant.view.setVisible(participant.shown() && !harness.overlay)
    return () => {
      harness.participants.delete(participant)
    }
  },
  applyParticipant: (participant: Participant) => {
    participant.view.setVisible(participant.shown() && !harness.overlay)
  },
}))
vi.mock('./scale.js', () => ({
  currentScale: () => harness.scale,
  onScaleChange: (listener: (scale: number) => void) => {
    harness.scaled = listener
  },
}))

class FakeWindow extends EventEmitter {
  destroyed = false
  visible = true
  readonly webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'file:///shell.html' },
    isDestroyed: () => false,
  })
  readonly contentView = { addChildView: vi.fn(), removeChildView: vi.fn() }
  isDestroyed(): boolean {
    return this.destroyed
  }
  isVisible(): boolean {
    return this.visible
  }
}

let directory: string
let owner: FakeWindow
let surfaces: DriveSurfaces
const call = vi.fn<(request: DriveCallRequest) => Promise<unknown>>()
const rect = { x: 10, y: 20, width: 300, height: 200 }
const contentsOf = (contents: object): WebContents => contents as WebContents

async function invoke(
  channel: string,
  sender: object,
  raw: unknown,
  frame?: object
): Promise<unknown> {
  const handler = harness.handlers.get(channel)
  if (handler === undefined) throw new Error('missing handler')
  const contents = contentsOf(sender)
  return await handler(
    { sender: contents, senderFrame: frame ?? contents.mainFrame } as IpcMainInvokeEvent,
    raw
  )
}
const geometry = (revision: number, active: boolean): Promise<unknown> =>
  invoke('drive:geometry', owner.webContents, { revision, active, rect })
const view = (): FakeView => {
  const result = harness.views.at(-1)
  if (result === undefined) throw new Error('no Drive view')
  return result
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chorus-drive-surface-'))
  harness.handlers.clear()
  harness.views.length = 0
  harness.participants.clear()
  harness.external.mockClear()
  harness.partition.mockClear()
  harness.overlay = false
  harness.scale = 1
  owner = new FakeWindow()
  registerShellWindow(owner as unknown as BrowserWindow)
  call.mockReset().mockResolvedValue({ ok: true, value: [] })
  surfaces = new DriveSurfaces({
    mainWindow: () => owner as unknown as BrowserWindow,
    preloadPath: '/preload/drive.js',
    dataDirectory: directory,
    downloadDirectory: () => '/downloads',
    call,
  })
})
afterEach(async () => {
  surfaces.close()
  await rm(directory, { recursive: true, force: true })
})

describe('Drive native surface boundary', () => {
  it('keeps inactive geometry lazy and retains one sandboxed page across hide and re-show', async () => {
    await geometry(1, false)
    expect(harness.views).toHaveLength(0)
    await geometry(2, true)
    const first = view()
    expect(harness.partition).toHaveBeenCalledWith(DRIVE_PARTITION)
    expect(first.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      preload: '/preload/drive.js',
    })
    expect(first.bounds).toEqual(rect)
    expect(first.visible).toBe(true)
    expect(first.webContents.loads).toEqual(['chorus-drive://app/'])
    expect(first.webContents.zooms).toEqual([1])
    await geometry(3, false)
    expect(first.visible).toBe(false)
    expect(first.webContents.destroyed).toBe(false)
    await geometry(4, true)
    expect(harness.views).toHaveLength(1)
    expect(view()).toBe(first)
    expect(first.visible).toBe(true)
    await geometry(3, false)
    expect(first.visible).toBe(true)
  })

  it('honors window visibility, overlay ownership and scale changes, then releases the view on close', async () => {
    harness.scale = 1.2
    await geometry(1, true)
    expect(view().webContents.zooms).toEqual([1.2])
    view().webContents.emit('did-finish-load')
    expect(view().webContents.zooms).toEqual([1.2, 1.2])
    expect([...harness.participants].map((participant) => participant.id)).toEqual([DRIVE_VIEW_ID])
    owner.visible = false
    owner.emit('hide')
    expect(view().visible).toBe(false)
    owner.visible = true
    owner.emit('show')
    expect(view().visible).toBe(true)
    harness.overlay = true
    await geometry(2, true)
    expect(view().visible).toBe(false)
    harness.overlay = false
    await geometry(3, true)
    harness.scale = 1.5
    harness.scaled?.(harness.scale)
    expect(view().bounds).toEqual({ x: 15, y: 30, width: 450, height: 300 })
    expect(view().webContents.zooms).toEqual([1.2, 1.2, 1.5])
    owner.emit('closed')
    expect(view().webContents.destroyed).toBe(true)
    expect(harness.participants.size).toBe(0)
    expect(owner.contentView.removeChildView).toHaveBeenCalledTimes(1)
  })

  it('disposes on a shell reload and accepts revisions from the next shell document', async () => {
    await geometry(30, true)
    const previous = view()
    owner.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(previous.webContents.destroyed).toBe(false)
    owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(previous.webContents.destroyed).toBe(true)
    expect(harness.participants.size).toBe(0)
    await geometry(1, false)
    expect(harness.views).toHaveLength(1)
    await geometry(2, true)
    expect(harness.views).toHaveLength(2)
    expect(view().visible).toBe(true)
  })

  it('recreates a crashed Drive page when it is shown again', async () => {
    await geometry(1, true)
    const previous = view()
    previous.webContents.emit('render-process-gone')
    expect(previous.webContents.destroyed).toBe(true)
    await geometry(2, false)
    await geometry(3, true)
    expect(harness.views).toHaveLength(2)
    expect(view().visible).toBe(true)
  })

  it('refuses shell and child-frame page calls before writes or engine dispatch', async () => {
    const request = { method: 'listAllFolders', args: {} }
    await expect(invoke('drive:call', owner.webContents, request)).rejects.toThrow(
      'drive-page-refused'
    )
    await expect(invoke('drive:stage', owner.webContents, new Uint8Array([1]))).rejects.toThrow(
      'drive-page-refused'
    )
    await geometry(1, true)
    await expect(
      invoke('drive:stage', view().webContents, new Uint8Array([1]), { url: 'chorus-drive://app/' })
    ).rejects.toThrow('drive-page-refused')
    await expect(
      invoke('drive:call', view().webContents, request, { url: 'chorus-drive://app/' })
    ).rejects.toThrow('drive-page-refused')
    expect(call).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
    expect(
      await invoke('drive:call', view().webContents, { method: 'unknown', args: {} })
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(await invoke('drive:call', view().webContents, request)).toEqual({ ok: true, value: [] })
    expect(call).toHaveBeenCalledWith(request)
    expect(harness.handlers.has('drive:resolve')).toBe(false)
  })

  it('writes authorized bytes under the same userData drive root used by the engine', async () => {
    await geometry(1, true)
    const staged = await invoke('drive:stage', view().webContents, new Uint8Array([1, 0, 255]))
    expect(staged).toMatchObject({ sizeBytes: 3 })
    if (
      typeof staged !== 'object' ||
      staged === null ||
      !('stagingId' in staged) ||
      typeof staged.stagingId !== 'string'
    )
      throw new Error('missing staging id')
    expect(
      new Uint8Array(await readFile(join(directory, 'drive', 'staging', staged.stagingId)))
    ).toEqual(new Uint8Array([1, 0, 255]))
  })

  it('accepts shell geometry only from the main shell frame and validates it before allocation', async () => {
    await expect(
      invoke('drive:geometry', owner.webContents, { revision: 1, active: true, rect }, {})
    ).rejects.toThrow('drive-shell-refused')
    const detached = new FakeWindow()
    registerShellWindow(detached as unknown as BrowserWindow)
    await expect(
      invoke('drive:geometry', detached.webContents, { revision: 1, active: true, rect })
    ).rejects.toThrow('drive-shell-refused')
    await expect(
      invoke('drive:geometry', owner.webContents, {
        revision: 1,
        active: true,
        rect: { ...rect, width: -1 },
      })
    ).rejects.toThrow()
    expect(harness.views).toHaveLength(0)
  })

  it('allows internal deep routes and rejects external navigation, frames, webviews and popups', async () => {
    await geometry(1, true)
    const contents = view().webContents
    const allowed = { preventDefault: vi.fn() }
    contents.emit('will-navigate', allowed, 'chorus-drive://app/drive/id?folder=one')
    expect(allowed.preventDefault).not.toHaveBeenCalled()
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      for (const url of [
        'https://outside.test/',
        'file:///etc/passwd',
        'chorus-drive://app:20/',
        'chorus-drive://user@app/',
      ]) {
        const denied = { url, isMainFrame: true, preventDefault: vi.fn() }
        contents.emit(event, denied, url)
        expect(denied.preventDefault).toHaveBeenCalledTimes(1)
      }
    }
    harness.external.mockClear()
    const link = { url: 'https://linked.test/', isMainFrame: true, preventDefault: vi.fn() }
    contents.emit('will-frame-navigate', link)
    contents.emit('will-navigate', link, link.url)
    expect(harness.external).toHaveBeenCalledTimes(1)
    expect(harness.external).toHaveBeenLastCalledWith('https://linked.test/')
    contents.emit('will-frame-navigate', { ...link, isMainFrame: false })
    expect(harness.external).toHaveBeenCalledTimes(1)
    const attach = { preventDefault: vi.fn() }
    contents.emit('will-attach-webview', attach)
    expect(attach.preventDefault).toHaveBeenCalledTimes(1)
    expect(contents.open?.({ url: 'https://outside.test/' })).toEqual({ action: 'deny' })
    expect(contents.open?.({ url: 'chorus-drive://app/' })).toEqual({ action: 'deny' })
    expect(harness.external).toHaveBeenCalledWith('https://outside.test/')
    expect(harness.external).not.toHaveBeenCalledWith('file:///etc/passwd')
  })

  it('sends change events only to its Drive view and uses a save dialog for its downloads', async () => {
    await geometry(1, true)
    const event = { type: 'drive.file.deleted' as const, data: { id: 'file' } }
    surfaces.changed(event)
    expect(view().webContents.sent).toEqual([{ channel: 'drive:changed', payload: event }])
    const callback = vi.fn()
    harness.permissions?.(contentsOf(view().webContents), 'camera', callback)
    expect(callback).toHaveBeenLastCalledWith(false)
    harness.permissions?.(contentsOf(view().webContents), 'clipboard-sanitized-write', callback)
    expect(callback).toHaveBeenLastCalledWith(true)
    const prevented = { preventDefault: vi.fn() }
    const setSaveDialogOptions = vi.fn()
    const item = {
      getFilename: () => 'document.pdf',
      setSaveDialogOptions,
    } as unknown as DownloadItem
    harness.downloads?.(prevented as unknown as Event, item, contentsOf(view().webContents))
    expect(setSaveDialogOptions).toHaveBeenCalledWith({ defaultPath: '/downloads/document.pdf' })
    expect(prevented.preventDefault).not.toHaveBeenCalled()
    harness.downloads?.(prevented as unknown as Event, item, contentsOf(owner.webContents))
    expect(prevented.preventDefault).toHaveBeenCalledTimes(1)
  })
})
