import { createHash, randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SqliteDatabase from 'better-sqlite3'
import { cellValue, parseCsv } from '@chorus/drive-protocol'
import type {
  DriveActor,
  DriveArgs,
  DriveEvent,
  DriveFileFull,
  DriveMethod,
  DriveValue,
  StagedBlob,
} from '@chorus/drive-protocol'
import { openDriveStore } from '../index.js'
import type { DriveStore, DriveStoreOptions } from '../index.js'
import { planSiblingOrder } from '../ordering.js'

export const PERSON: DriveActor = { kind: 'person' }
export const AGENT: DriveActor = {
  kind: 'agent',
  agentId: 'agent-one',
  conversationId: 'conversation-one',
}

export interface Fixture {
  directory: string
  store: DriveStore
  events: DriveEvent[]
  call<M extends DriveMethod>(method: M, args: DriveArgs<M>, actor?: DriveActor): DriveValue<M>
  stage(content: string | Uint8Array): StagedBlob
  sql(): SqliteDatabase.Database
  dispose(): void
}

export class RevisionConflictError extends Error {
  constructor(readonly currentFile: DriveFileFull) {
    super('stale-revision')
  }
}

export const createFixture = (options: Omit<DriveStoreOptions, 'directory'> = {}): Fixture => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-drive-store-')))
  const events: DriveEvent[] = []
  let milliseconds = Date.parse('2026-12-01T10:00:00.000Z')
  const store = openDriveStore({
    directory,
    now: options.now ?? (() => new Date(milliseconds++)),
    onEvent: (event) => {
      events.push(event)
      options.onEvent?.(event)
    },
  })
  return {
    directory,
    store,
    events,
    call: (method, args, actor = PERSON) => {
      const result = store.call(method, args, actor)
      if (!result.ok) {
        if (result.code === 'stale-revision' && result.current)
          throw new RevisionConflictError(result.current)
        throw new Error(result.message)
      }
      return result.value
    },
    stage: (content) => {
      const stagingId = randomUUID()
      const bytes = typeof content === 'string' ? Buffer.from(content) : content
      writeFileSync(join(store.stagingDirectory(), stagingId), bytes)
      return { stagingId, sizeBytes: bytes.length }
    },
    sql: () => new SqliteDatabase(join(directory, 'drive.db')),
    dispose: () => {
      store.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

let fixture: Fixture

export const resetDrive = (): Promise<void> =>
  Promise.resolve().then(() => {
    fixture = createFixture()
  })

export interface EventRecorder {
  types(): string[]
  idsOf(type: DriveEvent['type']): string[]
  count(type: DriveEvent['type']): number
  clear(): void
  stop(): void
}

export const recordEvents = (): EventRecorder => ({
  types: () => fixture.events.map((event) => event.type),
  idsOf: (type) =>
    fixture.events.filter((event) => event.type === type).map((event) => event.data.id),
  count: (type) => fixture.events.filter((event) => event.type === type).length,
  clear: () => {
    fixture.events.length = 0
  },
  stop: () => {
    fixture.dispose()
  },
})

export const opfsPaths = (): string[] => {
  const base = join(fixture.directory, 'blobs')
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(fixture.directory.length + 1))
    .sort()
}

export const blobPathFor = (content: string | Uint8Array): string => {
  const hash = createHash('sha256').update(content).digest('hex')
  return `blobs/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`
}

export const bytes = (size: number): Blob => new Blob(['x'.repeat(size)])

export const getDb = (): Promise<{
  get(kind: 'folders', id: string): Promise<{ deletedAt?: Date } | undefined>
}> =>
  Promise.resolve({
    get: (_kind: 'folders', id: string) =>
      Promise.resolve().then(() => {
        const db = fixture.sql()
        try {
          const row = db
            .prepare<[string], { deleted_at: string | null }>(
              'SELECT deleted_at FROM folders WHERE id = ?'
            )
            .get(id)
          return row
            ? row.deleted_at === null
              ? {}
              : { deletedAt: new Date(row.deleted_at) }
            : undefined
        } finally {
          db.close()
        }
      }),
  })

const callLater = <M extends DriveMethod>(method: M, args: DriveArgs<M>): Promise<DriveValue<M>> =>
  Promise.resolve().then(() => fixture.call(method, args))

export const createFolder = (
  args: DriveArgs<'createFolder'>
): Promise<DriveValue<'createFolder'>> => callLater('createFolder', args)
export const updateFolder = (
  id: string,
  patch: DriveArgs<'updateFolder'>['patch']
): Promise<DriveValue<'updateFolder'>> => callLater('updateFolder', { id, patch })
export const deleteFolder = (id: string): Promise<DriveValue<'deleteFolder'>> =>
  callLater('deleteFolder', { id })
export const restoreFolder = (id: string): Promise<DriveValue<'restoreFolder'>> =>
  callLater('restoreFolder', { id })
export const purgeFolder = (id: string): Promise<DriveValue<'purgeFolder'>> =>
  callLater('purgeFolder', { id })
export const listChildren = (folderId: string): Promise<DriveValue<'listChildren'>> =>
  callLater('listChildren', { folderId })
export const listTrash = (): Promise<DriveValue<'listTrash'>> => callLater('listTrash', {})
export const createEditableFile = (
  args: DriveArgs<'createEditableFile'>
): Promise<DriveValue<'createEditableFile'>> => callLater('createEditableFile', args)
export const getFile = (id: string): Promise<DriveValue<'getFile'>> => callLater('getFile', { id })
export const updateFile = (
  id: string,
  patch: DriveArgs<'updateFile'>['patch'],
  options: { ifMatchRevision?: number } = {}
): Promise<DriveValue<'updateFile'>> =>
  callLater('updateFile', {
    id,
    patch,
    ...(options.ifMatchRevision !== undefined
      ? { ifMatchContentRevision: options.ifMatchRevision }
      : {}),
  })
export const moveFile = (id: string, folderId: string | null): Promise<DriveValue<'moveFile'>> =>
  callLater('moveFile', { id, folderId })
export const deleteFile = (id: string): Promise<DriveValue<'deleteFile'>> =>
  callLater('deleteFile', { id })
export const restoreFile = (id: string): Promise<DriveValue<'restoreFile'>> =>
  callLater('restoreFile', { id })
export const purgeFile = (id: string): Promise<DriveValue<'purgeFile'>> =>
  callLater('purgeFile', { id })
export const search = (q: string): Promise<DriveValue<'search'>> => callLater('search', { q })
export const getDriveStats = (): Promise<DriveValue<'getDriveStats'>> =>
  callLater('getDriveStats', {})
export const recentFiles = (): Promise<DriveValue<'recentFiles'>> => callLater('recentFiles', {})
export const reorderSibling = (
  kind: 'folders' | 'files',
  parentId: string | null,
  id: string,
  targetId: string,
  position: 'before' | 'after'
): Promise<void> =>
  callLater('reorderSibling', { kind, parentId, id, targetId, position }).then(() => undefined)

export const normalizeSiblingOrder = (
  kind: 'folders' | 'files',
  parentId: string | null
): Promise<number> =>
  Promise.resolve().then(() => {
    const listing = fixture.call('listChildren', { folderId: parentId ?? 'root' })
    const rows = listing?.[kind] ?? []
    const changed = planSiblingOrder(
      rows.map((row) => ({
        nameLower: row.name.toLowerCase(),
        ...(row.order !== undefined ? { order: row.order } : {}),
      }))
    ).length
    const first = rows[0]
    const second = rows[1]
    if (first && second)
      fixture.call('reorderSibling', {
        kind,
        parentId,
        id: first.id,
        targetId: second.id,
        position: 'before',
      })
    return changed
  })

export const finalizeUpload = async (input: {
  folderId: string | null
  name: string
  mimeType: string
  blob: Blob
  sizeBytes: number
}): Promise<DriveValue<'finalizeUpload'>> => {
  const staged = fixture.stage(new Uint8Array(await input.blob.arrayBuffer()))
  return fixture.call('finalizeUpload', {
    folderId: input.folderId,
    name: input.name,
    mimeType: input.mimeType,
    staged,
  })
}

export const storeNotebookAsset = async (input: {
  notebookId: string
  blob: Blob
  sizeBytes: number
}): Promise<DriveValue<'storeNotebookAsset'>> => {
  const staged = fixture.stage(new Uint8Array(await input.blob.arrayBuffer()))
  return fixture.call('storeNotebookAsset', { notebookId: input.notebookId, staged })
}

export const resolveDownload = (
  id: string
): Promise<{
  blob: Blob
  mimeType: string
  name: string
  sizeBytes: number
} | null> =>
  Promise.resolve().then(() => {
    const result = fixture.store.resolve({ kind: 'file', id })
    return result && 'mimeType' in result
      ? {
          ...result,
          blob: new Blob([readFileSync(result.path)]),
        }
      : null
  })

export const convertFile = async (id: string): Promise<DriveFileFull | null> => {
  const existing = fixture.call('getFile', { id })
  if (!existing || existing.hasInlineContent) return existing
  const download = await resolveDownload(id)
  if (!download) throw new Error('blob missing')
  const rows = parseCsv(await download.blob.text())
  const cellData: Record<string, Record<string, { v: string | number | boolean }>> = {}
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (cell.text === '') return
      const rowData = (cellData[String(r)] ??= {})
      rowData[String(c)] = { v: cellValue(cell) }
    })
  })
  return fixture.call('adoptConvertedContent', {
    id,
    ifMatchContentRevision: existing.contentRevision ?? 1,
    inlineContent: {
      sheetOrder: ['sh-0'],
      sheets: { 'sh-0': { id: 'sh-0', name: 'Sheet1', cellData } },
    },
  })
}
