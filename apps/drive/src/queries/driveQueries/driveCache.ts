import type { QueryClient } from '@tanstack/react-query'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { on } from '@/storage/bus'
import { driveKeys } from './driveQueries.keys'

export const acceptFullFile = (qc: QueryClient, file: DriveFileFull): void => {
  qc.setQueryData<DriveFileFull>(driveKeys.file(file.id), (old) => {
    if (old && (old.contentRevision ?? 0) > (file.contentRevision ?? 0)) return old
    if (
      old &&
      (old.contentRevision ?? 0) === (file.contentRevision ?? 0) &&
      (old.revision ?? 0) > (file.revision ?? 0)
    )
      return old
    return file
  })
}

export const connectDriveCache = (qc: QueryClient): (() => void) => {
  const invalidate = (): void => {
    void qc.invalidateQueries({ queryKey: driveKeys.all() })
  }
  const stops = [
    on('drive.folder.created', invalidate),
    on('drive.folder.updated', invalidate),
    on('drive.folder.deleted', invalidate),
    on('drive.file.created', invalidate),
    on('drive.file.deleted', invalidate),
    on('drive.file.moved', invalidate),
    on('drive.file.updated', (file) => {
      if (file.contentChanged) {
        void qc.cancelQueries({ queryKey: driveKeys.file(file.id), exact: true }).then(invalidate)
        return
      }
      qc.setQueryData<DriveFileFull>(driveKeys.file(file.id), (old) => {
        if (!old || (file.contentRevision ?? 0) !== (old.contentRevision ?? 0)) return old
        if ((file.revision ?? 0) < (old.revision ?? 0)) return old
        const { contentChanged: _contentChanged, ...metadata } = file
        return { ...old, ...metadata }
      })
      invalidate()
    }),
  ]
  return () => {
    for (const stop of stops) stop()
  }
}
