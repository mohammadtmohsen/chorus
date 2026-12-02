'use client'

import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Menu, RefreshCw, Search } from 'lucide-react'
import {
  ResizeHandle,
  usePaneWidth,
  type PaneWidthBounds,
} from '@/components/ui/atoms/ResizeHandle'
import { DriveViewProvider } from '@/routes/drive/driveView'
import { CommandPalette } from '@/routes/drive/palette/CommandPalette'
import { DriveTree } from '@/routes/drive/tree/DriveTree'
import { SidebarSearch } from '@/routes/drive/tree/SidebarSearch'
import { useSidebarReveal } from '@/useSidebarReveal'
import { useShellHeader, type ShellStatusKind } from '@/useShellHeader'

const TREE_BOUNDS: PaneWidthBounds = { min: 160, max: 560 }

const statusIcon = (kind: ShellStatusKind): ReactNode => {
  switch (kind) {
    case 'saveError':
      return <AlertCircle className="h-4 w-4" />
    case 'saving':
      return <RefreshCw className="h-4 w-4 animate-spin" />
  }
}

const statusTone = (kind: ShellStatusKind): string => {
  switch (kind) {
    case 'saveError':
      return 'text-danger'
    case 'saving':
      return 'text-primary'
    default:
      return 'text-textMuted'
  }
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const { t: translate } = useTranslation()
  const [treeWidth, setTreeWidth] = usePaneWidth('flowdrive.pane.tree', 256, TREE_BOUNDS)
  const asideRef = useRef<HTMLElement>(null)
  const burgerRef = useRef<HTMLButtonElement>(null)
  const { overlay, open, latched, toggle, reveal, scheduleHide } = useSidebarReveal(
    asideRef,
    burgerRef
  )
  const header = useShellHeader()
  const held = !overlay || latched

  const [paletteOpen, setPaletteOpen] = useState(false)
  const openPalette = useCallback(() => {
    setPaletteOpen(true)
  }, [])
  const closePalette = useCallback(() => {
    setPaletteOpen(false)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey)) return undefined
      if (e.key !== 'k' && e.key !== 'f') return undefined
      e.preventDefault()
      setPaletteOpen((prev) => !prev)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <DriveViewProvider>
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface pl-1">
          <button
            ref={burgerRef}
            type="button"
            onClick={toggle}
            onMouseEnter={overlay ? reveal : undefined}
            onMouseLeave={overlay && !latched ? scheduleHide : undefined}
            aria-label={
              held ? translate('shell.hideTheSidebar') : translate('shell.showTheSidebar')
            }
            title={held ? translate('shell.hideTheSidebar') : translate('shell.showTheSidebar')}
            aria-expanded={held}
            className={`shrink-0 rounded p-1.5 transition hover:bg-surfaceLight ${
              latched ? 'text-primary' : 'text-textMuted'
            }`}
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="min-w-0 flex-1 truncate text-xs text-textSecondary" title={header.title}>
            {header.title}
          </span>
          {header.kind !== null &&
            (header.isError ? (
              <button
                type="button"
                onClick={header.retry}
                aria-label={header.label}
                title={header.label}
                className={`shrink-0 rounded p-1 transition hover:bg-surfaceLight ${statusTone(header.kind)}`}
              >
                {statusIcon(header.kind)}
              </button>
            ) : (
              <span
                role="status"
                aria-label={header.label}
                title={header.label}
                className={`shrink-0 p-1 ${statusTone(header.kind)}`}
              >
                {statusIcon(header.kind)}
              </span>
            ))}
          <button
            type="button"
            onClick={openPalette}
            aria-label={translate('shell.searchFilesAndFolders')}
            title={translate('shell.searchCommandK')}
            className="shrink-0 rounded p-1.5 text-textMuted transition hover:bg-surfaceLight hover:text-textPrimary"
          >
            <Search className="h-4 w-4" />
          </button>
        </header>
        <div className="relative flex min-h-0 flex-1">
          {overlay && (
            <div
              aria-hidden
              className="absolute inset-y-0 left-0 z-[60] w-3"
              onMouseEnter={reveal}
              onMouseLeave={scheduleHide}
            />
          )}
          <aside
            ref={asideRef}
            className={
              overlay
                ? `absolute inset-y-0 left-0 z-[70] flex flex-col bg-surface shadow-2xl transition-transform duration-150 ${
                    open ? 'translate-x-0' : '-translate-x-full'
                  }`
                : 'flex shrink-0 flex-col bg-surface'
            }
            style={{ width: treeWidth }}
            onMouseEnter={overlay ? reveal : undefined}
            onMouseLeave={overlay && !latched ? scheduleHide : undefined}
            onFocusCapture={overlay ? reveal : undefined}
          >
            <SidebarSearch onOpen={openPalette} />
            <DriveTree />
          </aside>
          {!overlay && (
            <ResizeHandle
              label={translate('shell.resizeSidebar')}
              width={treeWidth}
              bounds={TREE_BOUNDS}
              onResize={setTreeWidth}
              paneRef={asideRef}
            />
          )}
          <main className="relative min-w-0 flex-1 overflow-auto">{children}</main>
        </div>
      </div>
      {paletteOpen && <CommandPalette onClose={closePalette} />}
    </DriveViewProvider>
  )
}
