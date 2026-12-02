import { join } from 'node:path'
import { ipcMain, session, shell, WebContentsView } from 'electron'
import type {
  BrowserWindow,
  DownloadItem,
  Event,
  IpcMainInvokeEvent,
  Session,
  WebContents,
} from 'electron'
import {
  DRIVE_CALL_CHANNEL,
  DRIVE_CHANGED_CHANNEL,
  DRIVE_ORIGIN,
  DRIVE_PARTITION,
  DRIVE_STAGE_CHANNEL,
  isDriveMethod,
} from '@chorus/drive-protocol'
import type { DriveCallRequest, DriveEvent } from '@chorus/drive-protocol'
import { DRIVE_GEOMETRY_CHANNEL, DRIVE_VIEW_ID, DriveGeometry } from '../shared/drive-ipc.js'
import { isSafeHref } from '../shared/markdown.js'
import { safeDownloadName } from './browser-downloads.js'
import { drivePath } from './drive-scheme.js'
import { stageDriveBytes } from './drive-staging.js'
import { currentScale, onScaleChange } from './scale.js'
import { isShellSender } from './shell-windows.js'
import { applyParticipant, registerOverlayParticipant } from './workbench-surface.js'
import type { OverlayParticipant } from './workbench-surface.js'

interface DriveSurfaceDeps {
  readonly mainWindow: () => BrowserWindow | null
  readonly preloadPath: string
  readonly dataDirectory: string
  readonly downloadDirectory: () => string
  readonly call: (request: DriveCallRequest) => Promise<unknown>
}

interface DriveRecord {
  readonly window: BrowserWindow
  readonly hidden: () => void
  readonly shown: () => void
  readonly disposed: () => void
  readonly navigated: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void
  revision: number
  active: boolean
  rect: DriveGeometry['rect']
  view: WebContentsView | null
  participant: OverlayParticipant | null
  unregister: (() => void) | null
}

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write'])

export class DriveSurfaces {
  private readonly records = new Map<BrowserWindow, DriveRecord>()
  readonly session: Session
  private closed = false

