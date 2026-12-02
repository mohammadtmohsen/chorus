import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../utils/cx'

export interface TooltipProps {
  label: string
  children: ReactNode
  side?: 'top' | 'bottom'
  className?: string | undefined
}

export const Tooltip = ({ label, children, side = 'top', className }: TooltipProps) => {
  const wrapRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  const enterTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return undefined
    const recompute = (): void => {
      const el = wrapRef.current
      if (!el) return undefined
      const r = el.getBoundingClientRect()
      const PAD = 8
      const approxW = Math.max(64, label.length * 7 + 16)
      const centerX = r.left + r.width / 2
      let left = centerX - approxW / 2
      if (left < PAD) left = PAD
      if (left + approxW > window.innerWidth - PAD) {
        left = window.innerWidth - PAD - approxW
      }
      const top = side === 'top' ? r.top - 6 : r.bottom + 6
      setCoords({ top, left })
    }
    recompute()
    const onScroll = (): void => {
      recompute()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open, label, side])

  const handleEnter = (): void => {
    if (enterTimerRef.current !== null) window.clearTimeout(enterTimerRef.current)
    enterTimerRef.current = window.setTimeout(() => {
      setOpen(true)
    }, 250)
  }
  const handleLeave = (): void => {
    if (enterTimerRef.current !== null) {
      window.clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    setOpen(false)
  }

  useEffect(() => {
    return () => {
      if (enterTimerRef.current !== null) window.clearTimeout(enterTimerRef.current)
    }
  }, [])

  return (
    <span
      ref={wrapRef}
      className={cx('relative inline-flex', className)}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      {children}
      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            role="tooltip"
            style={{
              top: coords.top,
              left: coords.left,
              transform: side === 'top' ? 'translateY(-100%)' : undefined,
              position: 'fixed',
            }}
            className="pointer-events-none z-80 whitespace-nowrap rounded border border-border bg-surface px-2 py-0.5 font-mono text-xs text-textSecondary shadow-lg"
          >
            {label}
          </span>,
          document.body
        )}
    </span>
  )
}
