import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { createContext, useCallback, useContext, useEffect, useRef, useState, useMemo } from 'react'
import {
  FileJson,
  FilePlus,
  FolderPlus,
  Hash,
  NotebookTabs,
  Shapes,
  Table,
  Sheet as SheetIcon,
  Upload,
  ChevronRight,
  Folder,
  FolderOpen,
  Pencil,
  Trash2,
  Download,
  History,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  LayoutGrid,
  List as ListIcon,
  Plus,
  HardDrive,
} from 'lucide-react'
import type { DriveEditableKind } from '@/types/drive'
import { surfaceIcon } from '@/routes/drive/surfaceIcon'
import { type RowMenuItem, RowMenu } from '@/routes/drive/tree/RowMenu'
import { type TreeActions, useTreeActions } from '@/routes/drive/tree/useTreeActions'
import { type SearchTree, buildSearchTree } from '@/routes/drive/tree/searchTree'
import {
  DRAG_EXPAND_MS,
  TREE_ITEM_MIME,
  decodeDragItem,
  dropPositionFor,
  type DragItem,
  type DropPosition,
  encodeDragItem,
  blockedDropTargets,
  blockedSiblingTargets,
} from '@/routes/drive/tree/treeDnd'
import { EXPORTABLE_SURFACES, runExport } from '@/routes/drive/exportAction'
import {
  useDriveChildren,
  useDriveStats,
  useAllDriveFolders,
  useDriveSearch,
} from '@/queries/driveQueries/driveQueries'
import { Trash } from '@/routes/drive/Trash'
import { useDriveView } from '@/routes/drive/driveView'
import { formatBytes } from '@/routes/drive/format'
import { useParams, useRouter, useSearchParams } from '@/routing/navigation'
import { driveHref, fileHref, parseFolder, parseQ } from '@/routing/search'
import { FileVersionsDialog } from '@/routes/drive/FileVersionsDialog'
import {
  expandPath,
  readExpanded,
  toggleExpanded,
  writeExpanded,
} from '@/routes/drive/tree/treeState'

const INDENT_PX = 12

interface TreeCtx {
  expanded: ReadonlySet<string>
  toggle: (id: string) => void
  expand: (id: string) => void
  currentFolderId: string
  currentFileId: string | null
  openFolder: (id: string) => void
  openFile: (id: string) => void
  openVersions: (id: string) => void
  actions: TreeActions
  dragging: DragItem | null
  blocked: ReadonlySet<string>
  siblingBlocked: ReadonlySet<string>
  searchTree: SearchTree | null
  beginDrag: (item: DragItem) => void
  endDrag: () => void
}

const Ctx = createContext<TreeCtx | null>(null)

const useTree = (): TreeCtx => {
  const { t: translate } = useTranslation()
  const ctx = useContext(Ctx)
  if (!ctx) throw new TranslatedError(translate('errors.treeProviderMissing'))
  return ctx
}

interface DropTargetProps {
  onDragOver: (e: React.DragEvent) => void
  onDragLeave: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}

type DragMode = 'item' | 'files' | null

const dragModeOf = (e: React.DragEvent): DragMode => {
  const types = e.dataTransfer.types
  if (types.includes(TREE_ITEM_MIME)) return 'item'
  if (types.includes('Files')) return 'files'
  return null
}

interface DropTargetOpts {
  rowKind: 'folder' | 'file'
  parentId: string
  canNest: boolean
  isOpen?: boolean
}

