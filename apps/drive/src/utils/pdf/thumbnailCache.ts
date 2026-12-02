export type ThumbnailKind = 'pdf' | 'image'
const thumbnails = new Map<string, Blob>()
const key = (kind: ThumbnailKind, id: string, revision: number): string =>
  `${kind}:${id}:${String(revision)}`

export const getCachedThumbnail = (
  kind: ThumbnailKind,
  id: string,
  revision: number
): Promise<Blob | null> => Promise.resolve(thumbnails.get(key(kind, id, revision)) ?? null)
export const setCachedThumbnail = (
  kind: ThumbnailKind,
  id: string,
  revision: number,
  blob: Blob
): Promise<void> => {
  thumbnails.set(key(kind, id, revision), blob)
  if (thumbnails.size > 120) {
    const oldest = thumbnails.keys().next().value
    if (oldest !== undefined) thumbnails.delete(oldest)
  }
  return Promise.resolve()
}
