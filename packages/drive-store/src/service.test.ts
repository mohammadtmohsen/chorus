import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  RevisionConflictError,
  convertFile,
  createEditableFile,
  createFolder,
  deleteFile,
  deleteFolder,
  finalizeUpload,
  getDb,
  getDriveStats,
  getFile,
  listChildren,
  listTrash,
  moveFile,
  normalizeSiblingOrder,
  reorderSibling,
  purgeFile,
  purgeFolder,
  recentFiles,
  resolveDownload,
  restoreFile,
  restoreFolder,
  search,
  storeNotebookAsset,
  updateFile,
  updateFolder,
} from './test/harness.js'
import { planReorder, planSiblingOrder } from './ordering.js'
import { blobPathFor, bytes, recordEvents, resetDrive, type EventRecorder } from './test/harness.js'
import { opfsPaths } from './test/harness.js'

let events: EventRecorder

beforeEach(async () => {
  await resetDrive()
  events = recordEvents()
})

afterEach(() => {
  events.stop()
})

const tick = (ms = 5): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

const namesIn = async (folderId: string): Promise<string[]> => {
  const res = await listChildren(folderId)
  return [...(res?.folders.map((f) => f.name) ?? []), ...(res?.files.map((f) => f.name) ?? [])]
}

describe('createFolder', () => {
  it('creates at the root and emits a created event', async () => {
    const folder = await createFolder({ parentId: null, name: 'Docs' })
    expect(folder.name).toBe('Docs')
    expect(folder.parentId).toBeNull()
    expect(await namesIn('root')).toEqual(['Docs'])
    expect(events.types()).toEqual(['drive.folder.created'])
    expect(events.idsOf('drive.folder.created')).toEqual([folder.id])
  })

  it('nests under an existing parent', async () => {
    const parent = await createFolder({ parentId: null, name: 'Docs' })
    const child = await createFolder({ parentId: parent.id, name: 'Invoices' })
    expect(child.parentId).toBe(parent.id)
    expect(await namesIn(parent.id)).toEqual(['Invoices'])
    expect(await namesIn('root')).toEqual(['Docs'])
  })

  it('treats null, empty string and "root" as the root', async () => {
    await createFolder({ parentId: null, name: 'A' })
    await createFolder({ parentId: '', name: 'B' })
    await createFolder({ parentId: 'root', name: 'C' })
    expect(await namesIn('root')).toEqual(['A', 'B', 'C'])
  })

  it('rejects a duplicate name case-insensitively', async () => {
    await createFolder({ parentId: null, name: 'Docs' })
    await expect(createFolder({ parentId: null, name: 'DOCS' })).rejects.toThrow(
      'a folder with this name already exists here'
    )
    expect(events.count('drive.folder.created')).toBe(1)
  })

  it('allows the same name in different parents', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: null, name: 'B' })
    await createFolder({ parentId: a.id, name: 'Shared' })
    await expect(createFolder({ parentId: b.id, name: 'Shared' })).resolves.toMatchObject({
      name: 'Shared',
    })
  })

  it('rejects an unknown or malformed parent', async () => {
    await expect(createFolder({ parentId: 'a'.repeat(24), name: 'X' })).rejects.toThrow(
      'parent folder not found'
    )
    await expect(createFolder({ parentId: 'nope', name: 'X' })).rejects.toThrow('invalid folder id')
  })

  it.each([
    ['  Spaced   Out  ', 'Spaced Out'],
    ['a/b\\c', 'a_b_c'],
  ])('sanitizes %o to %o', async (input, expected) => {
    const f = await createFolder({ parentId: null, name: input })
    expect(f.name).toBe(expected)
  })

  it.each([[''], ['   '], ['.'], ['..'], ['x'.repeat(256)]])(
    'rejects the name %o',
    async (name) => {
      await expect(createFolder({ parentId: null, name })).rejects.toThrow()
    }
  )
})

