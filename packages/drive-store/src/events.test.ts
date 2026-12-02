import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDriveStore } from './index.js'
import { AGENT, createFixture, PERSON } from './test/harness.js'
import type { Fixture } from './test/harness.js'

let fixture: Fixture

beforeEach(() => {
  fixture = createFixture()
})
afterEach(() => {
  fixture.dispose()
})

describe('post-commit events', () => {
  it('lets an independent reader see the committed row during each event', () => {
    fixture.dispose()
    const observed: boolean[] = []
    fixture = createFixture({
      onEvent: (event) => {
        const db = fixture.sql()
        try {
          const table = event.type.startsWith('drive.folder.') ? 'folders' : 'files'
          observed.push(
            Boolean(db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(event.data.id))
          )
        } finally {
          db.close()
        }
      },
    })
    fixture.call('createFolder', { parentId: null, name: 'Folder' })
    fixture.call('createEditableFile', { folderId: null, name: 'File', kind: 'md' })
    expect(observed).toEqual([true, true])
  })

  it('does not turn an event callback failure into a rejected committed write', () => {
    fixture.dispose()
    fixture = createFixture({
      onEvent: () => {
        throw new Error('listener failed')
      },
    })
    expect(
      fixture.store.call('createFolder', { parentId: null, name: 'Committed' }, PERSON)
    ).toMatchObject({ ok: true, value: { name: 'Committed' } })
    expect(fixture.call('listAllFolders', {}).map((folder) => folder.name)).toEqual(['Committed'])
  })

  it('marks content updates separately from renaming and sibling order', () => {
    const a = fixture.call('createEditableFile', { folderId: null, name: 'A', kind: 'md' })
    const b = fixture.call('createEditableFile', { folderId: null, name: 'B', kind: 'md' })
    fixture.events.length = 0
    fixture.call('updateFile', { id: a.id, patch: { name: 'Renamed.md' } })
    fixture.call('reorderSibling', {
      kind: 'files',
      parentId: null,
      id: b.id,
      targetId: a.id,
      position: 'before',
    })
    fixture.call('updateFile', { id: a.id, patch: { inlineContent: 'content' } }, AGENT)
    const updated = fixture.events.filter((event) => event.type === 'drive.file.updated')
    expect(updated.map((event) => event.data.contentChanged)).toEqual([false, false, false, true])
    expect(
      updated.every(
        (event) =>
          event.data.name &&
          event.data.mimeType &&
          event.data.contentRevision &&
          event.data.createdAt
      )
    ).toBe(true)
  })

  it('restores whole folder objects and emits file restorations for the cascade', () => {
    const root = fixture.call('createFolder', { parentId: null, name: 'Root' })
    const child = fixture.call('createFolder', { parentId: root.id, name: 'Child' })
    const file = fixture.call('createEditableFile', {
      folderId: child.id,
      name: 'Notes',
      kind: 'md',
    })
    fixture.call('deleteFolder', { id: root.id })
    fixture.events.length = 0
    fixture.call('restoreFolder', { id: root.id })
    expect(fixture.events).toEqual([
      {
        type: 'drive.folder.created',
        data: expect.objectContaining({
          id: root.id,
          name: 'Root',
          parentId: null,
          updatedAt: expect.any(String),
        }),
      },
      {
        type: 'drive.folder.updated',
        data: expect.objectContaining({
          id: child.id,
          name: 'Child',
          parentId: root.id,
          updatedAt: expect.any(String),
        }),
      },
      {
        type: 'drive.file.created',
        data: expect.objectContaining({
          id: file.id,
          name: 'Notes.md',
          folderId: child.id,
          contentRevision: 1,
        }),
      },
    ])
  })

  it('emits nothing when an entire restore cascade rolls back on a collision', () => {
    const root = fixture.call('createFolder', { parentId: null, name: 'Root' })
    const child = fixture.call('createFolder', { parentId: root.id, name: 'Taken' })
    const file = fixture.call('createEditableFile', {
      folderId: child.id,
      name: 'Notes',
      kind: 'md',
    })
    fixture.call('deleteFolder', { id: root.id })
    fixture.call('createFolder', { parentId: null, name: 'Taken' })
    fixture.events.length = 0
    expect(fixture.store.call('restoreFolder', { id: child.id }, PERSON)).toMatchObject({
      ok: false,
      code: 'name-taken',
    })
    expect(fixture.call('getFile', { id: file.id })).toBeNull()
    expect(fixture.call('listTrash', {}).files.map((entry) => entry.id)).toEqual([file.id])
    expect(fixture.events).toEqual([])
  })

  it('restores only files bearing the exact cascade timestamp', () => {
    const root = fixture.call('createFolder', { parentId: null, name: 'Root' })
    const earlier = fixture.call('createEditableFile', {
      folderId: root.id,
      name: 'Earlier',
      kind: 'md',
    })
    const together = fixture.call('createEditableFile', {
      folderId: root.id,
      name: 'Together',
      kind: 'md',
    })
    fixture.call('deleteFile', { id: earlier.id })
    fixture.call('deleteFolder', { id: root.id })
    fixture.events.length = 0
    expect(fixture.call('restoreFolder', { id: root.id })).toMatchObject({
      restoredFolders: 1,
      restoredFiles: 1,
    })
    expect(
      fixture.events
        .filter((event) => event.type === 'drive.file.created')
        .map((event) => event.data.id)
    ).toEqual([together.id])
    expect(fixture.call('getFile', { id: earlier.id })).toBeNull()
  })

  it('distinguishes independent deletions at a fixed clock even after reopening', () => {
    fixture.dispose()
    const now = (): Date => new Date('2026-12-01T00:00:00.000Z')
    fixture = createFixture({ now })
    const root = fixture.call('createFolder', { parentId: null, name: 'Root' })
    const child = fixture.call('createFolder', { parentId: root.id, name: 'Independent' })
    const earlier = fixture.call('createEditableFile', {
      folderId: root.id,
      name: 'Independent',
      kind: 'md',
    })
    const together = fixture.call('createEditableFile', {
      folderId: root.id,
      name: 'Together',
      kind: 'md',
    })
    fixture.call('deleteFolder', { id: child.id })
    fixture.call('deleteFile', { id: earlier.id })
    fixture.store.close()
    const reopened = openDriveStore({ directory: fixture.directory, now })
    try {
      expect(reopened.call('deleteFolder', { id: root.id }, PERSON)).toMatchObject({
        ok: true,
        value: { deletedFolders: 1, deletedFiles: 1 },
      })
      expect(reopened.call('restoreFolder', { id: root.id }, PERSON)).toMatchObject({
        ok: true,
        value: { restoredFolders: 1, restoredFiles: 1 },
      })
      expect(reopened.call('getFile', { id: together.id }, PERSON)).toMatchObject({
        ok: true,
        value: { id: together.id },
      })
      expect(reopened.call('getFile', { id: earlier.id }, PERSON)).toEqual({
        ok: true,
        value: null,
      })
      expect(reopened.call('listTrash', {}, PERSON)).toMatchObject({
        ok: true,
        value: { folders: [{ id: child.id }], files: [{ id: earlier.id }] },
      })
    } finally {
      reopened.close()
    }
  })
})