const useDropTarget = (
  rowId: string,
  opts: DropTargetOpts
): DropTargetProps & { over: DropPosition | null } => {
  const { rowKind, parentId, canNest, isOpen = false } = opts
  const { dragging, blocked, siblingBlocked, expand, endDrag, actions } = useTree()
  const [over, setOver] = useState<DropPosition | null>(null)
  const hoverRef = useRef(false)
  const timerRef = useRef<number | null>(null)

  const positionFor = useCallback(
    (e: React.DragEvent): DropPosition | null => {
      if (!dragging) return null
      const canSibling = dragging.kind === rowKind && !siblingBlocked.has(rowId)
      const canInside = canNest && !blocked.has(rowId)
      if (!canSibling && !canInside) return null
      if (!canSibling) return 'inside'

      const rect = e.currentTarget.getBoundingClientRect()
      return dropPositionFor(e.clientY - rect.top, rect.height, canInside)
    },
    [dragging, rowKind, rowId, siblingBlocked, blocked, canNest]
  )

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const reset = useCallback(() => {
    setOver(null)
    hoverRef.current = false
    clearTimer()
  }, [clearTimer])

  const onDragOver = useCallback(
    (e: React.DragEvent) => {
      const mode = dragModeOf(e)
      if (mode === null) return undefined

      const accepted: DropPosition | null =
        mode === 'files' ? (canNest ? 'inside' : null) : positionFor(e)

      if (accepted === null) {
        setOver(null)
        return undefined
      }

      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = mode === 'files' ? 'copy' : 'move'
      setOver(accepted)
      hoverRef.current = accepted === 'inside'

      if (accepted !== 'inside') {
        clearTimer()
        return undefined
      }
      if (canNest && !isOpen && timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          if (hoverRef.current) expand(rowId)
        }, DRAG_EXPAND_MS)
      }
    },
    [positionFor, canNest, isOpen, expand, rowId, clearTimer]
  )

  const onDragLeave = useCallback(
    (e: React.DragEvent) => {
      const entering = e.relatedTarget
      if (entering instanceof Node && e.currentTarget.contains(entering)) return undefined
      reset()
    },
    [reset]
  )

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      const mode = dragModeOf(e)
      if (mode === null) return undefined

      const position = mode === 'files' ? (canNest ? 'inside' : null) : positionFor(e)
      if (position === null) return undefined

      e.preventDefault()
      e.stopPropagation()
      reset()

      if (mode === 'files') {
        actions.upload(rowId, Array.from(e.dataTransfer.files))
        return undefined
      }

      endDrag()
      const item = decodeDragItem(e.dataTransfer.getData(TREE_ITEM_MIME))
      if (!item) return undefined

      if (position === 'inside') {
        if (blocked.has(rowId)) return undefined
        actions.move(item, rowId)
        return undefined
      }
      if (siblingBlocked.has(rowId)) return undefined
      actions.reorder(item, rowId, parentId, position)
    },
    [positionFor, canNest, reset, endDrag, blocked, siblingBlocked, rowId, parentId, actions]
  )

  return { over, onDragOver, onDragLeave, onDrop }
}

const NEW_FILE_KINDS: readonly {
  key: string
  label: string
  Icon: RowMenuItem['Icon']
  kind: DriveEditableKind
}[] = [
  { key: 'notebook', label: i18n.t('fileTypes.notebook'), Icon: NotebookTabs, kind: 'notebook' },
  { key: 'document', label: i18n.t('fileTypes.document'), Icon: FilePlus, kind: 'word' },
  { key: 'sheet', label: i18n.t('fileTypes.sheet'), Icon: SheetIcon, kind: 'excel' },
  { key: 'csv', label: i18n.t('fileTypes.csv'), Icon: Table, kind: 'csv' },
  { key: 'diagram', label: i18n.t('fileTypes.diagram'), Icon: Shapes, kind: 'diagram' },
  { key: 'markdown', label: i18n.t('fileTypes.markdown'), Icon: Hash, kind: 'md' },
  { key: 'json', label: i18n.t('fileTypes.json'), Icon: FileJson, kind: 'json' },
]

const pickFiles = (onPick: (files: File[]) => void): void => {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    if (files.length > 0) onPick(files)
  })
  input.click()
}

const createItems = (folderId: string, actions: TreeActions): RowMenuItem[] => [
  {
    key: 'new-folder',
    label: i18n.t('defaults.newFolder'),
    Icon: FolderPlus,
    run: () => {
      actions.newFolder(folderId)
    },
  },
  ...NEW_FILE_KINDS.map(({ key, label, Icon, kind }, i) => ({
    key,
    label,
    Icon,
    run: () => {
      actions.newFile(folderId, kind)
    },
    ...(i === 0 ? { separatorBefore: true } : {}),
  })),
  {
    key: 'upload',
    label: i18n.t('tree.uploadFiles'),
    Icon: Upload,
    separatorBefore: true,
    run: () => {
      pickFiles((files) => {
        actions.upload(folderId, files)
      })
    },
  },
]