describe('updateFolder', () => {
  it('renames and emits an updated event', async () => {
    const f = await createFolder({ parentId: null, name: 'Old' })
    events.clear()
    const next = await updateFolder(f.id, { name: 'New' })
    expect(next?.name).toBe('New')
    expect(await namesIn('root')).toEqual(['New'])
    expect(events.types()).toEqual(['drive.folder.updated'])
  })

  it('moves into another folder', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: null, name: 'B' })
    await updateFolder(b.id, { parentId: a.id })
    expect(await namesIn('root')).toEqual(['A'])
    expect(await namesIn(a.id)).toEqual(['B'])
  })

  it('moves back to the root', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    const moved = await updateFolder(b.id, { parentId: null })
    expect(moved?.parentId).toBeNull()
    expect(await namesIn('root')).toEqual(['A', 'B'])
  })

  it('refuses to move a folder into itself', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await expect(updateFolder(a.id, { parentId: a.id })).rejects.toThrow(
      'cannot move a folder into itself'
    )
  })

  it('refuses to move a folder into its own descendant', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    const c = await createFolder({ parentId: b.id, name: 'C' })
    await expect(updateFolder(a.id, { parentId: c.id })).rejects.toThrow(
      'move would create a folder cycle'
    )
    expect(await namesIn('root')).toEqual(['A'])
    expect(await namesIn(a.id)).toEqual(['B'])
  })

  it('rejects a rename that collides in the same parent', async () => {
    await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: null, name: 'B' })
    await expect(updateFolder(b.id, { name: 'a' })).rejects.toThrow(
      'a folder with this name already exists here'
    )
  })

  it('rejects an unknown destination parent', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await expect(updateFolder(a.id, { parentId: 'b'.repeat(24) })).rejects.toThrow(
      'parent folder not found'
    )
  })

  it('returns null for an unknown id and throws for an empty patch', async () => {
    expect(await updateFolder('c'.repeat(24), { name: 'X' })).toBeNull()
    const a = await createFolder({ parentId: null, name: 'A' })
    await expect(updateFolder(a.id, {})).rejects.toThrow('at least one field must be set')
  })
})

describe('deleteFolder', () => {
  it('cascades a soft-delete over the whole subtree', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await createEditableFile({ folderId: a.id, name: 'top', kind: 'md' })
    await createEditableFile({ folderId: b.id, name: 'deep', kind: 'md' })
    events.clear()

    const res = await deleteFolder(a.id)
    expect(res).toEqual({ deletedFolders: 2, deletedFiles: 2 })

    expect(await namesIn('root')).toEqual([])
    const trash = await listTrash()
    expect(trash.folders.map((f) => f.name).sort()).toEqual(['A', 'B'])
    expect(trash.files.map((f) => f.name).sort()).toEqual(['deep.md', 'top.md'])

    expect(events.count('drive.folder.deleted')).toBe(2)
    expect(events.count('drive.file.deleted')).toBe(2)
  })

  it('stamps the whole cascade with one identical timestamp', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await deleteFolder(a.id)
    const db = await getDb()
    const [da, dbb] = await Promise.all([db.get('folders', a.id), db.get('folders', b.id)])
    expect(da?.deletedAt?.getTime()).toBe(dbb?.deletedAt?.getTime())
  })

  it('leaves the file blob in place — a soft delete is recoverable', async () => {
    const f = await finalizeUpload({
      folderId: null,
      name: 'keep.bin',
      mimeType: 'application/octet-stream',
      blob: bytes(10),
      sizeBytes: 10,
    })
    const before = opfsPaths()
    expect(before).toHaveLength(1)
    await deleteFile(f.id)
    expect(opfsPaths()).toEqual(before)
  })

  it('returns null for an already-trashed or unknown folder', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await deleteFolder(a.id)
    expect(await deleteFolder(a.id)).toBeNull()
    expect(await deleteFolder('d'.repeat(24))).toBeNull()
    await expect(deleteFolder('nope')).rejects.toThrow('invalid id')
  })
})

