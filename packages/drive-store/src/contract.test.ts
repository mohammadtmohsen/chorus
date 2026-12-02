import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DRIVE_METHODS } from '@chorus/drive-protocol'
import type { DriveActor, DriveMethod, DriveResolveRequest } from '@chorus/drive-protocol'
import { openDriveStore } from './index.js'
import { createFixture, PERSON } from './test/harness.js'
import type { Fixture } from './test/harness.js'

let fixture: Fixture

beforeEach(() => {
  fixture = createFixture()
})
afterEach(() => {
  fixture.dispose()
})

describe('openDriveStore', () => {
  it('starts empty and preserves folders, content and projections across reopening', () => {
    expect(fixture.call('getDriveStats', {})).toEqual({
      totalFiles: 0,
      totalFolders: 0,
      totalSizeBytes: 0,
    })
    const folder = fixture.call('createFolder', { parentId: null, name: 'Docs' })
    const file = fixture.call('createEditableFile', {
      folderId: folder.id,
      name: 'Notes',
      kind: 'md',
    })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'persistent café' } })
    fixture.store.close()
    const reopened = openDriveStore({ directory: fixture.directory })
    try {
      expect(reopened.call('getFile', { id: file.id }, PERSON)).toMatchObject({
        ok: true,
        value: { inlineContent: 'persistent café', contentRevision: 2, sizeBytes: 16 },
      })
      expect(reopened.call('search', { q: 'café' }, PERSON)).toMatchObject({
        ok: true,
        value: { files: [{ id: file.id }] },
      })
    } finally {
      reopened.close()
    }
  })

  it('records schema version and non-partial name indexes', () => {
    const db = fixture.sql()
    try {
      expect(db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version')).toEqual({
        value: '2',
      })
      const indexes = db
        .prepare<[], { sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name IN ('folders_unique_name', 'files_unique_name')"
        )
        .all()
      expect(indexes).toHaveLength(2)
      expect(indexes.every((row) => !/where/i.test(row.sql))).toBe(true)
    } finally {
      db.close()
    }
  })

  it('closes idempotently and returns an envelope after close', () => {
    fixture.store.close()
    expect(() => {
      fixture.store.close()
    }).not.toThrow()
    expect(fixture.store.call('listTrash', {}, PERSON)).toMatchObject({
      ok: false,
      code: 'internal',
    })
    expect(fixture.store.resolve({ kind: 'file', id: 'a'.repeat(24) })).toBeNull()
  })
})

describe('call validation', () => {
  it.each(['unknown', '__proto__', 'constructor', 'toString', '', null, undefined, 123])(
    'rejects runtime method %o',
    (method) => {
      expect(fixture.store.call(method as DriveMethod, {}, PERSON)).toMatchObject({
        ok: false,
        code: 'invalid',
      })
    }
  )

  it.each(DRIVE_METHODS)('requires an object for %s', (method) => {
    expect(fixture.store.call(method, null, PERSON)).toMatchObject({ ok: false, code: 'invalid' })
  })

  const invalidArguments: [DriveMethod, unknown][] = [
    ['listAllFolders', { extra: true }],
    ['listChildren', { folderId: '../etc/passwd' }],
    ['listChildren', { folderId: 'root', withCounts: 'yes' }],
    ['getFile', { id: 'bad' }],
    ['createFolder', { parentId: 1, name: 'A' }],
    ['createFolder', { parentId: null, name: 'a\0b' }],
    ['updateFolder', { id: 'a'.repeat(24), patch: {} }],
    ['updateFolder', { id: 'a'.repeat(24), patch: { access: 'private' } }],
    ['createEditableFile', { folderId: null, name: 'A', kind: '__proto__' }],
    ['updateFile', { id: 'a'.repeat(24), patch: {} }],
    ['updateFile', { id: 'a'.repeat(24), patch: { name: 'A' }, ifMatchContentRevision: 0 }],
    ['restoreFileVersion', { id: 'a'.repeat(24), contentRevision: 1 }],
    ['adoptConvertedContent', { id: 'a'.repeat(24), inlineContent: 'missing revision' }],
    [
      'adoptConvertedContent',
      { id: 'a'.repeat(24), inlineContent: 'bad revision', ifMatchContentRevision: 0 },
    ],
    [
      'reorderSibling',
      {
        kind: 'other',
        parentId: null,
        id: 'a'.repeat(24),
        targetId: 'b'.repeat(24),
        position: 'before',
      },
    ],
    [
      'reorderSibling',
      {
        kind: 'files',
        parentId: null,
        id: 'a'.repeat(24),
        targetId: 'b'.repeat(24),
        position: 'middle',
      },
    ],
    ['recentFiles', { limit: NaN }],
    ['search', { q: 'a', limit: Infinity }],
    ['search', { q: [] }],
    [
      'finalizeUpload',
      {
        folderId: null,
        name: 'A',
        mimeType: 'x\r\ny',
        staged: { stagingId: 'a'.repeat(24), sizeBytes: 1 },
      },
    ],
    [
      'storeNotebookAsset',
      { notebookId: 'a'.repeat(24), staged: { stagingId: '../outside', sizeBytes: 1 } },
    ],
    [
      'storeNotebookAsset',
      {
        notebookId: 'a'.repeat(24),
        staged: { stagingId: '00000000-0000-0000-0000-000000000000', sizeBytes: -1 },
      },
    ],
  ]

  it.each(invalidArguments)('rejects malformed %s arguments', (method, args) => {
    expect(fixture.store.call(method, args, PERSON)).toMatchObject({ ok: false, code: 'invalid' })
    expect(fixture.events).toEqual([])
  })

  it.each([
    null,
    {},
    [],
    { kind: 'robot' },
    { kind: 'person', agentId: 'extra' },
    { kind: 'agent', agentId: '', conversationId: null },
    { kind: 'agent', agentId: 'A' },
    { kind: 'agent', agentId: 'A', conversationId: 1 },
  ])('rejects actor %o', (actor) => {
    expect(
      fixture.store.call('createFolder', { parentId: null, name: 'X' }, actor as DriveActor)
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(fixture.call('getDriveStats', {}).totalFolders).toBe(0)
  })

  it('rejects non-JSON content without throwing or changing the file', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Data', kind: 'json' })
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    for (const value of [
      cyclic,
      1n,
      NaN,
      () => undefined,
      new Date(),
      { value: undefined },
      { value: Symbol('x') },
    ]) {
      expect(
        fixture.store.call('updateFile', { id: file.id, patch: { inlineContent: value } }, PERSON)
      ).toMatchObject({ ok: false, code: 'invalid' })
    }
    expect(fixture.call('getFile', { id: file.id })).toMatchObject({
      inlineContent: {},
      contentRevision: 1,
    })
  })

  it('contains exceptional input in the envelope', () => {
    const args = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('invalid proxy')
        },
      }
    )
    expect(() => fixture.store.call('listTrash', args, PERSON)).not.toThrow()
    expect(fixture.store.resolve({ kind: 'unknown' } as unknown as DriveResolveRequest)).toBeNull()
  })

  it('returns domain errors for collisions, cycles and absent parents', () => {
    const a = fixture.call('createFolder', { parentId: null, name: 'A' })
    expect(fixture.store.call('createFolder', { parentId: null, name: 'a' }, PERSON)).toMatchObject(
      { ok: false, code: 'name-taken' }
    )
    expect(
      fixture.store.call('updateFolder', { id: a.id, patch: { parentId: a.id } }, PERSON)
    ).toMatchObject({ ok: false, code: 'cycle' })
    expect(
      fixture.store.call('createFolder', { parentId: 'b'.repeat(24), name: 'B' }, PERSON)
    ).toMatchObject({ ok: false, code: 'parent-missing' })
  })
})

