import { useTranslation } from 'react-i18next'
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useRef,
  useMemo,
} from 'react'
import {
  FileJson,
  FileText,
  FileType,
  Folder as FolderIcon,
  Hash,
  Image as ImageIcon,
  Shapes,
  Sheet as SheetIcon,
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
} from 'lucide-react'
import type { NotebookContent, NotebookTab, NotebookTabType } from '@/types/drive'
import {
  type MovePosition,
  TAB_TYPES,
  TAB_TYPE_LABEL,
  isContainerTab,
  invalidDropTargets,
} from '@/routes/drive/editors/notebook/notebookTree'
import { createPortal } from 'react-dom'
import { Tooltip } from '@/components/ui'

const TYPE_ICON: Record<NotebookTabType, typeof FileText> = {
  word: FileText,
  excel: SheetIcon,
  diagram: Shapes,
  md: Hash,
  json: FileJson,
  pdf: FileType,
  image: ImageIcon,
  folder: FolderIcon,
}

const MENU_WIDTH = 176

const MENU_ROW_H = 32

const DRAG_EXPAND_MS = 700

interface TypeMenuProps {
  anchorEl: HTMLElement | null
  onPick: (type: NotebookTabType) => void
  onClose: () => void
}

const TypeMenu = ({ anchorEl, onPick, onClose }: TypeMenuProps) => {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!anchorEl) return undefined
    const r = anchorEl.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const estH = TAB_TYPES.length * MENU_ROW_H + 8
    let left = r.left
    if (left + MENU_WIDTH > vw - 8) left = Math.max(8, vw - MENU_WIDTH - 8)
    let top = r.bottom + 4
    if (top + estH > vh - 8) top = Math.max(8, r.top - estH - 4)
    setPos({ top, left })
  }, [anchorEl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  if (!pos) return null

  const stop = (e: React.MouseEvent): void => {
    e.stopPropagation()
  }

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-60"
        onClick={(e) => {
          stop(e)
          onClose()
        }}
        aria-hidden
      />
      <div
        style={{ position: 'fixed', top: pos.top, left: pos.left, width: MENU_WIDTH }}
        className="z-61 overflow-hidden rounded-md border border-border bg-surface shadow-lg"
        onClick={stop}
      >
        {TAB_TYPES.map((type) => {
          const Icon = TYPE_ICON[type]
          return (
            <button
              key={type}
              type="button"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-textSecondary hover:bg-surfaceLight hover:text-textPrimary"
              onClick={(e) => {
                stop(e)
                onPick(type)
                onClose()
              }}
            >
              <Icon className="h-4 w-4" />
              {TAB_TYPE_LABEL[type]}
            </button>
          )
        })}
      </div>
    </>,
    document.body
  )
}

interface TabRowProps {
  tab: NotebookTab
  depth: number
  activeTabId: string
  onSelect: (id: string) => void
  onAddChild: (refId: string, type: NotebookTabType) => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
  onToggleCollapse: (id: string) => void
  onMove: (dragId: string, targetId: string, position: MovePosition) => void
  blockedIds: Set<string>
  onDragStartTab: (id: string) => void
  onDragEndTab: () => void
}