describe('restoreFolder', () => {
  it('restores the cascade it was deleted with', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await createEditableFile({ folderId: b.id, name: 'deep', kind: 'md' })
    await deleteFolder(a.id)

    const res = await restoreFolder(a.id)
    expect(res).toMatchObject({ restoredFolders: 2, restoredFiles: 1, movedToRoot: false })
    expect(await namesIn('root')).toEqual(['A'])
    expect(await namesIn(b.id)).toEqual(['deep.md'])
    expect(await listTrash()).toEqual({ folders: [], files: [] })
  })

  it('leaves an earlier independent deletion in the trash', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await deleteFolder(b.id)
    await tick()
    await deleteFolder(a.id)

    const res = await restoreFolder(a.id)
    expect(res?.restoredFolders).toBe(1)
    expect(await namesIn('root')).toEqual(['A'])
    expect(await namesIn(a.id)).toEqual([])
    expect((await listTrash()).folders.map((f) => f.name)).toEqual(['B'])
  })

  it('moves a restored folder to the root when its parent is still trashed', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await deleteFolder(a.id)

    const res = await restoreFolder(b.id)
    expect(res?.movedToRoot).toBe(true)
    expect(res?.folder.parentId).toBeNull()
    expect(await namesIn('root')).toEqual(['B'])
    expect((await listTrash()).folders.map((f) => f.name)).toEqual(['A'])
  })

  it('returns null for a folder that is not trashed', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    expect(await restoreFolder(a.id)).toBeNull()
    expect(await restoreFolder('e'.repeat(24))).toBeNull()
  })
})

describe('purgeFolder', () => {
  it('hard-deletes the subtree and unlinks every nested blob', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: a.id, name: 'B' })
    await finalizeUpload({
      folderId: b.id,
      name: 'deep.bin',
      mimeType: 'application/octet-stream',
      blob: bytes(8),
      sizeBytes: 8,
    })
    await deleteFolder(a.id)
    expect(opfsPaths()).toHaveLength(1)

    const res = await purgeFolder(a.id)
    expect(res).toEqual({ deletedFolders: 2, deletedFiles: 1 })
    expect(await listTrash()).toEqual({ folders: [], files: [] })
    expect(opfsPaths()).toEqual([])
    expect(b.id).toBeTruthy()
  })

  it('refuses to purge a folder that is not trashed', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    expect(await purgeFolder(a.id)).toBeNull()
    expect(await namesIn('root')).toEqual(['A'])
  })
})

describe('listTrash', () => {
  it('returns only trashed rows, most-recently-deleted first', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const b = await createFolder({ parentId: null, name: 'B' })
    await createFolder({ parentId: null, name: 'Live' })
    await deleteFolder(a.id)
    await tick()
    await deleteFolder(b.id)

    const trash = await listTrash()
    expect(trash.folders.map((f) => f.name)).toEqual(['B', 'A'])
  })
})

describe('createEditableFile', () => {
  it.each([
    ['word' as const, 'Untitled.docx'],
    ['md' as const, 'Untitled.md'],
    ['json' as const, 'Untitled.json'],
    ['excel' as const, 'Untitled.xlsx'],
    ['diagram' as const, 'Untitled.excalidraw'],
    ['notebook' as const, 'Untitled'],
  ])('creates a %s as %s with seeded content', async (kind, expected) => {
    const file = await createEditableFile({ folderId: null, name: 'Untitled', kind })
    expect(file.name).toBe(expected)
    expect(file.revision).toBe(1)
    expect(file.inlineContent).toBeDefined()
    expect(events.idsOf('drive.file.created')).toEqual([file.id])
  })

  it('appends the uniqueness suffix before the extension, not after', async () => {
    const a = await createEditableFile({ folderId: null, name: 'Untitled', kind: 'word' })
    const b = await createEditableFile({ folderId: null, name: 'Untitled', kind: 'word' })
    const c = await createEditableFile({ folderId: null, name: 'Untitled', kind: 'word' })
    expect([a.name, b.name, c.name]).toEqual([
      'Untitled.docx',
      'Untitled (1).docx',
      'Untitled (2).docx',
    ])
  })

  it('does not double the extension when the caller already supplied it', async () => {
    const f = await createEditableFile({
      folderId: null,
      name: 'Report.docx',
      kind: 'word',
    })
    expect(f.name).toBe('Report.docx')
  })

  it('rejects an unknown parent folder', async () => {
    await expect(
      createEditableFile({ folderId: 'f'.repeat(24), name: 'X', kind: 'md' })
    ).rejects.toThrow('parent folder not found')
  })
})

