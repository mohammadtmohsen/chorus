import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT, createFixture, PERSON } from './test/harness.js'
import type { Fixture } from './test/harness.js'

let fixture: Fixture

beforeEach(() => {
  fixture = createFixture()
})
afterEach(() => {
  fixture.dispose()
})

describe('contentRevision', () => {
  it('changes only with content and survives rename, move, trash and restore', () => {
    const folder = fixture.call('createFolder', { parentId: null, name: 'Docs' })
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    const written = fixture.call('updateFile', {
      id: file.id,
      patch: { inlineContent: 'human' },
      ifMatchContentRevision: 1,
    })
    expect(written?.contentRevision).toBe(2)
    fixture.call('updateFile', { id: file.id, patch: { name: 'Renamed.md' } }, AGENT)
    fixture.call('moveFile', { id: file.id, folderId: folder.id })
    fixture.call('deleteFile', { id: file.id })
    fixture.call('restoreFile', { id: file.id })
    expect(fixture.call('getFile', { id: file.id })?.contentRevision).toBe(2)
    expect(fixture.call('listFileVersions', { id: file.id })).toEqual([])
    expect(
      fixture.call('updateFile', {
        id: file.id,
        patch: { inlineContent: 'next' },
        ifMatchContentRevision: 2,
      })?.contentRevision
    ).toBe(3)
  })

  it('checks the supplied revision before an identical-content no-op', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'current' } }, AGENT)
    fixture.events.length = 0
    expect(
      fixture.store.call(
        'updateFile',
        {
          id: file.id,
          patch: { inlineContent: 'current' },
          ifMatchContentRevision: 1,
        },
        AGENT
      )
    ).toMatchObject({
      ok: false,
      code: 'stale-revision',
      current: { inlineContent: 'current', contentRevision: 2 },
    })
    expect(fixture.call('listFileVersions', { id: file.id })).toHaveLength(1)
    expect(fixture.events).toEqual([])
  })

  it('leaves content, time, revisions, versions and events alone for identical content', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Data', kind: 'json' })
    fixture.events.length = 0
    expect(
      fixture.call(
        'updateFile',
        { id: file.id, patch: { inlineContent: {} }, ifMatchContentRevision: 1 },
        AGENT
      )
    ).toEqual(file)
    expect(fixture.call('listFileVersions', { id: file.id })).toEqual([])
    expect(fixture.events).toEqual([])
  })
})

describe('file versions', () => {
  it('keeps the replaced revision for the agent action that preserves it', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'human' } })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'agent' } }, AGENT)
    expect(fixture.call('listFileVersions', { id: file.id })).toEqual([
      {
        contentRevision: 2,
        writtenBy: 'agent',
        agentId: 'agent-one',
        conversationId: 'conversation-one',
        savedAt: fixture.call('getFile', { id: file.id })?.updatedAt,
        sizeBytes: 5,
      },
    ])
  })

  it('keeps the newest twenty replaced revisions per file', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    for (let index = 0; index < 25; index += 1) {
      fixture.call(
        'updateFile',
        { id: file.id, patch: { inlineContent: `write ${String(index)}` } },
        AGENT
      )
    }
    const versions = fixture.call('listFileVersions', { id: file.id })
    expect(versions.map((version) => version.contentRevision)).toEqual(
      Array.from({ length: 20 }, (_, index) => 25 - index)
    )
    expect(
      fixture.store.call(
        'restoreFileVersion',
        { id: file.id, contentRevision: 1, ifMatchContentRevision: 26 },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'not-found' })
  })

  it('restores content with a new revision and preserves the content it replaces', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'alpha' } })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'beta' } }, AGENT)
    fixture.call('updateFile', { id: file.id, patch: { name: 'Current.md' } })
    const restored = fixture.call('restoreFileVersion', {
      id: file.id,
      contentRevision: 2,
      ifMatchContentRevision: 3,
    })
    expect(restored).toMatchObject({
      name: 'Current.md',
      inlineContent: 'alpha',
      contentRevision: 4,
    })
    expect(fixture.call('listFileVersions', { id: file.id })).toMatchObject([
      { contentRevision: 3, writtenBy: 'person', agentId: null, conversationId: null },
      { contentRevision: 2, writtenBy: 'agent' },
    ])
    expect(
      fixture.call('restoreFileVersion', {
        id: file.id,
        contentRevision: 3,
        ifMatchContentRevision: 4,
      })
    ).toMatchObject({ inlineContent: 'beta', contentRevision: 5 })
  })

  it('refuses a stale restore without taking another snapshot', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'beta' } }, AGENT)
    fixture.events.length = 0
    expect(
      fixture.store.call(
        'restoreFileVersion',
        { id: file.id, contentRevision: 1, ifMatchContentRevision: 1 },
        PERSON
      )
    ).toMatchObject({ ok: false, code: 'stale-revision' })
    expect(fixture.call('listFileVersions', { id: file.id })).toHaveLength(1)
    expect(fixture.events).toEqual([])
  })

  it('preserves legitimate JSON null through saving, snapshots and restoration', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Data', kind: 'json' })
    expect(
      fixture.call('updateFile', { id: file.id, patch: { inlineContent: null } })
    ).toMatchObject({
      inlineContent: null,
      hasInlineContent: true,
      sizeBytes: 4,
      contentRevision: 2,
    })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 42 } }, AGENT)
    expect(
      fixture.call('restoreFileVersion', {
        id: file.id,
        contentRevision: 2,
        ifMatchContentRevision: 3,
      })
    ).toMatchObject({
      inlineContent: null,
      hasInlineContent: true,
      contentRevision: 4,
    })
  })

  it('preserves the current revision even when restoring identical content', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'other' } }, AGENT)
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: '' } })
    fixture.events.length = 0
    const current = fixture.call('getFile', { id: file.id })
    expect(
      fixture.call('restoreFileVersion', {
        id: file.id,
        contentRevision: 1,
        ifMatchContentRevision: 3,
      })
    ).toEqual(current)
    expect(
      fixture.call('listFileVersions', { id: file.id }).map((version) => version.contentRevision)
    ).toEqual([3, 1])
    expect(fixture.events).toEqual([])
  })

  it('rolls back a snapshot and content together when the rename fails', () => {
    const file = fixture.call('createEditableFile', { folderId: null, name: 'Notes', kind: 'md' })
    fixture.call('createEditableFile', { folderId: null, name: 'Taken', kind: 'md' })
    fixture.events.length = 0
    expect(
      fixture.store.call(
        'updateFile',
        { id: file.id, patch: { name: 'Taken.md', inlineContent: 'lost' } },
        AGENT
      )
    ).toMatchObject({ ok: false, code: 'name-taken' })
    expect(fixture.call('listFileVersions', { id: file.id })).toEqual([])
    expect(fixture.call('getFile', { id: file.id })).toMatchObject({
      name: 'Notes.md',
      inlineContent: '',
      contentRevision: 1,
    })
    expect(fixture.events).toEqual([])
  })
})