describe('trash boundaries', () => {
  it('keeps trashed folders out of the normal tree and refuses writes into them', () => {
    const parent = fixture.call('createFolder', { parentId: null, name: 'Gone' })
    const live = fixture.call('createFolder', { parentId: null, name: 'Live' })
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('deleteFolder', { id: parent.id })
    expect(fixture.call('listAllFolders', {}).map((folder) => folder.id)).toEqual([live.id])
    expect(fixture.call('listChildren', { folderId: parent.id })).toBeNull()
    expect(
      fixture.store.call('createFolder', { parentId: parent.id, name: 'Child' }, PERSON)
    ).toMatchObject({ ok: false, code: 'parent-missing' })
    expect(
      fixture.store.call(
        'createEditableFile',
        { folderId: parent.id, name: 'Hidden', kind: 'md' },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'parent-missing' })
    expect(
      fixture.store.call('updateFolder', { id: live.id, patch: { parentId: parent.id } }, PERSON)
    ).toMatchObject({ ok: false, code: 'parent-missing' })
    expect(
      fixture.store.call('moveFile', { id: file.id, folderId: parent.id }, PERSON)
    ).toMatchObject({ ok: false, code: 'parent-missing' })
    expect(fixture.call('updateFolder', { id: parent.id, patch: { name: 'Hidden' } })).toBeNull()
    expect(fixture.call('listTrash', {}).folders.map((folder) => folder.id)).toEqual([parent.id])
  })

  it('includes only live immediate children in childCount and preserves breadcrumbs', () => {
    const parent = fixture.call('createFolder', { parentId: null, name: 'Parent' })
    const child = fixture.call('createFolder', { parentId: parent.id, name: 'Child' })
    fixture.call('createFolder', { parentId: child.id, name: 'Grandchild' })
    const file = fixture.call('createEditableFile', {
      folderId: child.id,
      name: 'Gone',
      kind: 'md',
    })
    fixture.call('deleteFile', { id: file.id })
    expect(
      fixture.call('listChildren', { folderId: parent.id, withCounts: true })?.folders
    ).toMatchObject([{ id: child.id, childCount: 1 }])
    expect(
      fixture.call('listChildren', { folderId: child.id })?.breadcrumb.map((folder) => folder.id)
    ).toEqual(['root', parent.id, child.id])
  })

  it('reserves trashed folder names and rolls back a restore-to-root collision', () => {
    const parent = fixture.call('createFolder', { parentId: null, name: 'Parent' })
    const child = fixture.call('createFolder', { parentId: parent.id, name: 'Taken' })
    fixture.call('createFolder', { parentId: null, name: 'Taken' })
    fixture.call('deleteFolder', { id: parent.id })
    fixture.events.length = 0
    expect(
      fixture.store.call('createFolder', { parentId: null, name: 'Parent' }, PERSON)
    ).toMatchObject({ ok: false, code: 'name-taken' })
    expect(fixture.store.call('restoreFolder', { id: child.id }, PERSON)).toMatchObject({
      ok: false,
      code: 'name-taken',
    })
    expect(fixture.events).toEqual([])
    expect(fixture.call('listTrash', {}).folders).toHaveLength(2)
  })
})