describe('finalizeUpload', () => {
  it('stores bytes under the 2+2 sharded key and returns a readable file', async () => {
    const f = await finalizeUpload({
      folderId: null,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      blob: bytes(12),
      sizeBytes: 12,
    })
    expect(f.surface).toBe('pdf')
    expect(opfsPaths()).toEqual([blobPathFor('x'.repeat(12))])

    const dl = await resolveDownload(f.id)
    expect(dl?.mimeType).toBe('application/pdf')
    expect(dl?.name).toBe('report.pdf')
    expect(await dl?.blob.text()).toBe('x'.repeat(12))
  })

  it('de-duplicates the name instead of erroring', async () => {
    const a = await finalizeUpload({
      folderId: null,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      blob: bytes(1),
      sizeBytes: 1,
    })
    const b = await finalizeUpload({
      folderId: null,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      blob: bytes(1),
      sizeBytes: 1,
    })
    expect([a.name, b.name]).toEqual(['report.pdf', 'report (1).pdf'])
  })

  it('counts trashed rows when de-duplicating, because they keep their name slot', async () => {
    const a = await finalizeUpload({
      folderId: null,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      blob: bytes(1),
      sizeBytes: 1,
    })
    await deleteFile(a.id)
    const b = await finalizeUpload({
      folderId: null,
      name: 'report.pdf',
      mimeType: 'application/pdf',
      blob: bytes(1),
      sizeBytes: 1,
    })
    expect(b.name).toBe('report (1).pdf')
  })

  it('serializes consecutive uploads and keeps one shared content blob', async () => {
    const input = {
      folderId: null,
      name: 'race.bin',
      mimeType: 'application/octet-stream',
      blob: bytes(5),
      sizeBytes: 5,
    }
    const a = await finalizeUpload(input)
    const b = await finalizeUpload(input)
    expect([a.name, b.name]).toEqual(['race.bin', 'race (1).bin'])
    expect(opfsPaths()).toEqual([blobPathFor('x'.repeat(5))])
  })

  it('rejects an unknown parent folder before writing any bytes', async () => {
    await expect(
      finalizeUpload({
        folderId: 'a'.repeat(24),
        name: 'x.bin',
        mimeType: 'application/octet-stream',
        blob: bytes(4),
        sizeBytes: 4,
      })
    ).rejects.toThrow('parent folder not found')
    expect(opfsPaths()).toEqual([])
  })
})

describe('updateFile', () => {
  it('bumps the revision and recomputes the searchable projection', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    expect(f.revision).toBe(1)
    events.clear()

    const next = await updateFile(f.id, { inlineContent: 'the quick brown fox' })
    expect(next?.revision).toBe(2)
    expect(next?.inlineContent).toBe('the quick brown fox')
    expect(events.types()).toEqual(['drive.file.updated'])

    const hits = await search('brown')
    expect(hits.files.map((x) => x.id)).toEqual([f.id])
  })

  it('renames, and rejects a rename that collides in the same folder', async () => {
    await createEditableFile({ folderId: null, name: 'A', kind: 'md' })
    const b = await createEditableFile({ folderId: null, name: 'B', kind: 'md' })
    const renamed = await updateFile(b.id, { name: 'C.md' })
    expect(renamed?.name).toBe('C.md')
    await expect(updateFile(b.id, { name: 'a.md' })).rejects.toThrow(
      'a file with this name already exists here'
    )
  })

  it('recomputes sizeBytes for editor-born files', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    const next = await updateFile(f.id, { inlineContent: 'hello' })
    expect(next?.sizeBytes).toBe(5)
  })

  it('keeps the stamped sizeBytes for uploaded files, which have a blob', async () => {
    const f = await finalizeUpload({
      folderId: null,
      name: 'notes.md',
      mimeType: 'text/markdown',
      blob: bytes(500),
      sizeBytes: 500,
    })
    const next = await updateFile(f.id, { inlineContent: 'hi' })
    expect(next?.sizeBytes).toBe(500)
  })

  it('clears inline content when passed null', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    await updateFile(f.id, { inlineContent: 'something' })
    const cleared = await updateFile(f.id, { inlineContent: null })
    expect(cleared?.inlineContent).toBeUndefined()
    expect(cleared?.hasInlineContent).toBeUndefined()
  })

  it('rejects a stale revision and hands back the current file', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    await updateFile(f.id, { inlineContent: 'first' })

    const err = await updateFile(f.id, { inlineContent: 'second' }, { ifMatchRevision: 1 })
      .then(() => null)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RevisionConflictError)
    expect((err as RevisionConflictError).currentFile.revision).toBe(2)
    expect((err as RevisionConflictError).currentFile.inlineContent).toBe('first')

    const current = await getFile(f.id)
    expect(current?.inlineContent).toBe('first')
    expect(current?.revision).toBe(2)
  })

  it('accepts a matching revision', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    const next = await updateFile(f.id, { inlineContent: 'ok' }, { ifMatchRevision: 1 })
    expect(next?.revision).toBe(2)
  })

  it('returns null for a trashed or unknown file, and throws on an empty patch', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    await expect(updateFile(f.id, {})).rejects.toThrow('at least one field must be set')
    await deleteFile(f.id)
    expect(await updateFile(f.id, { name: 'X.md' })).toBeNull()
    expect(await updateFile('a'.repeat(24), { name: 'X.md' })).toBeNull()
  })
})