const OVER_CLASS: Record<DropPosition, string> = {
  inside: 'ring-1 ring-primary ring-inset bg-primary/10',
  before: 'shadow-[inset_0_2px_0_0_var(--color-primary)]',
  after: 'shadow-[inset_0_-2px_0_0_var(--color-primary)]',
}

const rowClass = (
  selected: boolean,
  opts: { over?: DropPosition | null; lifted?: boolean; dimmed?: boolean } = {}
): string =>
  [
    'group flex w-full items-center gap-1.5 rounded-md py-1 pr-1 text-left text-sm',
    'cursor-pointer transition-colors',
    selected
      ? 'bg-primary/15 text-textPrimary'
      : 'text-textSecondary hover:bg-surfaceLight/60 hover:text-textPrimary',
    opts.over ? OVER_CLASS[opts.over] : '',
    opts.lifted || opts.dimmed ? 'opacity-40' : '',
  ]
    .filter(Boolean)
    .join(' ')

const RenameInput = ({ actions }: { actions: TreeActions }) => (
  <input
    type="text"
    autoFocus
    value={actions.draft}
    onChange={(e) => {
      actions.setDraft(e.target.value)
    }}
    onKeyDown={(e) => {
      if (e.key === 'Enter') actions.commitRename()
      if (e.key === 'Escape') actions.cancelRename()
    }}
    onBlur={actions.commitRename}
    className="h-6 min-w-0 flex-1 cursor-text rounded border border-primary bg-background px-1 text-sm text-textPrimary outline-none"
  />
)

interface FolderRowProps {
  id: string
  name: string
  parentId: string
  depth: number
}

const FolderRow = ({ id, name, parentId, depth }: FolderRowProps) => {
  const { t: translate } = useTranslation()
  const {
    expanded,
    toggle,
    currentFolderId,
    openFolder,
    actions,
    dragging,
    blocked,
    siblingBlocked,
    beginDrag,
    endDrag,
    searchTree,
  } = useTree()
  const isOpen = searchTree !== null || expanded.has(id)
  const selected = currentFolderId === id
  const isRenaming = actions.renaming?.kind === 'folder' && actions.renaming.id === id
  const { over, onDragOver, onDragLeave, onDrop } = useDropTarget(id, {
    rowKind: 'folder',
    parentId,
    canNest: true,
    isOpen,
  })
  const dimmed =
    dragging !== null && dragging.id !== id && blocked.has(id) && siblingBlocked.has(id)

  const onDragStart = useCallback(
    (e: React.DragEvent) => {
      e.stopPropagation()
      const item: DragItem = { kind: 'folder', id, parentId }
      e.dataTransfer.setData(TREE_ITEM_MIME, encodeDragItem(item))
      e.dataTransfer.effectAllowed = 'move'
      beginDrag(item)
    },
    [id, parentId, beginDrag]
  )

  const items: RowMenuItem[] = [
    ...createItems(id, actions),

    ...[
      {
        key: 'rename',
        label: translate('common.rename'),
        Icon: Pencil,
        separatorBefore: true,
        run: () => {
          actions.startRename('folder', id, name)
        },
      },
    ],

    ...[
      {
        key: 'delete',
        label: translate('tree.moveToTrash'),
        Icon: Trash2,
        danger: true,
        run: () => {
          actions.remove('folder', id, name)
        },
      },
    ],
  ]

  return (
    <>
      <div
        className={rowClass(selected, { over, lifted: dragging?.id === id, dimmed })}
        style={{ paddingLeft: depth * INDENT_PX + 4 }}
        onClick={(e) => {
          if (isRenaming || e.detail > 1) return undefined
          openFolder(id)
        }}
        draggable={!isRenaming && searchTree === null}
        onDragStart={onDragStart}
        onDragEnd={endDrag}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <button
          type="button"
          aria-label={
            isOpen
              ? translate('tree.collapseFolder', { name })
              : translate('tree.expandFolder', { name })
          }
          aria-expanded={isOpen}
          className="shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary"
          onClick={(e) => {
            e.stopPropagation()
            toggle(id)
          }}
        >
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-90' : ''}`}
          />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className="shrink-0 rounded text-accent hover:text-primary"
          onClick={(e) => {
            e.stopPropagation()
            toggle(id)
          }}
        >
          {isOpen ? (
            <FolderOpen className="h-4 w-4 shrink-0" />
          ) : (
            <Folder className="h-4 w-4 shrink-0" />
          )}
        </button>
        {isRenaming ? (
          <RenameInput actions={actions} />
        ) : (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 truncate py-0.5 text-left"
              onDoubleClick={() => {
                actions.startRename('folder', id, name)
              }}
              title={translate('common.doubleClickToRename', { name })}
            >
              {name}
            </button>
            <RowMenu label={translate('tree.actionsFor', { name })} items={items} />
          </>
        )}
      </div>
      {isOpen && <TreeLevel folderId={id} depth={depth + 1} />}
    </>
  )
}

