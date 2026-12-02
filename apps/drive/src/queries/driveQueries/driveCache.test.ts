import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { acceptFullFile, connectDriveCache } from './driveCache'
import { driveKeys } from './driveQueries.keys'
import { bus } from '@/storage/bus'

const file = (contentRevision: number): DriveFileFull => ({
  id: 'a'.repeat(24),
  folderId: null,
  name: 'note.md',
  surface: 'md',
  mimeType: 'text/markdown',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision,
  revision: contentRevision,
  inlineContent: `content ${String(contentRevision)}`,
})
describe('Drive cache', () => {
  it('does not replace a newer full file with a late save response', () => {
    const qc = new QueryClient()
    acceptFullFile(qc, file(3))
    acceptFullFile(qc, file(2))
    expect(qc.getQueryData<DriveFileFull>(driveKeys.file(file(3).id))?.contentRevision).toBe(3)
    qc.clear()
  })
  it('invalidates full content while editor routes are open and never mixes revisions', async () => {
    const qc = new QueryClient()
    const invalidated = vi.spyOn(qc, 'invalidateQueries')
    const cancelled = vi.spyOn(qc, 'cancelQueries').mockResolvedValue()
    acceptFullFile(qc, file(1))
    const stop = connectDriveCache(qc)
    bus.emit({ type: 'drive.file.updated', data: { ...file(2), contentChanged: true } })
    await Promise.resolve()
    expect(cancelled).toHaveBeenCalledWith({ queryKey: driveKeys.file(file(2).id), exact: true })
    expect(invalidated).toHaveBeenCalledWith({ queryKey: driveKeys.all() })
    expect(qc.getQueryData<DriveFileFull>(driveKeys.file(file(1).id))?.inlineContent).toBe(
      'content 1'
    )
    stop()
    qc.clear()
  })
})
