import { useTranslation } from 'react-i18next'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { Tooltip } from '@/components/ui/atoms/Tooltip'

const COLOR_GRID: string[][] = [
  [
    '#ffffff',
    '#cfe2f3',
    '#f4cccc',
    '#fce5cd',
    '#fff2cc',
    '#d9ead3',
    '#d0e0e3',
    '#d9d2e9',
    '#ead1dc',
  ],
  [
    '#cccccc',
    '#9fc5e8',
    '#ea9999',
    '#f9cb9c',
    '#ffe599',
    '#b6d7a8',
    '#a2c4c9',
    '#b4a7d6',
    '#d5a6bd',
  ],
  [
    '#888888',
    '#6fa8dc',
    '#e06666',
    '#f6b26b',
    '#ffd966',
    '#93c47d',
    '#76a5af',
    '#8e7cc3',
    '#c27ba0',
  ],
  [
    '#444444',
    '#3d85c6',
    '#cc0000',
    '#e69138',
    '#f1c232',
    '#6aa84f',
    '#45818e',
    '#674ea7',
    '#a64d79',
  ],
  [
    '#000000',
    '#0b5394',
    '#990000',
    '#b45f06',
    '#bf9000',
    '#38761d',
    '#134f5c',
    '#351c75',
    '#741b47',
  ],
]

interface SwatchProps {
  color: string
  selected?: boolean
  onPick: () => void
}

const Swatch = ({ color, selected, onPick }: SwatchProps) => (
  <button
    type="button"
    onClick={onPick}
    title={color}
    aria-label={color}
    className={[
      'h-6 w-6 rounded-full border transition hover:scale-110',
      selected ? 'border-primary ring-2 ring-primary/40' : 'border-border',
    ].join(' ')}
    style={{ backgroundColor: color }}
  />
)

interface ToolbarColorPickerProps {
  label: string
  current?: string | null
  onSelect: (color: string | null) => void
  trigger: ReactNode
  active?: boolean
}

export const ToolbarColorPicker = ({
  label,
  current,
  onSelect,
  trigger,
  active,
}: ToolbarColorPickerProps) => {
  const { t: translate } = useTranslation()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  const colorInputRef = useRef<HTMLInputElement>(null)

  const recompute = useCallback(() => {
    const btn = buttonRef.current
    if (!btn) return undefined
    const r = btn.getBoundingClientRect()
    const POP_W = 288
    const PAD = 8
    let left = r.left
    if (left + POP_W > window.innerWidth - PAD) {
      left = Math.max(PAD, r.right - POP_W)
    }
    setCoords({ top: r.bottom + 4, left })
  }, [])

  useEffect(() => {
    if (!open) return undefined
    recompute()
    const onDocClick = (e: MouseEvent): void => {
      const target = e.target as Node
      if (buttonRef.current?.contains(target)) return undefined
      const inMenu = (target instanceof Element ? target : null)?.closest('[data-hub-color-picker]')
      if (inMenu) return undefined
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScroll = (): void => {
      recompute()
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open, recompute])

  const pick = (color: string | null): void => {
    onSelect(color)
    setOpen(false)
  }

  return (
    <div className="relative">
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
            data-hub-color-picker
            style={{
              top: coords.top,
              left: coords.left,
              position: 'fixed',
            }}
            className="z-50 w-[18rem] rounded-md border border-border bg-surface p-2 shadow-lg"
          >
            <div className="grid grid-cols-9 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  pick(null)
                }}
                title={translate('toolbar.noColor')}
                aria-label={translate('toolbar.noColor')}
                className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-background text-textMuted hover:border-primary"
              >
                <span
                  aria-hidden="true"
                  className="block h-4 w-4 rounded-full"
                  style={{
                    background:
                      'linear-gradient(to top right, transparent calc(50% - 1px), var(--color-danger, #ef4444) calc(50% - 1px), var(--color-danger, #ef4444) calc(50% + 1px), transparent calc(50% + 1px))',
                  }}
                />
              </button>
              {(COLOR_GRID[0] ?? []).slice(1).map((color) => (
                <Swatch
                  key={color}
                  color={color}
                  selected={current === color}
                  onPick={() => {
                    pick(color)
                  }}
                />
              ))}
              {COLOR_GRID.slice(1).flatMap((row) =>
                row.map((color) => (
                  <Swatch
                    key={color}
                    color={color}
                    selected={current === color}
                    onPick={() => {
                      pick(color)
                    }}
                  />
                ))
              )}
            </div>

            <button
              type="button"
              onClick={() => colorInputRef.current?.click()}
              className="mt-3 w-full rounded px-2 py-1.5 text-left text-sm text-textPrimary hover:bg-surfaceLight"
            >
              {translate('toolbar.moreColors')}
            </button>
            <input
              ref={colorInputRef}
              type="color"
              defaultValue={current ?? '#000000'}
              onChange={(e) => {
                pick(e.target.value)
              }}
              className="sr-only"
              aria-hidden="true"
              tabIndex={-1}
            />

            <button
              type="button"
              onClick={() => {
                pick(null)
              }}
              className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-left text-sm text-textPrimary hover:bg-surfaceLight"
            >
              {translate('common.reset')}
            </button>
          </div>,
          document.body
        )}
    </div>
  )
}
