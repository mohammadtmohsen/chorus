import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { Tooltip } from '@/components/ui/atoms/Tooltip'

export interface ToolbarMenuOption<T> {
  label: string
  value: T
  swatch?: string
}

interface ToolbarMenuProps<T> {
  label: string
  trigger: ReactNode
  active?: boolean
  options: ToolbarMenuOption<T>[]
  onSelect: (value: T) => void
  width?: string
}

export const ToolbarMenu = <T,>({
  label,
  trigger,
  active,
  options,
  onSelect,
  width = '12rem',
}: ToolbarMenuProps<T>) => {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)

  const recomputeCoords = useCallback(() => {
    const btn = buttonRef.current
    if (!btn) return undefined
    const r = btn.getBoundingClientRect()
    const POP_W = 240
    const PAD = 8
    let left = r.left
    if (left + POP_W > window.innerWidth - PAD) {
      left = Math.max(PAD, r.right - POP_W)
    }
    setCoords({ top: r.bottom + 4, left })
  }, [])

  useEffect(() => {
    if (!open) return undefined
    recomputeCoords()
    const onDocClick = (e: MouseEvent): void => {
      const target = e.target as Node
      if (wrapRef.current?.contains(target)) return undefined
      const menuEl = target instanceof Element ? target.closest('[data-hub-toolbar-menu]') : null
      if (menuEl) return undefined
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScrollOrResize = (): void => {
      recomputeCoords()
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [open, recomputeCoords])

  return (
    <div ref={wrapRef} className="relative">
      <Tooltip label={label}>
        <button
          ref={buttonRef}
          type="button"
          onMouseDown={(e) => {
            e.preventDefault()
          }}
          onClick={() => {
            setOpen((v) => !v)
          }}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          className={[
            'flex h-8 items-center gap-1 rounded px-1.5 transition',
            active
              ? 'bg-primary/15 text-primary'
              : 'text-textSecondary hover:bg-surfaceLight hover:text-textPrimary',
          ].join(' ')}
        >
          {trigger}
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </Tooltip>
      {open &&
        coords &&
        createPortal(
          <div
            role="menu"
            data-hub-toolbar-menu
            style={{
              top: coords.top,
              left: coords.left,
              width,
              position: 'fixed',
            }}
            className="z-50 max-h-72 overflow-auto rounded-md border border-border bg-surface shadow-lg"
          >
            {options.map((opt) => (
              <button
                type="button"
                key={`${opt.label}-${String(opt.value)}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                }}
                onClick={() => {
                  onSelect(opt.value)
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-textPrimary hover:bg-surfaceLight"
              >
                {opt.swatch && (
                  <span
                    className="h-4 w-4 shrink-0 rounded border border-border"
                    style={{ background: opt.swatch }}
                  />
                )}
                <span className="truncate">{opt.label}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}
