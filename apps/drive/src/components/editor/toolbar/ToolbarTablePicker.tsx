import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { Tooltip } from '@/components/ui/atoms/Tooltip'

interface ToolbarTablePickerProps {
  onSelect: (rows: number, cols: number) => void
  trigger: ReactNode
  label: string
}

const TABLE_PICKER_MAX = 8

export const ToolbarTablePicker = ({ onSelect, trigger, label }: ToolbarTablePickerProps) => {
  const { t: translate } = useTranslation()
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    if (!open) return undefined
    const r = buttonRef.current?.getBoundingClientRect()
    if (!r) return undefined
    const POP_W = 220
    const PAD = 8
    let left = r.left
    if (left + POP_W > window.innerWidth - PAD) {
      left = Math.max(PAD, r.right - POP_W)
    }
    setCoords({ top: r.bottom + 4, left })

    const onDocClick = (e: MouseEvent): void => {
      const t = e.target as Node
      if (buttonRef.current?.contains(t)) return undefined
      if (t instanceof Element && t.closest('[data-hub-table-picker]')) return undefined
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const cells = Array.from({ length: TABLE_PICKER_MAX * TABLE_PICKER_MAX })
  const pick = (rows: number, cols: number): void => {
    onSelect(rows, cols)
    setOpen(false)
    setHover({ r: 0, c: 0 })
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
          aria-haspopup="dialog"
          aria-expanded={open}
          className="flex h-8 items-center gap-1 rounded px-1.5 text-textSecondary transition hover:bg-surfaceLight hover:text-textPrimary"
        >
          {trigger}
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </Tooltip>
      {open &&
        coords &&
        createPortal(
          <div
            data-hub-table-picker
            style={{ top: coords.top, left: coords.left, position: 'fixed' }}
            className="z-50 rounded-md border border-border bg-surface p-3 shadow-lg"
          >
            <div className="mb-2 text-center text-xs text-textMuted">
              {hover.r > 0 && hover.c > 0
                ? translate('toolbar.tableSize', { rows: hover.r, columns: hover.c })
                : translate('toolbar.dragToChooseSize')}
            </div>
            <div
              className="grid gap-0.5"
              style={{
                gridTemplateColumns: `repeat(${String(TABLE_PICKER_MAX)}, 1.25rem)`,
              }}
              onMouseLeave={() => {
                setHover({ r: 0, c: 0 })
              }}
            >
              {cells.map((_, idx) => {
                const row = Math.floor(idx / TABLE_PICKER_MAX) + 1
                const col = (idx % TABLE_PICKER_MAX) + 1
                const active = row <= hover.r && col <= hover.c
                return (
                  <button
                    key={`${String(row)}-${String(col)}`}
                    type="button"
                    onMouseEnter={() => {
                      setHover({ r: row, c: col })
                    }}
                    onClick={() => {
                      pick(row, col)
                    }}
                    aria-label={translate('toolbar.tableCellSize', { rows: row, columns: col })}
                    className={[
                      'h-5 w-5 rounded-sm border transition',
                      active
                        ? 'border-primary bg-primary/30'
                        : 'border-border bg-background hover:border-primary/60',
                    ].join(' ')}
                  />
                )
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