interface FileRowProps {
  id: string
  name: string
  parentId: string
  surface: Parameters<typeof surfaceIcon>[0]
  depth: number
}

const FileRow = ({ id, name, parentId, surface, depth }: FileRowProps) => {
  const { t: translate } = useTranslation()
  const {
    currentFileId,
    openFile,
    openVersions,
    actions,
    dragging,
    siblingBlocked,
    searchTree,
    beginDrag,
    endDrag,
  } = useTree()
  const isRenaming = actions.renaming?.kind === 'file' && actions.renaming.id === id
  const { over, onDragOver, onDragLeave, onDrop } = useDropTarget(id, {
    rowKind: 'file',
    parentId,
    canNest: false,
  })
  const dimmed = dragging !== null && dragging.id !== id && siblingBlocked.has(parentId)

  const onDragStart = useCallback(
    (e: React.DragEvent) => {
      e.stopPropagation()
      const item: DragItem = { kind: 'file', id, parentId }
      e.dataTransfer.setData(TREE_ITEM_MIME, encodeDragItem(item))
      e.dataTransfer.effectAllowed = 'move'
      beginDrag(item)
    },
    [id, parentId, beginDrag]
  )

  const items: RowMenuItem[] = [
    {
      key: 'versions',
      label: translate('common.versions'),
      Icon: History,
      run: () => {
        openVersions(id)
      },
    },
    ...[
      {
        key: 'rename',
        label: translate('common.rename'),
        Icon: Pencil,
        run: () => {
          actions.startRename('file', id, name)
        },
      },
    ],
    ...(EXPORTABLE_SURFACES.has(surface)
      ? [
          {
            key: 'export',
            label: translate('common.download'),
            Icon: Download,
            run: () => void runExport(id),
          },
        ]
      : []),
    ...[
      {
        key: 'delete',
        label: translate('tree.moveToTrash'),
        Icon: Trash2,
        danger: true,
        separatorBefore: true,
        run: () => {
          actions.remove('file', id, name)
        },
      },
    ],
  ]

  return (
    <div
      className={rowClass(currentFileId === id, { over, lifted: dragging?.id === id, dimmed })}
      style={{ paddingLeft: depth * INDENT_PX + 4 }}
      onClick={(e) => {
        if (isRenaming || e.detail > 1) return undefined
        openFile(id)
      }}
      draggable={!isRenaming && searchTree === null}
      onDragStart={onDragStart}
      onDragEnd={endDrag}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <span aria-hidden className="shrink-0 p-0.5">
        <ChevronRight className="h-3.5 w-3.5 opacity-0" />
      </span>
      <span className="shrink-0">{surfaceIcon(surface)}</span>
      {isRenaming ? (
        <RenameInput actions={actions} />
      ) : (
        <>
          <button
            type="button"
            className="min-w-0 flex-1 truncate py-0.5 text-left"
            onDoubleClick={() => {
              actions.startRename('file', id, name)
            }}
            title={translate('common.doubleClickToRename', { name })}
          >
            {name}
          </button>
          <RowMenu label={translate('tree.actionsFor', { name })} items={items} />
        </>
      )}
    </div>
  )
}

