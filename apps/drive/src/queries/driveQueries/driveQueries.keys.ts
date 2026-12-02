export interface DriveSearchParams {
  q: string
  limit?: number
}

export const driveKeys = {
  all: () => ['drive'] as const,
  allFolders: () => [...driveKeys.all(), 'allFolders'] as const,
  children: (folderId: string, withCounts = false) =>
    [...driveKeys.all(), 'children', folderId, withCounts] as const,
  folder: (folderId: string) => [...driveKeys.all(), 'folder', folderId] as const,
  file: (fileId: string) => [...driveKeys.all(), 'file', fileId] as const,
  versions: (fileId: string) => [...driveKeys.all(), 'versions', fileId] as const,
  recent: (limit?: number) => [...driveKeys.all(), 'recent', limit] as const,
  search: (params: DriveSearchParams) => [...driveKeys.all(), 'search', params] as const,
  trash: () => [...driveKeys.all(), 'trash'] as const,
  stats: () => [...driveKeys.all(), 'stats'] as const,
} as const
