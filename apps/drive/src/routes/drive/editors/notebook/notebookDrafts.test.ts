import { describe, expect, it } from 'vitest'
import type { DriveFileFull, NotebookContent } from '@chorus/drive-protocol'
import { NotebookDrafts } from './notebookDrafts'
import { ContentSession, InvalidContentError } from '../contentSession'

const content: NotebookContent = {
  v: 1,
  tabs: [{ id: 'json', title: 'JSON', type: 'json', content: {} }],
}
const file: DriveFileFull = {
  id: 'a'.repeat(24),
  folderId: null,
  name: 'Notebook',
  surface: 'notebook',
  mimeType: 'application/vnd.hub.notebook+json',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision: 1,
  inlineContent: content,
}

describe('NotebookDrafts', () => {
  it('blocks pending parent saves and child navigation until JSON is corrected', async () => {
    const writes: unknown[] = []
    const session = new ContentSession(file, {
      read: () => Promise.resolve(file),
      write: (snapshot) => {
        writes.push(snapshot)
        return Promise.resolve({ ...file, contentRevision: 2, inlineContent: snapshot })
      },
    })
    const drafts = new NotebookDrafts()
    drafts.mark('json', {})
    session.markDirty(drafts.value(content))
    drafts.mark('json', undefined)
    session.markDirty(drafts.value(content))
    expect(drafts.canLeave()).toBe(false)
    expect(drafts.canSave()).toBe(false)
    await expect(session.save(content)).rejects.toBeInstanceOf(InvalidContentError)
    expect(writes).toEqual([])
    expect(session.snapshot().dirty).toBe(true)
    drafts.mark('json', { corrected: true })
    const corrected: NotebookContent = {
      ...content,
      tabs: [{ id: 'json', title: 'JSON', type: 'json', content: { corrected: true } }],
    }
    session.markDirty(drafts.value(corrected))
    expect(drafts.canLeave()).toBe(true)
    expect(drafts.canSave()).toBe(true)
    await session.save(corrected)
    expect(writes).toEqual([corrected])
    expect(session.snapshot().dirty).toBe(false)
    expect(session.snapshot().invalid).toBe(false)
  })
})