const TabRow = ({
  tab,
  depth,
  activeTabId,
  onSelect,
  onAddChild,
  onRename,
  onDelete,
  onToggleCollapse,
  onMove,
  blockedIds,
  onDragStartTab,
  onDragEndTab,
}: TabRowProps) => {
  const { t: translate } = useTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [dropPos, setDropPos] = useState<MovePosition | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(tab.title)
  const rowRef = useRef<HTMLDivElement>(null)
  const addBtnRef = useRef<HTMLButtonElement>(null)
  const dragHoverRef = useRef(false)
  const expandTimerRef = useRef<number | null>(null)

  const clearExpandTimer = useCallback(() => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current)
      expandTimerRef.current = null
    }
  }, [])

  useEffect(() => clearExpandTimer, [clearExpandTimer])
  const Icon = TYPE_ICON[tab.type]
  const hasChildren = Boolean(tab.children?.length)
  const isContainer = isContainerTab(tab.type)
  const active = tab.id === activeTabId
  const showCaret = hasChildren || isContainer

  const startRename = useCallback(() => {
    setDraft(tab.title)
    setEditing(true)
  }, [tab.title])

  const commitRename = useCallback(() => {
    const next = draft.trim()
    setEditing(false)
    if (next && next !== tab.title) onRename(tab.id, next)
  }, [draft, tab.id, tab.title, onRename])

  const blocked = blockedIds.has(tab.id)

  const onDragStart = useCallback(
    (e: React.DragEvent) => {
      e.stopPropagation()
      e.dataTransfer.setData('text/hub-tab', tab.id)
      e.dataTransfer.effectAllowed = 'move'
      onDragStartTab(tab.id)
    },
    [tab.id, onDragStartTab]
  )

  const computePos = useCallback((e: React.DragEvent): MovePosition => {
    const el = rowRef.current
    if (!el) return 'after'
    const rect = el.getBoundingClientRect()
    const y = e.clientY - rect.top
    if (y < rect.height * 0.3) return 'before'
    if (y > rect.height * 0.7) return 'after'
    return 'inside'
  }, [])

  const onDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('text/hub-tab')) return undefined
      if (blocked) {
        setDropPos(null)
        return undefined
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setDropPos(computePos(e))

      dragHoverRef.current = true
      if (isContainer && tab.collapsed && expandTimerRef.current === null) {
        expandTimerRef.current = window.setTimeout(() => {
          expandTimerRef.current = null
          if (dragHoverRef.current) onToggleCollapse(tab.id)
        }, DRAG_EXPAND_MS)
      }
    },
    [computePos, blocked, isContainer, tab.collapsed, tab.id, onToggleCollapse]
  )

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      const dragId = e.dataTransfer.getData('text/hub-tab')
      if (!dragId) {
        setDropPos(null)
        return undefined
      }
      e.preventDefault()
      e.stopPropagation()
      const pos = computePos(e)
      setDropPos(null)
      dragHoverRef.current = false
      clearExpandTimer()
      onDragEndTab()
      if (blocked) return undefined
      if (dragId !== tab.id) onMove(dragId, tab.id, pos)
    },
    [computePos, onMove, tab.id, blocked, onDragEndTab, clearExpandTimer]
  )

  const handleDragEnd = useCallback(() => {
    dragHoverRef.current = false
    clearExpandTimer()
    onDragEndTab()
  }, [clearExpandTimer, onDragEndTab])

  return (
    <div>
      <div
        ref={rowRef}
        draggable
        onDragStart={onDragStart}
        onDragEnd={handleDragEnd}
        onDragOver={onDragOver}
        onDragLeave={() => {
          dragHoverRef.current = false
          setDropPos(null)
        }}
        onDrop={onDrop}
        onClick={
          isContainer
            ? undefined
            : () => {
                onSelect(tab.id)
              }
        }
        className={`group relative flex items-center gap-1 rounded-md py-1 pr-1 text-sm transition ${
          isContainer ? 'cursor-default' : 'cursor-pointer'
        } ${
          active ? 'bg-primary/15 text-textPrimary' : 'text-textSecondary hover:bg-surfaceLight'
        } ${dropPos === 'inside' ? 'ring-1 ring-inset ring-primary' : ''} ${
          blocked ? 'opacity-40' : ''
        }`}
        style={{ paddingLeft: `${String(depth * 14 + 4)}px` }}
      >
        {dropPos === 'before' && (
          <span className="pointer-events-none absolute left-2 right-1 top-0 h-0.5 rounded bg-primary" />
        )}
        {dropPos === 'after' && (
          <span className="pointer-events-none absolute bottom-0 left-2 right-1 h-0.5 rounded bg-primary" />
        )}
        <button
          type="button"
          aria-label={
            showCaret
              ? tab.collapsed
                ? translate('common.expand')
                : translate('common.collapse')
              : translate('notebook.noChildren')
          }
          className={`flex h-4 w-4 shrink-0 items-center justify-center ${
            showCaret ? 'text-textMuted hover:text-textPrimary' : 'opacity-0'
          }`}
          onClick={(e) => {
            e.stopPropagation()
            if (showCaret) onToggleCollapse(tab.id)
          }}
        >
          {tab.collapsed ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
        {isContainer ? (
          <button
            type="button"
            aria-label={tab.collapsed ? translate('common.expand') : translate('common.collapse')}
            className="flex shrink-0 items-center text-textMuted transition hover:text-textPrimary"
            onClick={(e) => {
              e.stopPropagation()
              onToggleCollapse(tab.id)
            }}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        ) : (
          <Icon className="h-3.5 w-3.5 shrink-0" />
        )}
        {editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
            }}
            onClick={(e) => {
              e.stopPropagation()
            }}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setEditing(false)
              }
            }}
            className="min-w-0 flex-1 rounded border border-primary/40 bg-background px-1 py-0 text-sm text-textPrimary outline-none"
          />
        ) : (
          <span
            className={`flex-1 truncate ${isContainer ? 'cursor-text' : ''}`}
            title={
              isContainer ? translate('common.doubleClickToRename', { name: tab.title }) : tab.title
            }
            onDoubleClick={(e) => {
              e.stopPropagation()
              startRename()
            }}
          >
            {tab.title}
          </span>
        )}
        <span className="relative flex shrink-0 items-center opacity-0 group-hover:opacity-100">
          <Tooltip label={translate('notebook.addSubTab')}>
            <button
              ref={addBtnRef}
              type="button"
              aria-label={translate('notebook.addSubTab')}
              className="flex h-5 w-5 items-center justify-center rounded text-textMuted hover:bg-surface hover:text-textPrimary"
              onClick={(e) => {
                e.stopPropagation()
                setMenuOpen((v) => !v)
              }}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          <Tooltip label={translate('notebook.deleteTab')}>
            <button
              type="button"
              aria-label={translate('notebook.deleteTab')}
              className="flex h-5 w-5 items-center justify-center rounded text-textMuted hover:bg-danger/10 hover:text-danger"
              onClick={(e) => {
                e.stopPropagation()
                onDelete(tab.id)
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          {menuOpen && (
            <TypeMenu
              anchorEl={addBtnRef.current}
              onPick={(type) => {
                onAddChild(tab.id, type)
              }}
              onClose={() => {
                setMenuOpen(false)
              }}
            />
          )}
        </span>
      </div>
      {hasChildren && !tab.collapsed && (
        <div>
          {tab.children?.map((child) => (
            <TabRow
              key={child.id}
              tab={child}
              depth={depth + 1}
              activeTabId={activeTabId}
              onSelect={onSelect}
              onAddChild={onAddChild}
              onRename={onRename}
              onDelete={onDelete}
              onToggleCollapse={onToggleCollapse}
              onMove={onMove}
              blockedIds={blockedIds}
              onDragStartTab={onDragStartTab}
              onDragEndTab={onDragEndTab}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export interface TabTreeProps {
  content: NotebookContent
  activeTabId: string
  onSelect: (id: string) => void
  onAddTab: (type: NotebookTabType, refId: string | null, asChild: boolean) => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
  onToggleCollapse: (id: string) => void
  onMove: (dragId: string, targetId: string, position: MovePosition) => void
  onMoveToRoot: (dragId: string) => void
  onDropFiles: (files: File[]) => void
  width: number
  containerRef?: RefObject<HTMLDivElement | null>
}

const dragHasFiles = (e: React.DragEvent): boolean =>
  Array.from(e.dataTransfer.types).includes('Files')

export const TabTree = ({
  content,
  activeTabId,
  onSelect,
  onAddTab,
  onRename,
  onDelete,
  onToggleCollapse,
  onMove,
  onMoveToRoot,
  onDropFiles,
  width,
  containerRef,
}: TabTreeProps) => {
  const { t: translate } = useTranslation()
  const [rootMenuOpen, setRootMenuOpen] = useState(false)
  const [fileDrag, setFileDrag] = useState(false)
  const fileDragDepth = useRef(0)
  const rootAddBtnRef = useRef<HTMLButtonElement>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [rootDropActive, setRootDropActive] = useState(false)

  const blockedIds = useMemo(() => invalidDropTargets(content, draggingId), [content, draggingId])

  const handleDragStartTab = useCallback((id: string) => {
    setDraggingId(id)
  }, [])
  const handleDragEndTab = useCallback(() => {
    setDraggingId(null)
    setRootDropActive(false)
  }, [])

  const onRootDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('text/hub-tab')) return undefined
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setRootDropActive(true)
  }, [])

  const onRootDrop = useCallback(
    (e: React.DragEvent) => {
      const dragId = e.dataTransfer.getData('text/hub-tab')
      setRootDropActive(false)
      setDraggingId(null)
      if (!dragId) return undefined
      e.preventDefault()
      e.stopPropagation()
      onMoveToRoot(dragId)
    },
    [onMoveToRoot]
  )

  const onFileDragEnter = useCallback((e: React.DragEvent) => {
    if (!dragHasFiles(e)) return undefined
    e.preventDefault()
    fileDragDepth.current += 1
    setFileDrag(true)
  }, [])
  const onFileDragOver = useCallback((e: React.DragEvent) => {
    if (!dragHasFiles(e)) return undefined
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, [])
  const onFileDragLeave = useCallback((e: React.DragEvent) => {
    if (!dragHasFiles(e)) return undefined
    fileDragDepth.current -= 1
    if (fileDragDepth.current <= 0) {
      fileDragDepth.current = 0
      setFileDrag(false)
    }
  }, [])
  const onFileDrop = useCallback(
    (e: React.DragEvent) => {
      if (!dragHasFiles(e)) return undefined
      e.preventDefault()
      e.stopPropagation()
      fileDragDepth.current = 0
      setFileDrag(false)
      const files = Array.from(e.dataTransfer.files)
      if (files.length) onDropFiles(files)
    },
    [onDropFiles]
  )

  return (
    <div
      ref={containerRef}
      onDragEnter={onFileDragEnter}
      onDragOver={onFileDragOver}
      onDragLeave={onFileDragLeave}
      onDrop={onFileDrop}
      style={{ width }}
      className={`relative flex h-full shrink-0 flex-col bg-surface/40 ${
        fileDrag ? 'ring-2 ring-inset ring-primary' : ''
      }`}
    >
      {fileDrag && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-primary/10 px-3 text-center text-xs font-medium text-primary">
          {translate('notebook.dropToAddATab')}
          <br />
          {translate('notebook.pdfImageDocxXlsxMdJsonExcalidraw')}
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-[0.18em] text-textMuted">
          {translate('notebook.tabs')}
        </span>
        <div className="relative">
          <Tooltip label={translate('notebook.newTab')}>
            <button
              ref={rootAddBtnRef}
              type="button"
              aria-label={translate('notebook.newTab')}
              className="flex h-6 w-6 items-center justify-center rounded text-textSecondary hover:bg-surfaceLight hover:text-textPrimary"
              onClick={() => {
                setRootMenuOpen((v) => !v)
              }}
            >
              <Plus className="h-4 w-4" />
            </button>
          </Tooltip>
          {rootMenuOpen && (
            <TypeMenu
              anchorEl={rootAddBtnRef.current}
              onPick={(type) => {
                onAddTab(type, null, false)
              }}
              onClose={() => {
                setRootMenuOpen(false)
              }}
            />
          )}
        </div>
      </div>
      <div className="flex flex-1 flex-col overflow-y-auto px-2 pb-3">
        {content.tabs.map((tab) => (
          <TabRow
            key={tab.id}
            tab={tab}
            depth={0}
            activeTabId={activeTabId}
            onSelect={onSelect}
            onAddChild={(refId, type) => {
              onAddTab(type, refId, true)
            }}
            onRename={onRename}
            onDelete={onDelete}
            onToggleCollapse={onToggleCollapse}
            onMove={onMove}
            blockedIds={blockedIds}
            onDragStartTab={handleDragStartTab}
            onDragEndTab={handleDragEndTab}
          />
        ))}
        <div
          onDragOver={onRootDragOver}
          onDragLeave={() => {
            setRootDropActive(false)
          }}
          onDrop={onRootDrop}
          className={`mt-1 flex min-h-10 flex-1 items-center justify-center rounded-md text-[11px] transition ${
            draggingId
              ? rootDropActive
                ? 'border border-dashed border-primary bg-primary/10 text-primary'
                : 'border border-dashed border-border text-textMuted'
              : 'border border-transparent text-transparent'
          }`}
        >
          {draggingId ? translate('notebook.dropHereForTopLevel') : ''}
        </div>
      </div>
    </div>
  )
}

export default TabTree