describe('adoptConvertedContent', () => {
  it('does not overwrite content saved while a page conversion was running', () => {
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Notes.md',
      mimeType: 'text/markdown',
      staged: fixture.stage('original bytes'),
    })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'newer edit' } }, AGENT)
    fixture.events.length = 0
    expect(
      fixture.call('adoptConvertedContent', {
        id: file.id,
        inlineContent: 'converted old bytes',
        ifMatchContentRevision: 1,
      })
    ).toMatchObject({ inlineContent: 'newer edit', contentRevision: 2 })
    expect(fixture.events).toEqual([])
  })

  it('keeps the uploaded original and snapshots its unconverted state for an agent adoption', () => {
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Notes.md',
      mimeType: 'text/markdown',
      staged: fixture.stage('original bytes'),
    })
    const original = fixture.store.resolve({ kind: 'file', id: file.id })
    expect(
      fixture.call(
        'adoptConvertedContent',
        { id: file.id, inlineContent: 'converted', ifMatchContentRevision: 1 },
        AGENT
      )
    ).toMatchObject({ contentRevision: 2 })
    expect(fixture.store.resolve({ kind: 'file', id: file.id })).toEqual(original)
    expect(
      fixture.call('restoreFileVersion', {
        id: file.id,
        contentRevision: 1,
        ifMatchContentRevision: 2,
      })?.hasInlineContent
    ).toBeUndefined()
    expect(fixture.store.resolve({ kind: 'file', id: file.id })).toEqual(original)
    expect(
      fixture.call('adoptConvertedContent', {
        id: file.id,
        inlineContent: 'fresh conversion',
        ifMatchContentRevision: 3,
      })
    ).toMatchObject({ inlineContent: 'fresh conversion', contentRevision: 4 })
  })

  it('rejects delayed conversion after content was written and cleared', () => {
    const file = fixture.call('finalizeUpload', {
      folderId: null,
      name: 'Notes.md',
      mimeType: 'text/markdown',
      staged: fixture.stage('old upload'),
    })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: 'new content' } })
    fixture.call('updateFile', { id: file.id, patch: { inlineContent: null } })
    fixture.events.length = 0
    expect(
      fixture.store.call(
        'adoptConvertedContent',
        {
          id: file.id,
          inlineContent: 'delayed old bytes',
          ifMatchContentRevision: 1,
        },
        PERSON
      )
    ).toMatchObject({
      ok: false,
      code: 'stale-revision',
      current: { id: file.id, contentRevision: 3 },
    })
    expect(fixture.call('getFile', { id: file.id })?.hasInlineContent).toBeUndefined()
    expect(fixture.events).toEqual([])
  })
})