describe('moveFile', () => {
  it('moves between folders and emits a moved event', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    events.clear()

    const moved = await moveFile(f.id, a.id)
    expect(moved?.folderId).toBe(a.id)
    expect(await namesIn('root')).toEqual(['A'])
    expect(await namesIn(a.id)).toEqual(['Notes.md'])
    expect(events.types()).toEqual(['drive.file.moved'])
  })

  it('moves back to the root', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const f = await createEditableFile({ folderId: a.id, name: 'Notes', kind: 'md' })
    const moved = await moveFile(f.id, null)
    expect(moved?.folderId).toBeNull()
    expect(await namesIn('root')).toEqual(['A', 'Notes.md'])
  })

  it('rejects a move that would collide with a name in the destination', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    const inner = await createEditableFile({ folderId: a.id, name: 'Notes', kind: 'md' })
    await expect(moveFile(inner.id, null)).rejects.toThrow(
      'a file with this name already exists in the destination'
    )
    expect(await namesIn(a.id)).toEqual(['Notes.md'])
  })

  it('rejects an unknown destination and returns null for a trashed file', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    await expect(moveFile(f.id, 'b'.repeat(24))).rejects.toThrow('parent folder not found')
    await deleteFile(f.id)
    expect(await moveFile(f.id, null)).toBeNull()
  })
})

describe('deleteFile / restoreFile / purgeFile', () => {
  it('soft-deletes, hides from listings, and restores in place', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const f = await createEditableFile({ folderId: a.id, name: 'Notes', kind: 'md' })

    expect(await deleteFile(f.id)).toBe(true)
    expect(await namesIn(a.id)).toEqual([])
    expect(await getFile(f.id)).toBeNull()

    const res = await restoreFile(f.id)
    expect(res?.movedToRoot).toBe(false)
    expect(await namesIn(a.id)).toEqual(['Notes.md'])
    expect(await getFile(f.id)).not.toBeNull()
  })

  it('is idempotent — a second soft-delete reports false', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    expect(await deleteFile(f.id)).toBe(true)
    expect(await deleteFile(f.id)).toBe(false)
    expect(await deleteFile('a'.repeat(24))).toBe(false)
    await expect(deleteFile('nope')).rejects.toThrow('invalid id')
  })

  it('restores to the root when the original folder is still trashed', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const f = await createEditableFile({ folderId: a.id, name: 'Notes', kind: 'md' })
    await deleteFolder(a.id)

    const res = await restoreFile(f.id)
    expect(res?.movedToRoot).toBe(true)
    expect(res?.file.folderId).toBeNull()
    expect(await namesIn('root')).toEqual(['Notes.md'])
  })

  it('returns null when restoring a file that is not trashed', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    expect(await restoreFile(f.id)).toBeNull()
  })

  it('hard-deletes and unlinks the blob', async () => {
    const f = await finalizeUpload({
      folderId: null,
      name: 'gone.bin',
      mimeType: 'application/octet-stream',
      blob: bytes(6),
      sizeBytes: 6,
    })
    await deleteFile(f.id)
    expect(opfsPaths()).toHaveLength(1)

    expect(await purgeFile(f.id)).toBe(true)
    expect(opfsPaths()).toEqual([])
    expect(await listTrash()).toEqual({ folders: [], files: [] })
    expect(await purgeFile(f.id)).toBe(false)
  })
})