interface TreeLevelProps {
  folderId: string
  depth: number
}

const TreeLevel = ({ folderId, depth }: TreeLevelProps) => {
  const { searchTree } = useTree()
  const pad = { paddingLeft: depth * INDENT_PX + 25 }

  if (searchTree) {
    return <SearchLevel tree={searchTree} folderId={folderId} depth={depth} />
  }

  return <LazyLevel folderId={folderId} depth={depth} pad={pad} />
}

const SearchLevel = ({
  tree,
  folderId,
  depth,
}: {
  tree: SearchTree
  folderId: string
  depth: number
}) => (
  <>
    {(tree.folders.get(folderId) ?? []).map((f) => (
      <FolderRow key={f.id} id={f.id} name={f.name} parentId={folderId} depth={depth} />
    ))}
    {(tree.files.get(folderId) ?? []).map((f) => (
      <FileRow
        key={f.id}
        id={f.id}
        name={f.name}
        parentId={folderId}
        surface={f.surface}
        depth={depth}
      />
    ))}
  </>
)

const LazyLevel = ({
  folderId,
  depth,
  pad,
}: {
  folderId: string
  depth: number
  pad: { paddingLeft: number }
}) => {
  const { t: translate } = useTranslation()
  const { data, isPending, isError } = useDriveChildren(folderId)

  if (isPending) {
    return (
      <p className="py-1 text-xs text-textMuted" style={pad}>
        {translate('common.loading')}
      </p>
    )
  }
  if (isError) {
    return (
      <p className="py-1 text-xs text-danger" style={pad}>
        {translate('tree.couldNotLoad')}
      </p>
    )
  }

  const { folders, files } = data
  if (folders.length === 0 && files.length === 0) {
    return (
      <p className="py-1 text-xs text-textMuted" style={pad}>
        {translate('common.empty')}
      </p>
    )
  }

  return (
    <>
      {folders.map((f) => (
        <FolderRow key={f.id} id={f.id} name={f.name} parentId={folderId} depth={depth} />
      ))}
      {files.map((f) => (
        <FileRow
          key={f.id}
          id={f.id}
          name={f.name}
          parentId={folderId}
          surface={f.surface}
          depth={depth}
        />
      ))}
    </>
  )
}

