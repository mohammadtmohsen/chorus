import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DriveResolveRequest } from '@chorus/drive-protocol'
import { AGENT, blobPathFor, createFixture, PERSON } from './test/harness.js'
import type { Fixture } from './test/harness.js'

let fixture: Fixture

beforeEach(() => {
  fixture = createFixture()
})
afterEach(() => {
  fixture.dispose()
})

const upload = (name: string, content: string): ReturnType<Fixture['store']['resolve']> => {
  const file = fixture.call('finalizeUpload', {
    folderId: null,
    name,
    mimeType: 'application/octet-stream',
    staged: fixture.stage(content),
  })
  return fixture.store.resolve({ kind: 'file', id: file.id })
}

const blobFiles = (): string[] =>
  readdirSync(join(fixture.directory, 'blobs'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))

const forceNameCollision = (): void => {
  const db = fixture.sql()
  try {
    db.exec(`
      CREATE TRIGGER forced_name_collision AFTER INSERT ON files BEGIN
        INSERT INTO files(id, folder_key, name, name_lower, mime_type, size_bytes,
          search_text, revision, content_revision, created_at, updated_at)
        SELECT 'ffffffffffffffffffffffff', folder_key, name, name_lower, mime_type, size_bytes,
          search_text, revision, content_revision, created_at, updated_at FROM files WHERE id=NEW.id;
      END;
    `)
  } finally {
    db.close()
  }
}