describe('notebook assets', () => {
  it('stores an asset under the owning notebook and sweeps it on purge', async () => {
    const nb = await createEditableFile({
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    await storeNotebookAsset({
      notebookId: nb.id,
      blob: bytes(20),
      sizeBytes: 20,
    })
    expect(opfsPaths()).toEqual([blobPathFor('x'.repeat(20))])

    await purgeFile(nb.id)
    expect(opfsPaths()).toEqual([])
  })

  it('refuses to attach an asset to a file that is not a notebook', async () => {
    const doc = await createEditableFile({ folderId: null, name: 'Doc', kind: 'word' })
    await expect(
      storeNotebookAsset({ notebookId: doc.id, blob: bytes(4), sizeBytes: 4 })
    ).rejects.toThrow('target file is not a notebook')
    await expect(
      storeNotebookAsset({ notebookId: 'nope', blob: bytes(4), sizeBytes: 4 })
    ).rejects.toThrow('invalid notebook id')
    expect(opfsPaths()).toEqual([])
  })
})

describe('search', () => {
  it('requires every token to match, in name or content, in any order', async () => {
    const hit = await createEditableFile({
      folderId: null,
      name: 'Quarterly',
      kind: 'md',
    })
    await updateFile(hit.id, { inlineContent: 'revenue summary for the region' })
    const miss = await createEditableFile({ folderId: null, name: 'Other', kind: 'md' })
    await updateFile(miss.id, { inlineContent: 'revenue only' })

    const res = await search('summary quarterly')
    expect(res.files.map((f) => f.id)).toEqual([hit.id])

    expect((await search('quarterly nonexistent')).files).toEqual([])
  })

  it('matches folders on name only and excludes trashed rows', async () => {
    const f = await createFolder({ parentId: null, name: 'Budget' })
    expect((await search('budget')).folders.map((x) => x.id)).toEqual([f.id])
    await deleteFolder(f.id)
    expect((await search('budget')).folders).toEqual([])
  })

  it('returns a snippet with every token wrapped for highlighting', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Doc', kind: 'md' })
    await updateFile(f.id, {
      inlineContent: `${'padding '.repeat(20)}the needle is here${' trailing'.repeat(20)}`,
    })
    const [hit] = (await search('needle')).files
    expect(hit?.snippet).toContain('**needle**')
    expect(hit?.snippet?.length).toBeLessThanOrEqual(181)
    expect(hit?.snippet?.startsWith('…')).toBe(true)
  })

  it('returns nothing for an empty query', async () => {
    await createFolder({ parentId: null, name: 'A' })
    expect(await search('   ')).toEqual({ folders: [], files: [] })
  })
})

describe('stats and recents', () => {
  it('counts only live rows and sums their sizes', async () => {
    await createFolder({ parentId: null, name: 'A' })
    const f = await createEditableFile({ folderId: null, name: 'Notes', kind: 'md' })
    await updateFile(f.id, { inlineContent: 'hello' })
    const gone = await createEditableFile({ folderId: null, name: 'Gone', kind: 'md' })
    await deleteFile(gone.id)

    const stats = await getDriveStats()
    expect(stats).toEqual({ totalSizeBytes: 5, totalFiles: 1, totalFolders: 1 })
  })

  it('orders recents by last write, most recent first', async () => {
    const a = await createEditableFile({ folderId: null, name: 'A', kind: 'md' })
    await tick()
    const b = await createEditableFile({ folderId: null, name: 'B', kind: 'md' })
    await tick()
    await updateFile(a.id, { inlineContent: 'touched' })

    expect((await recentFiles()).map((f) => f.id)).toEqual([a.id, b.id])
  })
})

describe('sibling ordering', () => {
  const folderNames = async (): Promise<string[]> =>
    ((await listChildren('root'))?.folders ?? []).map((f) => f.name)

  it('falls back to name order when nothing in the run is arranged', async () => {
    await createFolder({ parentId: null, name: 'Charlie' })
    await createFolder({ parentId: null, name: 'alpha' })
    await createFolder({ parentId: null, name: 'Bravo' })

    expect(await folderNames()).toEqual(['alpha', 'Bravo', 'Charlie'])
    const listed = (await listChildren('root'))?.folders ?? []
    expect(listed.every((f) => f.order === undefined)).toBe(true)
  })

  it('numbers a run from the order already on screen, changing nothing visible', async () => {
    await createFolder({ parentId: null, name: 'Charlie' })
    await createFolder({ parentId: null, name: 'alpha' })
    await createFolder({ parentId: null, name: 'Bravo' })
    const before = await folderNames()

    const written = await normalizeSiblingOrder('folders', null)

    expect(written).toBe(3)
    expect(await folderNames()).toEqual(before)
    expect(((await listChildren('root'))?.folders ?? []).map((f) => f.order)).toEqual([0, 1, 2])
  })

  it('is idempotent — a second normalize writes nothing', async () => {
    await createFolder({ parentId: null, name: 'B' })
    await createFolder({ parentId: null, name: 'A' })

    expect(await normalizeSiblingOrder('folders', null)).toBe(2)
    expect(await normalizeSiblingOrder('folders', null)).toBe(0)
  })

  it('keeps an arranged position across a rename', async () => {
    await createFolder({ parentId: null, name: 'Apple' })
    const zed = await createFolder({ parentId: null, name: 'Banana' })
    await normalizeSiblingOrder('folders', null)

    await updateFolder(zed.id, { name: 'Aardvark' })

    expect(await folderNames()).toEqual(['Apple', 'Aardvark'])
  })

  it('appends new records to the end of an arranged run', async () => {
    await createFolder({ parentId: null, name: 'Apple' })
    await createFolder({ parentId: null, name: 'Banana' })
    await normalizeSiblingOrder('folders', null)

    await createFolder({ parentId: null, name: 'Aardvark' })

    expect(await folderNames()).toEqual(['Apple', 'Banana', 'Aardvark'])
  })

  it('leaves new records unarranged in an unarranged run', async () => {
    await createFolder({ parentId: null, name: 'Banana' })
    await createFolder({ parentId: null, name: 'Aardvark' })

    expect(await folderNames()).toEqual(['Aardvark', 'Banana'])
    const listed = (await listChildren('root'))?.folders ?? []
    expect(listed.every((f) => f.order === undefined)).toBe(true)
  })

  it('orders files independently of folders', async () => {
    await createEditableFile({ folderId: null, name: 'zeta', kind: 'md' })
    await createEditableFile({ folderId: null, name: 'alpha', kind: 'md' })

    expect(await normalizeSiblingOrder('files', null)).toBe(2)
    expect(await normalizeSiblingOrder('folders', null)).toBe(0)

    const files = (await listChildren('root'))?.files ?? []
    expect(files.map((f) => f.name)).toEqual(['alpha.md', 'zeta.md'])
    expect(files.map((f) => f.order)).toEqual([0, 1])
  })

  it('planSiblingOrder sorts arranged records ahead of unarranged ones', () => {
    const plan = planSiblingOrder([
      { nameLower: 'b', order: 0 },
      { nameLower: 'a' },
      { nameLower: 'c' },
    ])

    expect(plan.map((p) => p.doc.nameLower)).toEqual(['a', 'c'])
    expect(plan.map((p) => p.order)).toEqual([1, 2])
  })

  it('planSiblingOrder ignores soft-deleted records', () => {
    const plan = planSiblingOrder([
      { nameLower: 'a' },
      { nameLower: 'b', deletedAt: new Date() },
      { nameLower: 'c' },
    ])

    expect(plan.map((p) => p.doc.nameLower)).toEqual(['a', 'c'])
    expect(plan.map((p) => p.order)).toEqual([0, 1])
  })
})

describe('planReorder', () => {
  const ids = ['a', 'b', 'c', 'd']
  const seq = (m: Map<string, number>): string[] =>
    [...m.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id)

  it('moves an item down, before a target', () => {
    expect(seq(planReorder(ids, 'a', 'c', 'before'))).toEqual(['b', 'a', 'c', 'd'])
  })

  it('moves an item down, after a target', () => {
    expect(seq(planReorder(ids, 'a', 'c', 'after'))).toEqual(['b', 'c', 'a', 'd'])
  })

  it('moves an item up, before a target', () => {
    expect(seq(planReorder(ids, 'd', 'b', 'before'))).toEqual(['a', 'd', 'b', 'c'])
  })

  it('moves an item up, after a target', () => {
    expect(seq(planReorder(ids, 'd', 'b', 'after'))).toEqual(['a', 'b', 'd', 'c'])
  })

  it('handles the adjacent case in both directions', () => {
    expect(seq(planReorder(ids, 'a', 'b', 'after'))).toEqual(['b', 'a', 'c', 'd'])
    expect(seq(planReorder(ids, 'b', 'a', 'before'))).toEqual(['b', 'a', 'c', 'd'])
  })

  it('moves to the very top and the very bottom', () => {
    expect(seq(planReorder(ids, 'd', 'a', 'before'))).toEqual(['d', 'a', 'b', 'c'])
    expect(seq(planReorder(ids, 'a', 'd', 'after'))).toEqual(['b', 'c', 'd', 'a'])
  })

  it('returns a dense 0..n-1 map', () => {
    expect([...planReorder(ids, 'a', 'c', 'after').values()].sort()).toEqual([0, 1, 2, 3])
  })

  it('throws when the item or the target is not in the run', () => {
    expect(() => planReorder(ids, 'zz', 'a', 'before')).toThrow(/siblings/)
    expect(() => planReorder(ids, 'a', 'zz', 'before')).toThrow(/siblings/)
  })
})

describe('reorderSibling', () => {
  const folderNames = async (): Promise<string[]> =>
    ((await listChildren('root'))?.folders ?? []).map((f) => f.name)

  it('reorders by id and survives a re-read', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await createFolder({ parentId: null, name: 'B' })
    const c = await createFolder({ parentId: null, name: 'C' })

    await reorderSibling('folders', null, c.id, a.id, 'before')

    expect(await folderNames()).toEqual(['C', 'A', 'B'])
    expect(await folderNames()).toEqual(['C', 'A', 'B'])
  })

  it('normalizes an unarranged run on first use', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await createFolder({ parentId: null, name: 'B' })
    const c = await createFolder({ parentId: null, name: 'C' })

    await reorderSibling('folders', null, a.id, c.id, 'after')

    expect(await folderNames()).toEqual(['B', 'C', 'A'])
    expect(((await listChildren('root'))?.folders ?? []).map((f) => f.order)).toEqual([0, 1, 2])
  })

  it('is a no-op when item and target are the same', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    await createFolder({ parentId: null, name: 'B' })

    await reorderSibling('folders', null, a.id, a.id, 'before')

    expect(await folderNames()).toEqual(['A', 'B'])
  })

  it('orders files in their own run', async () => {
    const x = await createEditableFile({ folderId: null, name: 'x', kind: 'md' })
    await createEditableFile({ folderId: null, name: 'y', kind: 'md' })
    const z = await createEditableFile({ folderId: null, name: 'z', kind: 'md' })

    await reorderSibling('files', null, z.id, x.id, 'before')

    expect(((await listChildren('root'))?.files ?? []).map((f) => f.name)).toEqual([
      'z.md',
      'x.md',
      'y.md',
    ])
  })

  it('rejects a target that is not a sibling', async () => {
    const a = await createFolder({ parentId: null, name: 'A' })
    const nested = await createFolder({ parentId: a.id, name: 'Nested' })

    await expect(reorderSibling('folders', null, a.id, nested.id, 'before')).rejects.toThrow(
      /siblings/
    )
  })
})

