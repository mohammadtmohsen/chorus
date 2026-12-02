import { describe, expect, it } from 'vitest'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { retainDetailFile } from './detailFile'

const file: DriveFileFull = {
  id: 'a'.repeat(24),
  folderId: null,
  name: 'Notebook',
  surface: 'notebook',
  mimeType: 'application/vnd.hub.notebook+json',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision: 2,
  revision: 3,
  hasInlineContent: true,
  inlineContent: { v: 1, tabs: [] },
}

describe('retainDetailFile', () => {
  it('keeps the mounted full file through a missing/refetch-error result', () => {
    expect(retainDetailFile(file.id, file, undefined)).toBe(file)
  })
  it('does not carry the prior editor into another file route or replace newer content with a late response', () => {
    expect(retainDetailFile('b'.repeat(24), file, undefined)).toBeUndefined()
    expect(retainDetailFile(file.id, file, { ...file, contentRevision: 1, revision: 1 })).toBe(file)
  })
})