describe('staged upload lifecycle', () => {
  it('hashes to a sharded content path and consumes staging only after the row commits', () => {
    const staged = fixture.stage('content-addressed bytes')
    const stagePath = join(fixture.store.stagingDirectory(), staged.stagingId)
    expect(existsSync(stagePath)).toBe(true)
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'A.bin',
      mimeType: '',
      staged,
    })
    const resolved = fixture.store.resolve({ kind: 'file', id: file.id })
    expect(resolved).toMatchObject({
      path: join(fixture.directory, blobPathFor('content-addressed bytes')),
      mimeType: 'application/octet-stream',
    })
    expect(resolved && readFileSync(resolved.path, 'utf8')).toBe('content-addressed bytes')
    expect(existsSync(stagePath)).toBe(false)
  })

  it('deduplicates equal bytes across differently named files', () => {
    const first = upload('A.bin', 'same bytes')
    const second = upload('B.bin', 'same bytes')
    expect(first?.path).toBe(second?.path)
    expect(blobFiles()).toHaveLength(1)
    expect(readdirSync(fixture.store.stagingDirectory())).toEqual([])
  })

  it('hashes all chunks of a staged file larger than the read buffer', () => {
    const content = Buffer.alloc(1024 * 1024 + 17, 0x61)
    content[content.length - 1] = 0x62
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Large.bin',
      mimeType: '',
      staged: fixture.stage(content),
    })
    const resolved = fixture.store.resolve({ kind: 'file', id: file.id })
    expect(resolved).toMatchObject({
      path: join(fixture.directory, blobPathFor(content)),
      sizeBytes: content.length,
    })
    expect(resolved && readFileSync(resolved.path)).toEqual(content)
  })

  it('discards a rejected upload stage before any blob is created', () => {
    for (const args of [
      { folderId: 'a'.repeat(24), name: 'Missing.bin' },
      { folderId: null, name: '   ' },
    ]) {
      const staged = fixture.stage('rejected')
      expect(
        fixture.store.call('finalizeUpload', { ...args, mimeType: '', staged }, PERSON).ok
      ).toBe(false)
      expect(existsSync(join(fixture.store.stagingDirectory(), staged.stagingId))).toBe(false)
    }
    expect(blobFiles()).toEqual([])
  })

  it('discards a safe staged file when argument validation fails before the staged field', () => {
    for (const args of [
      { folderId: 'malformed', name: 'Invalid.bin', mimeType: '' },
      { folderId: null, name: 'Invalid.bin', mimeType: 'text/plain\r\nheader' },
      { folderId: null, mimeType: 'text/plain' },
    ]) {
      const staged = fixture.stage('rejected early')
      expect(fixture.store.call('finalizeUpload', { ...args, staged }, PERSON)).toMatchObject({
        ok: false,
        code: 'invalid',
      })
      expect(existsSync(join(fixture.store.stagingDirectory(), staged.stagingId))).toBe(false)
    }
    const staged = fixture.stage('invalid notebook')
    expect(
      fixture.store.call('storeNotebookAsset', { notebookId: 'malformed', staged }, PERSON)
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(existsSync(join(fixture.store.stagingDirectory(), staged.stagingId))).toBe(false)
    expect(blobFiles()).toEqual([])
  })

  it('never cleans an unsafe path or symlink target during early argument rejection', () => {
    const outside = join(fixture.directory, 'outside-secret')
    writeFileSync(outside, 'keep this')
    expect(
      fixture.store.call(
        'finalizeUpload',
        {
          folderId: 'malformed',
          name: 'A.bin',
          mimeType: '',
          staged: { stagingId: '../outside-secret', sizeBytes: 9 },
        },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'invalid' })
    const stagingId = randomUUID()
    symlinkSync(outside, join(fixture.store.stagingDirectory(), stagingId))
    expect(
      fixture.store.call(
        'finalizeUpload',
        {
          folderId: 'malformed',
          name: 'A.bin',
          mimeType: '',
          staged: { stagingId, sizeBytes: 9 },
        },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(readFileSync(outside, 'utf8')).toBe('keep this')
    expect(blobFiles()).toEqual([])
  })

  it('removes an unreferenced promoted blob and staging after a name collision rolls back', () => {
    forceNameCollision()
    const staged = fixture.stage('losing bytes')
    expect(
      fixture.store.call(
        'finalizeUpload',
        { folderId: null, name: 'Race.bin', mimeType: '', staged },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'name-taken' })
    expect(blobFiles()).toEqual([])
    expect(readdirSync(fixture.store.stagingDirectory())).toEqual([])
    expect(fixture.call('getDriveStats', {}).totalFiles).toBe(0)
    expect(fixture.events).toEqual([])
  })

  it('preserves an existing shared blob when a deduplicated upload rolls back', () => {
    const original = upload('Keep.bin', 'shared bytes')
    forceNameCollision()
    const staged = fixture.stage('shared bytes')
    expect(
      fixture.store.call(
        'finalizeUpload',
        { folderId: null, name: 'Lose.bin', mimeType: '', staged },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'name-taken' })
    expect(original && readFileSync(original.path, 'utf8')).toBe('shared bytes')
    expect(blobFiles()).toHaveLength(1)
    expect(readdirSync(fixture.store.stagingDirectory())).toEqual([])
  })

  it('rejects absent stages and mismatched sizes', () => {
    expect(
      fixture.store.call(
        'finalizeUpload',
        {
          folderId: null,
          name: 'A.bin',
          mimeType: '',
          staged: { stagingId: randomUUID(), sizeBytes: 3 },
        },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'staging-missing' })
    const staged = fixture.stage('actual')
    expect(
      fixture.store.call(
        'finalizeUpload',
        { folderId: null, name: 'A.bin', mimeType: '', staged: { ...staged, sizeBytes: 1 } },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(blobFiles()).toEqual([])
    expect(readdirSync(fixture.store.stagingDirectory())).toEqual([])
  })

  it('refuses a symlink staged file without reading or changing its target', () => {
    const outside = join(fixture.directory, 'outside-secret')
    writeFileSync(outside, 'outside bytes')
    const stagingId = randomUUID()
    symlinkSync(outside, join(fixture.store.stagingDirectory(), stagingId))
    expect(
      fixture.store.call(
        'finalizeUpload',
        { folderId: null, name: 'A.bin', mimeType: '', staged: { stagingId, sizeBytes: 13 } },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(blobFiles()).toEqual([])
    expect(readFileSync(outside, 'utf8')).toBe('outside bytes')
  })

  it('refuses a staging directory redirected through a symlink', () => {
    const staging = fixture.store.stagingDirectory()
    renameSync(staging, `${staging}-original`)
    const outside = join(fixture.directory, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, staging)
    const stagingId = randomUUID()
    writeFileSync(join(outside, stagingId), 'outside')
    expect(
      fixture.store.call(
        'finalizeUpload',
        { folderId: null, name: 'A.bin', mimeType: '', staged: { stagingId, sizeBytes: 7 } },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(readFileSync(join(outside, stagingId), 'utf8')).toBe('outside')
  })
})

describe('blob reference counting', () => {
  it('keeps a shared file blob until the last referencing row is purged', () => {
    const staged = fixture.stage('shared')
    const a = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'A.bin',
      mimeType: '',
      staged,
    })
    const b = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'B.bin',
      mimeType: '',
      staged: fixture.stage('shared'),
    })
    fixture.call('deleteFile', { id: a.id })
    fixture.call('deleteFile', { id: b.id })
    fixture.call('purgeFile', { id: a.id })
    expect(blobFiles()).toHaveLength(1)
    fixture.call('purgeFile', { id: b.id })
    expect(blobFiles()).toEqual([])
  })

  it('shares blobs with notebook assets and scopes resolution to the owning notebook', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const other = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Other',
      kind: 'notebook',
    })
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Scan.pdf',
      mimeType: 'application/pdf',
      staged: fixture.stage('%PDF-shared'),
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-shared'),
    })
    const resolved = fixture.store.resolve({
      kind: 'notebook-asset',
      notebookId: notebook.id,
      assetId: asset.assetId,
    })
    expect(resolved).toMatchObject({ contentType: 'application/pdf', sizeBytes: 11 })
    expect(
      fixture.store.resolve({
        kind: 'notebook-asset',
        notebookId: other.id,
        assetId: asset.assetId,
      })
    ).toBeNull()
    expect(blobFiles()).toHaveLength(1)
    fixture.call('purgeFile', { id: file.id })
    expect(blobFiles()).toHaveLength(1)
    fixture.call('deleteFolder', { id: 'a'.repeat(24) })
    fixture.call('deleteFile', { id: notebook.id })
    expect(
      fixture.store.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
    ).toBeNull()
    fixture.call('purgeFile', { id: notebook.id })
    expect(blobFiles()).toEqual([])
  })

  it('keeps a blob referenced only by a file version', () => {
    const original = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Original.bin',
      mimeType: '',
      staged: fixture.stage('version bytes'),
    })
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const db = fixture.sql()
    try {
      const blob = db
        .prepare<[string], { blob_sha256: string }>('SELECT blob_sha256 FROM files WHERE id = ?')
        .get(original.id)
      if (!blob) throw new Error('fixture missing')
      db.prepare(
        `INSERT INTO file_versions(file_id, content_revision, inline_content, blob_sha256, size_bytes, written_by, saved_at)
        VALUES (?, 1, NULL, ?, 13, 'agent', '2026-12-01T00:00:00.000Z')`
      ).run(notebook.id, blob.blob_sha256)
    } finally {
      db.close()
    }
    fixture.call('purgeFile', { id: original.id })
    expect(blobFiles()).toHaveLength(1)
    fixture.call('purgeFile', { id: notebook.id })
    expect(blobFiles()).toEqual([])
  })

  it('retains a file reference when its last notebook asset is deleted', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Shared.bin',
      mimeType: '',
      staged: fixture.stage('shared bytes'),
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('shared bytes'),
    })
    expect(
      fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    ).toBe(true)
    expect(
      fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    ).toBe(false)
    expect(fixture.store.resolve({ kind: 'file', id: file.id })).not.toBeNull()
    expect(
      fixture.store.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
    ).toBeNull()
    fixture.call('purgeFile', { id: file.id })
    expect(blobFiles()).toEqual([])
  })

  it('purges nested notebook assets and versions with their folder while respecting outside references', () => {
    const folder = fixture.call('createFolder', { parentId: null, name: 'Folder' })
    const notebook = fixture.call('createEditableFile', {
      folderId: folder.id,
      name: 'Book',
      kind: 'notebook',
    })
    fixture.call('storeNotebookAsset', { notebookId: notebook.id, staged: fixture.stage('shared') })
    fixture.call(
      'updateFile',
      { id: notebook.id, patch: { inlineContent: { v: 1, tabs: [] } } },
      AGENT
    )
    const outside = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Outside.bin',
      mimeType: '',
      staged: fixture.stage('shared'),
    })
    fixture.call('deleteFolder', { id: folder.id })
    fixture.call('purgeFolder', { id: folder.id })
    expect(fixture.call('listFileVersions', { id: notebook.id })).toEqual([])
    expect(blobFiles()).toHaveLength(1)
    fixture.call('purgeFile', { id: outside.id })
    expect(blobFiles()).toEqual([])
  })
})

