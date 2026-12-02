import { useTranslation } from 'react-i18next'
import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MoreVertical } from 'lucide-react'

interface OverflowToolbarProps {
  children: ReactNode
}

export const OverflowToolbar = ({ children }: OverflowToolbarProps) => {
  const { t: translate } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null)

  const items = Children.toArray(children).filter(isValidElement)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        setHidden((prev) => {
          const next = new Set(prev)
          let changed = false
          for (const entry of entries) {
            const idxAttr = (entry.target as HTMLElement).dataset['toolbarSlotIdx']
            if (idxAttr == null) continue
            const idx = Number(idxAttr)
            const isOverflow = entry.intersectionRatio < 1
            if (isOverflow && !next.has(idx)) {
              next.add(idx)
              changed = true
            } else if (!isOverflow && next.has(idx)) {
              next.delete(idx)
              changed = true
            }
          }
          return changed ? next : prev
        })
      },
      {
        root: container,
        rootMargin: '0px -56px 0px 0px',
        threshold: [0, 0.5, 0.95, 1],
      }
    )
    const slots = container.querySelectorAll<HTMLElement>('[data-toolbar-slot-idx]')
    slots.forEach((s) => {
      observer.observe(s)
    })
    return () => {
      observer.disconnect()
    }
  }, [items.length])

  useEffect(() => {
    if (!open) return undefined
    const r = moreBtnRef.current?.getBoundingClientRect()
    if (r) setCoords({ top: r.bottom + 4, right: window.innerWidth - r.right })
    const onClick = (e: MouseEvent): void => {
      const t = e.target as Node
      if (moreBtnRef.current?.contains(t)) return undefined
      const el = t instanceof Element ? t : null
      if (
        el?.closest(
          '[data-hub-toolbar-overflow], [data-hub-table-picker], [data-hub-color-picker], [data-hub-toolbar-menu]'
        )
      )
        return undefined
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScroll = (): void => {
      const rr = moreBtnRef.current?.getBoundingClientRect()
      if (rr) setCoords({ top: rr.bottom + 4, right: window.innerWidth - rr.right })
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open])

  const overflowItems = items.map((item, i) => ({ item, i })).filter(({ i }) => hidden.has(i))
  const hasOverflow = overflowItems.length > 0

  return (
    <div
      ref={containerRef}
      className="hub-rt-ribbon-row relative flex items-center gap-0.5 overflow-hidden py-1.5 pl-2 pr-14"
    >
      {items.map((item, i) => (
        <div
          key={isValidElement(item) ? (item.key ?? i) : i}
          data-toolbar-slot-idx={i}
          className="flex shrink-0 items-center"
        >
          {item}
        </div>
      ))}
      {hasOverflow && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-16 bg-linear-to-l from-surface via-surface to-transparent"
        />
      )}
      <button
        ref={moreBtnRef}
        type="button"
        onClick={() => {
          setOpen((v) => !v)
        }}
        aria-label={translate('toolbar.moreTools')}
        title={translate('toolbar.moreTools')}
        style={{ visibility: hasOverflow ? 'visible' : 'hidden' }}
        className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded border border-border bg-surface text-textSecondary shadow-sm hover:bg-surfaceLight hover:text-textPrimary"
      >
        <MoreVertical className="h-4 w-4" />
      </button>
      {open &&
        hasOverflow &&
        coords &&
        createPortal(
          <div
            data-hub-toolbar-overflow
            style={{ position: 'fixed', top: coords.top, right: coords.right }}
            className="z-50 flex max-w-md flex-wrap items-center gap-0.5 rounded-md border border-border bg-surface p-2 shadow-lg"
          >
            {overflowItems.map(({ item, i }) => (
              <div
                key={`ov-${String(isValidElement(item) ? (item.key ?? i) : i)}`}
                className="flex shrink-0 items-center"
              >
                {item}
              </div>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}