describe('csv files', () => {
  it('creates a .csv that mounts on the sheet surface', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Data', kind: 'csv' })

    expect(f.name).toBe('Data.csv')
    expect(f.surface).toBe('excel')
    expect(f.mimeType).toBe('text/csv')
  })

  it('converts uploaded csv bytes into a one-sheet workbook snapshot', async () => {
    const csv = 'name,qty\n"Smith, John",3\nwidget,007'
    const up = await finalizeUpload({
      folderId: null,
      name: 'orders.csv',
      mimeType: 'text/csv',
      blob: new Blob([csv], { type: 'text/csv' }),
      sizeBytes: csv.length,
    })

    const full = await convertFile(up.id)
    const wb = full?.inlineContent as {
      sheetOrder: string[]
      sheets: Record<string, { cellData: Record<string, Record<string, { v: unknown }>> }>
    }

    expect(wb.sheetOrder).toEqual(['sh-0'])
    const cells = wb.sheets['sh-0']?.cellData
    expect(cells?.['0']?.['0']?.v).toBe('name')
    expect(cells?.['1']?.['0']?.v).toBe('Smith, John')
    expect(cells?.['1']?.['1']?.v).toBe(3)
    expect(cells?.['2']?.['1']?.v).toBe('007')
  })

  it('leaves .xlsx converting through its own path', async () => {
    const f = await createEditableFile({ folderId: null, name: 'Book', kind: 'excel' })
    expect(f.name).toBe('Book.xlsx')
    expect(f.surface).toBe('excel')
  })
})
