import type { DriveFileFull } from '@chorus/drive-protocol'

export const retainDetailFile = (
  id: string,
  cached: DriveFileFull | undefined,
  incoming: DriveFileFull | undefined
): DriveFileFull | undefined => {
  const previous = cached?.id === id ? cached : undefined
  if (incoming?.id !== id) return previous
  if (previous && (previous.contentRevision ?? 0) > (incoming.contentRevision ?? 0)) return previous
  if (
    previous &&
    (previous.contentRevision ?? 0) === (incoming.contentRevision ?? 0) &&
    (previous.revision ?? 0) > (incoming.revision ?? 0)
  )
    return previous
  return incoming
}
