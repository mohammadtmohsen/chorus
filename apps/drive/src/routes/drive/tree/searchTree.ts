import type { DriveFolder, DriveSearchResultFile } from '@/types/drive'

export interface SearchTree {
  folders: ReadonlyMap<string, DriveFolder[]>
  files: ReadonlyMap<string, DriveSearchResultFile[]>
  matchCount: number
}

const push = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

export const buildSearchTree = (
  allFolders: readonly DriveFolder[],
  matchedFolders: readonly DriveFolder[],
  matchedFiles: readonly DriveSearchResultFile[]
): SearchTree => {
  const byId = new Map(allFolders.map((f) => [f.id, f]))

  const visible = new Set<string>()
  const reveal = (folderId: string | null): void => {
    let cursor = folderId
    const seen = new Set<string>()
    while (cursor && cursor !== 'root' && !seen.has(cursor)) {
      seen.add(cursor)
      visible.add(cursor)
      cursor = byId.get(cursor)?.parentId ?? null
    }
  }

  for (const f of matchedFolders) reveal(f.id)
  for (const f of matchedFiles) reveal(f.folderId)

  const folders = new Map<string, DriveFolder[]>()
  for (const folder of allFolders) {
    if (!visible.has(folder.id)) continue
    push(folders, folder.parentId ?? 'root', folder)
  }

  const files = new Map<string, DriveSearchResultFile[]>()
  for (const file of matchedFiles) {
    push(files, file.folderId ?? 'root', file)
  }

  return {
    folders,
    files,
    matchCount: matchedFolders.length + matchedFiles.length,
  }
}
