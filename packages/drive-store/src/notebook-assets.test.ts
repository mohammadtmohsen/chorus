import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NotebookContent } from '@chorus/drive-protocol'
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

const withAsset = (assetId: string): NotebookContent => ({
  v: 1,
  tabs: [
    {
      id: 'pdf-tab',
      title: 'Scan',
      type: 'pdf',
      content: { assetId, name: 'Scan.pdf', sizeBytes: 10 },
    },
  ],
})

const empty: NotebookContent = { v: 1, tabs: [] }

describe('deferred notebook asset deletion', () => {
  it('keeps a retained version asset through deletion and restoration, then removes its final reference', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.call('updateFile', {
      id: notebook.id,
      patch: { inlineContent: withAsset(asset.assetId) },
    })
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } }, AGENT)
    const request = {
      kind: 'notebook-asset' as const,
      notebookId: notebook.id,
      assetId: asset.assetId,
    }
    const original = fixture.store.resolve(request)
    if (!original) throw new Error('fixture missing')
    expect(
      fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    ).toBe(true)
    expect(fixture.store.resolve(request)).toEqual(original)
    expect(
      fixture.call('restoreFileVersion', {
        id: notebook.id,
        contentRevision: 2,
        ifMatchContentRevision: 3,
      })
    ).toMatchObject({ inlineContent: withAsset(asset.assetId), contentRevision: 4 })
    expect(readFileSync(original.path, 'utf8')).toBe('%PDF-bytes')
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } })
    for (let index = 0; index < 20; index += 1) {
      fixture.call(
        'updateFile',
        { id: notebook.id, patch: { inlineContent: { ...empty, edit: index } } },
        AGENT
      )
    }
    expect(fixture.store.resolve(request)).toBeNull()
    expect(existsSync(original.path)).toBe(false)
  })

  it('keeps an asset referenced by the current notebook until a later save removes it', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.call('updateFile', {
      id: notebook.id,
      patch: { inlineContent: withAsset(asset.assetId) },
    })
    const request = {
      kind: 'notebook-asset' as const,
      notebookId: notebook.id,
      assetId: asset.assetId,
    }
    const original = fixture.store.resolve(request)
    if (!original) throw new Error('fixture missing')
    expect(
      fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    ).toBe(true)
    expect(
      fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    ).toBe(false)
    expect(fixture.store.resolve(request)).toEqual(original)
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } })
    expect(fixture.store.resolve(request)).toBeNull()
    expect(existsSync(original.path)).toBe(false)
  })

  it('restores an asset even when taking the undo snapshot evicts the selected version', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.call('updateFile', {
      id: notebook.id,
      patch: { inlineContent: withAsset(asset.assetId) },
    })
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } }, AGENT)
    for (let index = 0; index < 19; index += 1) {
      fixture.call(
        'updateFile',
        { id: notebook.id, patch: { inlineContent: { ...empty, edit: index } } },
        AGENT
      )
    }
    expect(fixture.call('listFileVersions', { id: notebook.id })).toHaveLength(20)
    fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    expect(
      fixture.call('restoreFileVersion', {
        id: notebook.id,
        contentRevision: 2,
        ifMatchContentRevision: 22,
      })
    ).toMatchObject({ contentRevision: 23 })
    expect(
      fixture
        .call('listFileVersions', { id: notebook.id })
        .some((version) => version.contentRevision === 2)
    ).toBe(false)
    const request = {
      kind: 'notebook-asset' as const,
      notebookId: notebook.id,
      assetId: asset.assetId,
    }
    const restored = fixture.store.resolve(request)
    if (!restored) throw new Error('fixture missing')
    expect(readFileSync(restored.path, 'utf8')).toBe('%PDF-bytes')
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } })
    expect(fixture.store.resolve(request)).toBeNull()
    expect(existsSync(restored.path)).toBe(false)
  })

  it('keeps deduplicated bytes belonging to a file after the pending asset is collected', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Scan.pdf',
      mimeType: 'application/pdf',
      staged: fixture.stage('%PDF-bytes'),
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.call('updateFile', {
      id: notebook.id,
      patch: { inlineContent: withAsset(asset.assetId) },
    })
    fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } })
    expect(
      fixture.store.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
    ).toBeNull()
    const resolved = fixture.store.resolve({ kind: 'file', id: file.id })
    if (!resolved) throw new Error('fixture missing')
    expect(readFileSync(resolved.path, 'utf8')).toBe('%PDF-bytes')
    fixture.call('purgeFile', { id: file.id })
    expect(existsSync(resolved.path)).toBe(false)
  })

  it('scans asset references beyond the projection tab ceiling', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    const content: NotebookContent = {
      v: 1,
      tabs: Array.from({ length: 5_001 }, (_, index) => ({
        id: `tab-${String(index)}`,
        title: 'Tab',
        type: index === 5_000 ? 'pdf' : 'folder',
        content: index === 5_000 ? { assetId: asset.assetId } : null,
      })),
    }
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: content } })
    fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    expect(
      fixture.store.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
    ).not.toBeNull()
  })

  it('keeps pending assets across reopening and purges them with their notebook', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.call('updateFile', {
      id: notebook.id,
      patch: { inlineContent: withAsset(asset.assetId) },
    })
    fixture.call('updateFile', { id: notebook.id, patch: { inlineContent: empty } }, AGENT)
    fixture.call('deleteNotebookAsset', { notebookId: notebook.id, assetId: asset.assetId })
    fixture.store.close()
    const reopened = openDriveStore({ directory: fixture.directory })
    try {
      const resolved = reopened.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
      if (!resolved) throw new Error('fixture missing')
      expect(readFileSync(resolved.path, 'utf8')).toBe('%PDF-bytes')
      expect(reopened.call('purgeFile', { id: notebook.id }, PERSON)).toEqual({
        ok: true,
        value: true,
      })
      expect(existsSync(resolved.path)).toBe(false)
    } finally {
      reopened.close()
    }
  })

  it('adds the pending deletion column to a version 1 store without replacing assets', () => {
    const notebook = fixture.call('createEditableFile', {
      folderId: null,
      name: 'Book',
      kind: 'notebook',
    })
    const asset = fixture.call('storeNotebookAsset', {
      notebookId: notebook.id,
      staged: fixture.stage('%PDF-bytes'),
    })
    fixture.store.close()
    const db = fixture.sql()
    try {
      db.exec(
        "ALTER TABLE notebook_assets DROP COLUMN pending_delete; UPDATE meta SET value = '1' WHERE key = 'schema_version'"
      )
    } finally {
      db.close()
    }
    const reopened = openDriveStore({ directory: fixture.directory })
    try {
      const resolved = reopened.resolve({
        kind: 'notebook-asset',
        notebookId: notebook.id,
        assetId: asset.assetId,
      })
      if (!resolved) throw new Error('fixture missing')
      expect(readFileSync(resolved.path, 'utf8')).toBe('%PDF-bytes')
      const migrated = fixture.sql()
      try {
        expect(
          migrated
            .prepare(
              'SELECT pending_delete FROM notebook_assets WHERE notebook_id = ? AND asset_id = ?'
            )
            .get(notebook.id, asset.assetId)
        ).toEqual({ pending_delete: 0 })
        expect(
          migrated.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version')
        ).toEqual({ value: '2' })
      } finally {
        migrated.close()
      }
    } finally {
      reopened.close()
    }
  })
})