const SidebarToolbar = () => {
  const { t: translate } = useTranslation()
  const { currentFolderId, actions } = useTree()
  const {
    viewMode,
    setViewMode,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
    trashOpen,
    openTrash,
    closeTrash,
  } = useDriveView()
  const stats = useDriveStats()
  const children = useDriveChildren(currentFolderId)

  const itemCount = (children.data?.folders.length ?? 0) + (children.data?.files.length ?? 0)

  const sortItems: RowMenuItem[] = (['name', 'modified', 'size'] as const).map((key) => {
    const active = sortBy === key
    return {
      key,
      label:
        key === 'modified'
          ? translate('common.modified')
          : key === 'size'
            ? translate('common.size')
            : translate('common.name'),
      Icon: active ? (sortDir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown,
      run: () => {
        if (active) setSortDir(sortDir === 'asc' ? 'desc' : 'asc')
        else setSortBy(key)
      },
    }
  })

  const toggleClass = (on: boolean): string =>
    `shrink-0 rounded p-1 ${
      on ? 'bg-surfaceLight text-textPrimary' : 'text-textMuted hover:text-textPrimary'
    }`

  return (
    <div className="shrink-0 border-b border-border px-3 py-2">
      <div className="flex items-center gap-2 text-[11px] text-textMuted">
        <span>{translate('common.itemCount', { count: itemCount })}</span>
        {stats.data && (
          <span
            title={translate('tree.stats', {
              folders: translate('common.folderCount', { count: stats.data.totalFolders }),
              files: translate('common.fileCount', { count: stats.data.totalFiles }),
            })}
          >
            · {formatBytes(stats.data.totalSizeBytes)}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-center gap-1">
        <button
          type="button"
          aria-label={translate('tree.cardsView')}
          title={translate('tree.cardsView')}
          onClick={() => {
            setViewMode('cards')
          }}
          className={toggleClass(viewMode === 'cards')}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label={translate('tree.tableView')}
          title={translate('tree.tableView')}
          onClick={() => {
            setViewMode('table')
          }}
          className={toggleClass(viewMode === 'table')}
        >
          <ListIcon className="h-3.5 w-3.5" />
        </button>
        <RowMenu
          label={translate('tree.sortBy')}
          title={translate('common.sort')}
          Icon={ArrowUpDown}
          alwaysVisible
          items={sortItems}
        />
        <div className="flex-1" />
        <RowMenu
          label={translate('tree.createAtTheTopLevel')}
          title={translate('tree.new')}
          Icon={Plus}
          alwaysVisible
          items={createItems('root', actions)}
        />
        {}
        {
          <button
            type="button"
            aria-label={translate('tree.openTrash')}
            title={translate('common.trash')}
            onClick={openTrash}
            className="shrink-0 rounded p-1 text-textMuted hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        }
      </div>
      {trashOpen && <Trash onClose={closeTrash} />}
    </div>
  )
}

export const DriveTree = () => {
  const { t: translate } = useTranslation()
  const [versionsId, setVersionsId] = useState<string | null>(null)
  const router = useRouter()

  const searchParams = useSearchParams()
  const params = useParams()
  const currentFolderId = parseFolder(searchParams) ?? 'root'
  const currentFileId = typeof params.id === 'string' ? params.id : null

  const query = parseQ(searchParams) ?? ''
  const searchActive = query.length > 0
  const searchResults = useDriveSearch({ q: query, limit: 200 }, searchActive)

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(readExpanded)

  useEffect(() => {
    writeExpanded(expanded)
  }, [expanded])

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => toggleExpanded(prev, id))
  }, [])

  const expand = useCallback((id: string) => {
    setExpanded((prev) => expandPath(prev, [id]))
  }, [])

  const actions = useTreeActions({ expand })

  const [dragging, setDragging] = useState<DragItem | null>(null)
  const beginDrag = useCallback((item: DragItem) => {
    setDragging(item)
  }, [])
  const endDrag = useCallback(() => {
    setDragging(null)
  }, [])

  const { data: allFolders } = useAllDriveFolders()
  const blocked = useMemo(
    () => blockedDropTargets(allFolders ?? [], dragging),
    [allFolders, dragging]
  )
  const searchTree = useMemo<SearchTree | null>(() => {
    if (!searchActive || !searchResults.data) return null
    return buildSearchTree(allFolders ?? [], searchResults.data.folders, searchResults.data.files)
  }, [searchActive, searchResults.data, allFolders])

  const siblingBlocked = useMemo(
    () => blockedSiblingTargets(allFolders ?? [], dragging),
    [allFolders, dragging]
  )

  const openFolder = useCallback(
    (id: string) => {
      router.push(driveHref(id))
    },
    [router]
  )

  const openFile = useCallback(
    (id: string) => {
      router.push(fileHref(id))
    },
    [router]
  )

  const { data: current } = useDriveChildren(currentFolderId)
  const ancestorIds = useMemo(() => (current?.breadcrumb ?? []).map((c) => c.id), [current])
  useEffect(() => {
    if (ancestorIds.length === 0) return undefined
    setExpanded((prev) => expandPath(prev, ancestorIds))
  }, [ancestorIds])

  const ctx = useMemo<TreeCtx>(
    () => ({
      expanded,
      toggle,
      expand,
      currentFolderId,
      currentFileId,
      openFolder,
      openFile,
      openVersions: setVersionsId,
      actions,
      dragging,
      blocked,
      siblingBlocked,
      searchTree,
      beginDrag,
      endDrag,
    }),
    [
      expanded,
      toggle,
      expand,
      currentFolderId,
      currentFileId,
      openFolder,
      openFile,
      setVersionsId,
      actions,
      dragging,
      blocked,
      siblingBlocked,
      searchTree,
      beginDrag,
      endDrag,
    ]
  )

  const [fileDragOver, setFileDragOver] = useState(false)
  const [rootZoneOver, setRootZoneOver] = useState(false)
  const fileDepth = useRef(0)

  const onPaneDragEnter = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return undefined
    e.preventDefault()
    e.stopPropagation()
    fileDepth.current += 1
    setFileDragOver(true)
  }, [])

  const onPaneDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return undefined
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }, [])

  const onPaneDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return undefined
    e.preventDefault()
    e.stopPropagation()
    fileDepth.current = Math.max(0, fileDepth.current - 1)
    if (fileDepth.current === 0) setFileDragOver(false)
  }, [])

  const onPaneDrop = useCallback(
    (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return undefined
      e.preventDefault()
      e.stopPropagation()
      fileDepth.current = 0
      setFileDragOver(false)
      const files = Array.from(e.dataTransfer.files)
      if (files.length > 0) actions.upload('root', files)
    },
    [actions]
  )

  const onRootZoneDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!dragging || dragging.parentId === 'root') return undefined
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      setRootZoneOver(true)
    },
    [dragging]
  )

  const onRootZoneDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setRootZoneOver(false)
      endDrag()
      const item = decodeDragItem(e.dataTransfer.getData(TREE_ITEM_MIME))
      if (!item || item.parentId === 'root') return undefined
      actions.move(item, 'root')
    },
    [endDrag, actions]
  )

  const rootOpen = expanded.has('root')

  return (
    <Ctx.Provider value={ctx}>
      <SidebarToolbar />
      <nav
        aria-label={translate('tree.driveTree')}
        className={`relative flex-1 overflow-auto px-2 py-3 ${
          fileDragOver ? 'ring-2 ring-primary ring-inset' : ''
        }`}
        onDragEnter={onPaneDragEnter}
        onDragOver={onPaneDragOver}
        onDragLeave={onPaneDragLeave}
        onDrop={onPaneDrop}
      >
        {searchTree?.matchCount === 0 ? (
          <p className="px-2 py-3 text-xs text-textMuted">{translate('tree.noMatchesInDrive')}</p>
        ) : (
          <>
            <RootRow open={rootOpen} />
            {rootOpen && <TreeLevel folderId="root" depth={1} />}
          </>
        )}

        {dragging !== null && (
          <div
            onDragOver={onRootZoneDragOver}
            onDragLeave={() => {
              setRootZoneOver(false)
            }}
            onDrop={onRootZoneDrop}
            className={`mt-2 rounded-md border border-dashed px-2 py-3 text-center text-xs transition-colors ${
              rootZoneOver
                ? 'border-primary bg-primary/10 text-textPrimary'
                : 'border-border text-textMuted'
            }`}
          >
            {translate('tree.dropHereForTopLevel')}
          </div>
        )}

        {fileDragOver && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/70 p-3">
            <p className="text-center text-xs text-textPrimary">
              {translate('tree.dropToUploadToDrive')}
              <span className="mt-1 block text-textMuted">
                {translate('tree.orAimAtAFolderRowToUploadIntoIt')}
              </span>
            </p>
          </div>
        )}
      </nav>
      {versionsId && (
        <FileVersionsDialog
          id={versionsId}
          onClose={() => {
            setVersionsId(null)
          }}
        />
      )}
    </Ctx.Provider>
  )
}

const RootRow = ({ open }: { open: boolean }) => {
  const { t: translate } = useTranslation()
  const { currentFolderId, toggle, openFolder, actions } = useTree()
  const { over, onDragOver, onDragLeave, onDrop } = useDropTarget('root', {
    rowKind: 'folder',
    parentId: 'root',
    canNest: true,
    isOpen: open,
  })

  return (
    <div
      className={rowClass(currentFolderId === 'root', { over })}
      style={{ paddingLeft: 4 }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        aria-label={open ? translate('tree.collapseDrive') : translate('tree.expandDrive')}
        aria-expanded={open}
        className="shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary"
        onClick={() => {
          toggle('root')
        }}
      >
        <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      <HardDrive className="h-4 w-4 shrink-0 text-primary" />
      <button
        type="button"
        className="min-w-0 flex-1 truncate py-0.5 text-left font-medium"
        onClick={() => {
          openFolder('root')
        }}
      >
        {translate('common.drive')}
      </button>
      <RowMenu label={translate('tree.actionsForDrive')} items={createItems('root', actions)} />
    </div>
  )
}