describe('trusted resolution', () => {
  it('rejects traversal, raw blob hashes, arbitrary paths and malformed requests', () => {
    upload('A.bin', 'bytes')
    for (const request of [
      { kind: 'file', id: '../drive.db' },
      { kind: 'file', id: 'a'.repeat(64) },
      { kind: 'file', id: 'a'.repeat(24), path: '/etc/passwd' },
      { kind: 'notebook-asset', notebookId: 'a'.repeat(24), assetId: '../secret' },
      null,
    ]) {
      expect(fixture.store.resolve(request as DriveResolveRequest)).toBeNull()
    }
  })

  it('refuses a blob symlink and never deletes its target', () => {
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'A.bin',
      mimeType: '',
      staged: fixture.stage('bytes'),
    })
    const resolved = fixture.store.resolve({ kind: 'file', id: file.id })
    if (!resolved) throw new Error('fixture missing')
    const outside = join(fixture.directory, 'outside-secret')
    writeFileSync(outside, 'keep this')
    unlinkSync(resolved.path)
    symlinkSync(outside, resolved.path)
    expect(fixture.store.resolve({ kind: 'file', id: file.id })).toBeNull()
    fixture.call('purgeFile', { id: file.id })
    expect(readFileSync(outside, 'utf8')).toBe('keep this')
  })
})
