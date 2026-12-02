import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal, type LucideIcon } from 'lucide-react'

export interface RowMenuItem {
  key: string
  label: string
  Icon: LucideIcon
  run: () => void
  danger?: boolean
  separatorBefore?: boolean
}

interface RowMenuProps {
  label: string
  items: RowMenuItem[]
  Icon?: LucideIcon
  title?: string
  alwaysVisible?: boolean
}

const MENU_WIDTH = 176
const VIEWPORT_MARGIN = 8

export const RowMenu = ({
  label,
  items,
  Icon = MoreHorizontal,
  title,
  alwaysVisible = false,
}: RowMenuProps) => {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      e.preventDefault()
      const rect = triggerRef.current?.getBoundingClientRect()
      if (rect) {
        const estimatedHeight = items.length * 34 + 8
        const below = window.innerHeight - rect.bottom
        const top =
          below < estimatedHeight + VIEWPORT_MARGIN
            ? Math.max(VIEWPORT_MARGIN, rect.top - estimatedHeight - 4)
            : rect.bottom + 4
        const left = Math.min(rect.left, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN)
        setPos({ top, left: Math.max(VIEWPORT_MARGIN, left) })
      }
      setOpen((v) => !v)
    },
    [items.length]
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        {...(title !== undefined ? { title } : {})}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className={`shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary focus:opacity-100 ${
          open || alwaysVisible ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
      {open &&
        pos &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-90"
              onClick={(e) => {
                e.stopPropagation()
                setOpen(false)
              }}
            />
            <div
              role="menu"
              className="fixed z-91 overflow-hidden rounded-md border border-border bg-surface py-1 shadow-lg"
              style={{ top: pos.top, left: pos.left, width: MENU_WIDTH }}
              onClick={(e) => {
                e.stopPropagation()
              }}
            >
              {items.map(({ key, label: itemLabel, Icon, run, danger, separatorBefore }) => (
                <div key={key}>
                  {separatorBefore && <div className="my-1 h-px bg-border" />}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(e) => {
                      e.stopPropagation()
                      setOpen(false)
                      run()
                    }}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition hover:bg-surfaceLight/60 ${
                      danger ? 'text-danger' : 'text-textPrimary'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{itemLabel}</span>
                  </button>
                </div>
              ))}
            </div>
          </>,
          document.body
        )}
    </>
  )
}
