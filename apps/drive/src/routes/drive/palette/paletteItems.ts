import i18n from '@/i18n'
import type {
  DriveEditableKind,
  DriveFile,
  DriveFolder,
  DriveSearchResultFile,
  DriveSurface,
} from '@/types/drive'

export type PaletteIcon =
  | 'folderPlus'
  | 'notebook'
  | 'document'
  | 'sheet'
  | 'csv'
  | 'diagram'
  | 'markdown'
  | 'json'
  | 'upload'
  | 'drive'
  | 'trash'

export type PaletteRun =
  | { type: 'newFolder' }
  | { type: 'newFile'; kind: DriveEditableKind }
  | { type: 'upload' }
  | { type: 'goDrive' }
  | { type: 'openTrash' }

export interface PaletteAction {
  id: string
  label: string
  icon: PaletteIcon
  keywords: string
  run: PaletteRun
}

export const ACTION_COLUMNS = 3

export type PaletteSection = 'Recent' | 'Files' | 'Folders' | 'Actions'

export type PaletteItem =
  | {
      kind: 'file'
      key: string
      section: 'Recent' | 'Files'
      id: string
      label: string
      hint: string
      surface: DriveSurface
      snippet?: string
    }
  | {
      kind: 'folder'
      key: string
      section: 'Folders'
      id: string
      label: string
      hint: string
    }
  | {
      kind: 'action'
      key: string
      section: 'Actions'
      action: PaletteAction
    }

export type PaletteActionItem = Extract<PaletteItem, { kind: 'action' }>
export type PaletteRowItem = Exclude<PaletteItem, PaletteActionItem>

const NEW_FILE_ACTIONS: readonly PaletteAction[] = [
  {
    id: 'new-notebook',
    label: i18n.t('palette.newNotebook'),
    icon: 'notebook',
    keywords: i18n.t('palette.createMakeTabs'),
    run: { type: 'newFile', kind: 'notebook' },
  },
  {
    id: 'new-document',
    label: i18n.t('palette.newDocument'),
    icon: 'document',
    keywords: i18n.t('palette.createMakeWordDocxText'),
    run: { type: 'newFile', kind: 'word' },
  },
  {
    id: 'new-sheet',
    label: i18n.t('palette.newSheet'),
    icon: 'sheet',
    keywords: i18n.t('palette.createMakeExcelSpreadsheetXlsx'),
    run: { type: 'newFile', kind: 'excel' },
  },
  {
    id: 'new-csv',
    label: i18n.t('palette.newCsv'),
    icon: 'csv',
    keywords: i18n.t('palette.createMakeTableComma'),
    run: { type: 'newFile', kind: 'csv' },
  },
  {
    id: 'new-diagram',
    label: i18n.t('palette.newDiagram'),
    icon: 'diagram',
    keywords: i18n.t('palette.createMakeExcalidrawDrawCanvas'),
    run: { type: 'newFile', kind: 'diagram' },
  },
  {
    id: 'new-markdown',
    label: i18n.t('palette.newMarkdown'),
    icon: 'markdown',
    keywords: i18n.t('palette.createMakeMdNotes'),
    run: { type: 'newFile', kind: 'md' },
  },
  {
    id: 'new-json',
    label: i18n.t('palette.newJson'),
    icon: 'json',
    keywords: i18n.t('palette.createMakeData'),
    run: { type: 'newFile', kind: 'json' },
  },
]

const MORE_ACTIONS: readonly PaletteAction[] = [
  {
    id: 'open-trash',
    label: i18n.t('palette.openTrash'),
    icon: 'trash',
    keywords: i18n.t('palette.deletedBinRestorePurge'),
    run: { type: 'openTrash' },
  },
]

export const buildActions = (): PaletteAction[] => [
  {
    id: 'new-folder',
    label: i18n.t('defaults.newFolder'),
    icon: 'folderPlus',
    keywords: i18n.t('palette.createMakeDirectory'),
    run: { type: 'newFolder' },
  },
  ...NEW_FILE_ACTIONS,
  {
    id: 'upload',
    label: i18n.t('palette.uploadFiles'),
    icon: 'upload',
    keywords: i18n.t('palette.addImportAttach'),
    run: { type: 'upload' },
  },
  {
    id: 'go-drive',
    label: i18n.t('palette.goToDrive'),
    icon: 'drive',
    keywords: i18n.t('palette.rootHomeTopLevel'),
    run: { type: 'goDrive' },
  },
  ...MORE_ACTIONS,
]

