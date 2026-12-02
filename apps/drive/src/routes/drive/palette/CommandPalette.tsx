'use client'

import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import {
  FileJson,
  FilePlus,
  Folder,
  FolderPlus,
  HardDrive,
  Hash,
  NotebookTabs,
  Search,
  Shapes,
  Sheet as SheetIcon,
  Table,
  Trash2,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { surfaceIcon } from '../surfaceIcon'
import {
  actionStartOf,
  type PaletteActionItem,
  type PaletteIcon,
  type PaletteRowItem,
  type PaletteSection,
} from './paletteItems'
import { useCommandPalette } from './useCommandPalette'

const ACTION_ICONS: Record<PaletteIcon, LucideIcon> = {
  folderPlus: FolderPlus,
  notebook: NotebookTabs,
  document: FilePlus,
  sheet: SheetIcon,
  csv: Table,
  diagram: Shapes,
  markdown: Hash,
  json: FileJson,
  upload: Upload,
  drive: HardDrive,
  trash: Trash2,
}

const SECTION_LABELS: Record<PaletteSection, string> = {
  Recent: i18n.t('common.recent'),
  Files: i18n.t('common.files'),
  Folders: i18n.t('common.folders'),
  Actions: i18n.t('common.actions'),
}

const renderSnippet = (snippet: string): ReactNode =>
  snippet.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <mark key={i} className="rounded-sm bg-primary/25 px-0.5 text-textPrimary">
        {part.slice(2, -2)}
      </mark>
    ) : (
      <span key={i}>{part}</span>
    )
  )

const rowIcon = (item: PaletteRowItem): ReactNode =>
  item.kind === 'file' ? surfaceIcon(item.surface) : <Folder className="h-4 w-4 text-primary" />

const sectionHeading = (label: string): ReactNode => (
  <p className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-textMuted">
    {label}
  </p>
)

export const CommandPalette = ({ onClose }: { onClose: () => void }) => {
  const { t: translate } = useTranslation()
  const { query, setQuery, items, activeIndex, setActiveIndex, move, run, searching, loading } =
    useCommandPalette(onClose)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-idx="${String(activeIndex)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, items])

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    const inGrid = items[activeIndex]?.kind === 'action'
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move('down')
      return undefined
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      move('up')
      return undefined
    }
    if (e.key === 'ArrowLeft' && inGrid) {
      e.preventDefault()
      move('left')
      return undefined
    }
    if (e.key === 'ArrowRight' && inGrid) {
      e.preventDefault()
      move('right')
      return undefined
    }
    if (e.key === 'Enter') {
      const item = items[activeIndex]
      if (!item) return undefined
      e.preventDefault()
      run(item)
      return undefined
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  const start = actionStartOf(items)
  const rows = items
    .slice(0, start)
    .filter((item): item is PaletteRowItem => item.kind !== 'action')
  const tiles = items
    .slice(start)
    .filter((item): item is PaletteActionItem => item.kind === 'action')

  let lastSection: PaletteSection | null = null

  return (
    <div
      role="presentation"
      onMouseDown={onClose}
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-[2px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={translate('palette.commandPalette')}
        onMouseDown={(e) => {
          e.stopPropagation()
        }}
        className="flex max-h-[70vh] w-full max-w-2xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-textMuted" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
            }}
            onKeyDown={onKeyDown}
            placeholder={translate('palette.searchFilesAndFoldersOrRunACommand')}
            aria-label={translate('palette.searchFilesAndFoldersOrRunACommandLabel')}
            aria-controls="palette-list"
            aria-activedescendant={
              items[activeIndex] ? `palette-item-${String(activeIndex)}` : undefined
            }
            className="min-w-0 flex-1 bg-transparent text-sm text-textPrimary placeholder:text-textMuted focus:outline-none"
          />
          {loading && <span className="shrink-0 text-[11px] text-textMuted">…</span>}
        </div>

        <div
          ref={listRef}
          id="palette-list"
          role="listbox"
          aria-label={translate('palette.results')}
          className="min-h-0 flex-1 overflow-y-auto py-1"
        >
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-textMuted">
              {searching
                ? translate('palette.nothingMatchesThat')
                : translate('palette.typeToSearchYourDrive')}
            </p>
          ) : (
            <>
              {rows.map((item, i) => {
                const heading = item.section !== lastSection ? item.section : null
                lastSection = item.section
                const active = i === activeIndex
                return (
                  <div key={item.key}>
                    {heading && sectionHeading(SECTION_LABELS[heading])}
                    <button
                      type="button"
                      id={`palette-item-${String(i)}`}
                      data-idx={i}
                      role="option"
                      aria-selected={active}
                      onMouseMove={() => {
                        setActiveIndex(i)
                      }}
                      onClick={() => {
                        run(item)
                      }}
                      className={`flex w-full min-w-0 items-start gap-3 px-3 py-2 text-left transition ${
                        active ? 'bg-primary/15' : 'hover:bg-surfaceLight/60'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">{rowIcon(item)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-textPrimary">
                          {item.label}
                        </span>
                        <span className="block truncate text-xs text-textMuted">{item.hint}</span>
                        {item.kind === 'file' && item.snippet && (
                          <span className="mt-0.5 line-clamp-2 block text-xs text-textSecondary">
                            {renderSnippet(item.snippet)}
                          </span>
                        )}
                      </span>
                    </button>
                  </div>
                )
              })}

              {tiles.length > 0 && (
                <>
                  {sectionHeading(SECTION_LABELS.Actions)}
                  <div
                    role="group"
                    aria-label={translate('common.actions')}
                    className="grid grid-cols-3 gap-1 px-2 pb-1"
                  >
                    {tiles.map((item, j) => {
                      const index = start + j
                      const active = index === activeIndex
                      const Icon = ACTION_ICONS[item.action.icon]
                      return (
                        <button
                          key={item.key}
                          type="button"
                          id={`palette-item-${String(index)}`}
                          data-idx={index}
                          role="option"
                          aria-selected={active}
                          onMouseMove={() => {
                            setActiveIndex(index)
                          }}
                          onClick={() => {
                            run(item)
                          }}
                          className={`flex min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left transition ${
                            active
                              ? 'bg-primary/15 text-textPrimary'
                              : 'text-textSecondary hover:bg-surfaceLight/60'
                          }`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 truncate text-sm">{item.action.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-1.5 text-[11px] text-textMuted">
          <span>{translate('palette.move')}</span>
          <span>{translate('palette.open')}</span>
          <span>{translate('palette.escClose')}</span>
        </div>
      </div>
    </div>
  )
}

export default CommandPalette