  constructor(private readonly deps: DriveSurfaceDeps) {
    this.session = session.fromPartition(DRIVE_PARTITION)
    this.session.setPermissionRequestHandler((contents, permission, callback) => {
      callback(this.recordFor(contents) !== null && ALLOWED_PERMISSIONS.has(permission))
    })
    this.session.setPermissionCheckHandler(
      (contents, permission) =>
        contents !== null &&
        this.recordFor(contents) !== null &&
        ALLOWED_PERMISSIONS.has(permission)
    )
    this.session.on('will-download', this.download)
    ipcMain.handle(DRIVE_GEOMETRY_CHANNEL, (event, raw: unknown) => {
      const owner = this.requireOwner(event)
      const request = DriveGeometry.parse(raw)
      this.geometry(owner, request)
      return { ok: true }
    })
    ipcMain.handle(DRIVE_CALL_CHANNEL, (event, raw: unknown) => {
      this.requirePage(event)
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !('method' in raw) ||
        !isDriveMethod(raw.method) ||
        !('args' in raw) ||
        Object.keys(raw).length !== 2
      )
        return { ok: false, code: 'invalid', message: 'invalid drive request' }
      return this.deps.call({ method: raw.method, args: raw.args })
    })
    ipcMain.handle(DRIVE_STAGE_CHANNEL, (event, raw: unknown) => {
      this.requirePage(event)
      return stageDriveBytes(join(this.deps.dataDirectory, 'drive', 'staging'), raw)
    })
    onScaleChange((scale) => {
      for (const record of this.records.values()) {
        const contents = record.view?.webContents
        if (contents !== undefined && !contents.isDestroyed()) contents.setZoomFactor(scale)
        this.place(record)
      }
    })
  }

  changed(event: DriveEvent): void {
    for (const record of this.records.values()) {
      const contents = record.view?.webContents
      if (contents !== undefined && !contents.isDestroyed())
        contents.send(DRIVE_CHANGED_CHANNEL, event)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const record of [...this.records.values()]) this.dispose(record)
    this.session.removeListener('will-download', this.download)
    for (const channel of [DRIVE_CALL_CHANNEL, DRIVE_STAGE_CHANNEL, DRIVE_GEOMETRY_CHANNEL])
      ipcMain.removeHandler(channel)
  }

  private requireOwner(event: IpcMainInvokeEvent): BrowserWindow {
    const owner = this.deps.mainWindow()
    if (
      this.closed ||
      owner === null ||
      owner.isDestroyed() ||
      owner.webContents !== event.sender ||
      !isShellSender(event)
    )
      throw new Error('drive-shell-refused')
    return owner
  }

  private requirePage(event: IpcMainInvokeEvent): void {
    const record = this.recordFor(event.sender)
    if (
      this.closed ||
      record?.window !== this.deps.mainWindow() ||
      event.senderFrame === null ||
      event.senderFrame !== event.sender.mainFrame ||
      drivePath(event.senderFrame.url) === null
    )
      throw new Error('drive-page-refused')
  }

  private recordFor(contents: WebContents): DriveRecord | null {
    if (contents.isDestroyed()) return null
    for (const record of this.records.values())
      if (!record.window.isDestroyed() && record.view?.webContents === contents) return record
    return null
  }

  private geometry(window: BrowserWindow, request: DriveGeometry): void {
    let record = this.records.get(window)
    if (record === undefined) {
      const refresh = (): void => {
        const current = this.records.get(window)
        if (current !== undefined) this.apply(current)
      }
      const disposed = (): void => {
        const current = this.records.get(window)
        if (current !== undefined) this.dispose(current)
      }
      const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
        if (details.isMainFrame && !details.isSameDocument) disposed()
      }
      record = {
        window,
        hidden: refresh,
        shown: refresh,
        disposed,
        navigated,
        revision: -1,
        active: false,
        rect: request.rect,
        view: null,
        participant: null,
        unregister: null,
      }
      this.records.set(window, record)
      window.on('hide', record.hidden)
      window.on('show', record.shown)
      window.once('closed', disposed)
      window.webContents.once('destroyed', disposed)
      window.webContents.on('did-start-navigation', navigated)
    }
    if (request.revision <= record.revision) return
    record.revision = request.revision
    record.active = request.active
    record.rect = request.rect
    if (request.active && request.rect.width > 0 && request.rect.height > 0 && record.view === null)
      this.create(record)
    this.place(record)
    this.apply(record)
  }

  private create(record: DriveRecord): void {
    const view = new WebContentsView({
      webPreferences: {
        session: this.session,
        preload: this.deps.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
      },
    })
    record.view = view
    view.setVisible(false)
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    record.window.contentView.addChildView(view)
    const contents = view.webContents
    contents.setZoomFactor(currentScale())
    contents.on('did-finish-load', () => {
      contents.setZoomFactor(currentScale())
    })
    contents.on('will-navigate', (event, url) => {
      if (drivePath(url) !== null) return
      event.preventDefault()
    })
    contents.on('will-redirect', (details) => {
      if (drivePath(details.url) === null) details.preventDefault()
    })
    contents.on('will-frame-navigate', (details) => {
      if (drivePath(details.url) !== null) return
      details.preventDefault()
      if (details.isMainFrame) this.external(details.url)
    })
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => {
      this.external(url)
      return { action: 'deny' }
    })
    const participant: OverlayParticipant = {
      id: DRIVE_VIEW_ID,
      owner: record.window.webContents,
      view,
      shown: () =>
        record.view === view &&
        record.active &&
        record.window.isVisible() &&
        record.rect.width > 0 &&
        record.rect.height > 0,
    }
    record.participant = participant
    record.unregister = registerOverlayParticipant(participant)
    contents.on('render-process-gone', () => {
      if (record.view === view) this.releaseView(record)
    })
    contents.once('destroyed', () => {
      if (record.view === view) this.releaseView(record)
    })
    void contents.loadURL(`${DRIVE_ORIGIN}/`).catch(() => undefined)
  }

  private external(url: string): void {
    if (/^https?:\/\//i.test(url) && isSafeHref(url))
      void shell.openExternal(url).catch(() => undefined)
  }

  private place(record: DriveRecord): void {
    if (record.view === null || record.view.webContents.isDestroyed()) return
    const scale = currentScale()
    record.view.setBounds({
      x: Math.round(record.rect.x * scale),
      y: Math.round(record.rect.y * scale),
      width: Math.round(record.rect.width * scale),
      height: Math.round(record.rect.height * scale),
    })
  }

  private apply(record: DriveRecord): void {
    if (record.participant !== null) applyParticipant(record.participant)
  }

  private releaseView(record: DriveRecord): void {
    const view = record.view
    record.view = null
    record.participant = null
    record.unregister?.()
    record.unregister = null
    if (view === null) return
    if (!record.window.isDestroyed()) record.window.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  private dispose(record: DriveRecord): void {
    this.records.delete(record.window)
    record.window.removeListener('hide', record.hidden)
    record.window.removeListener('show', record.shown)
    record.window.removeListener('closed', record.disposed)
    record.window.webContents.removeListener('destroyed', record.disposed)
    record.window.webContents.removeListener('did-start-navigation', record.navigated)
    this.releaseView(record)
  }

  private readonly download = (event: Event, item: DownloadItem, contents: WebContents): void => {
    if (this.closed || this.recordFor(contents) === null) {
      event.preventDefault()
      return
    }
    item.setSaveDialogOptions({
      defaultPath: join(
        this.deps.downloadDirectory(),
        safeDownloadName(item.getFilename(), process.platform)
      ),
    })
  }
}