export const tokenize = (q: string): string[] =>
  q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0)

export const matchActions = (
  actions: readonly PaletteAction[],
  tokens: readonly string[]
): PaletteAction[] => {
  if (tokens.length === 0) return [...actions]
  return actions.filter((a) => {
    const haystack = `${a.label} ${a.keywords}`.toLowerCase()
    return tokens.every((t) => haystack.includes(t))
  })
}

export const folderPathLabel = (
  byId: ReadonlyMap<string, DriveFolder>,
  folderId: string | null
): string => {
  const parts: string[] = []
  const seen = new Set<string>()
  let cursor = folderId
  while (cursor && cursor !== 'root' && !seen.has(cursor)) {
    seen.add(cursor)
    const folder = byId.get(cursor)
    if (!folder) break
    parts.unshift(folder.name)
    cursor = folder.parentId
  }
  return [i18n.t('common.drive'), ...parts].join(' / ')
}

export interface BuildItemsInput {
  tokens: readonly string[]
  actions: readonly PaletteAction[]
  allFolders: readonly DriveFolder[]
  matchedFolders: readonly DriveFolder[]
  matchedFiles: readonly DriveSearchResultFile[]
  recent: readonly DriveFile[]
}

export const buildItems = (input: BuildItemsInput): PaletteItem[] => {
  const { tokens, actions, allFolders, matchedFolders, matchedFiles, recent } = input
  const byId = new Map(allFolders.map((f) => [f.id, f]))
  const searching = tokens.length > 0

  const fileItem = (
    file: DriveFile | DriveSearchResultFile,
    section: 'Recent' | 'Files'
  ): PaletteItem => {
    const snippet = 'snippet' in file ? file.snippet : undefined
    return {
      kind: 'file',
      key: `file:${file.id}`,
      section,
      id: file.id,
      label: file.name,
      hint: folderPathLabel(byId, file.folderId),
      surface: file.surface,
      ...(snippet ? { snippet } : {}),
    }
  }

  const files: PaletteItem[] = searching
    ? matchedFiles.map((f) => fileItem(f, 'Files'))
    : recent.map((f) => fileItem(f, 'Recent'))

  const folders: PaletteItem[] = searching
    ? matchedFolders.map((folder) => ({
        kind: 'folder',
        key: `folder:${folder.id}`,
        section: 'Folders',
        id: folder.id,
        label: folder.name,
        hint: folderPathLabel(byId, folder.parentId),
      }))
    : []

  const commands: PaletteItem[] = matchActions(actions, tokens).map((action) => ({
    kind: 'action',
    key: `action:${action.id}`,
    section: 'Actions',
    action,
  }))

  return [...files, ...folders, ...commands]
}

export type PaletteMove = 'up' | 'down' | 'left' | 'right'

export interface PaletteLayout {
  length: number
  actionStart: number
  columns: number
}

export const actionStartOf = (items: readonly PaletteItem[]): number => {
  const idx = items.findIndex((item) => item.kind === 'action')
  return idx === -1 ? items.length : idx
}

export const moveIndex = (current: number, dir: PaletteMove, layout: PaletteLayout): number => {
  const { length, actionStart, columns } = layout
  if (length === 0) return 0

  const index = Math.max(0, Math.min(length - 1, current))

  if (index < actionStart) {
    if (dir === 'up') return Math.max(0, index - 1)
    if (dir === 'down') return Math.min(length - 1, index + 1)
    return index
  }

  const rel = index - actionStart
  const lastRel = length - 1 - actionStart

  switch (dir) {
    case 'left':
      return rel % columns === 0 ? index : index - 1
    case 'right':
      return rel % columns === columns - 1 || rel === lastRel ? index : index + 1
    case 'down':
      return rel + columns > lastRel ? index : index + columns
    case 'up':
      if (rel >= columns) return index - columns
      return actionStart > 0 ? actionStart - 1 : index
  }
}
