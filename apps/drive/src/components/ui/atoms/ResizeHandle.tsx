import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export interface PaneWidthBounds {
  min: number
  max: number
}

const MAX_VIEWPORT_SHARE = 0.6

const toBounds = (value: number, bounds: PaneWidthBounds): number =>
  Math.round(Math.min(bounds.max, Math.max(bounds.min, value)))

const toViewport = (value: number, bounds: PaneWidthBounds, viewport: number): number => {
  const cap = Math.max(bounds.min, Math.min(bounds.max, viewport * MAX_VIEWPORT_SHARE))
  return Math.round(Math.min(cap, Math.max(bounds.min, value)))
}

const read = (key: string, fallback: number, bounds: PaneWidthBounds): number => {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return toBounds(fallback, bounds)
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return toBounds(fallback, bounds)
    return toBounds(parsed, bounds)
  } catch {
    return toBounds(fallback, bounds)
  }
}

const viewportWidth = (): number =>
  typeof window === 'undefined' ? Number.POSITIVE_INFINITY : window.innerWidth

export const usePaneWidth = (
  storageKey: string,
  defaultWidth: number,
  bounds: PaneWidthBounds
): [number, (next: number) => void] => {
  const [stored, setStored] = useState(() => read(storageKey, defaultWidth, bounds))
  const [viewport, setViewport] = useState(viewportWidth)

  useEffect(() => {
    const onResize = (): void => {
      setViewport(window.innerWidth)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [])

  const set = useCallback(
    (next: number) => {
      const clamped = toBounds(next, bounds)
      setStored(clamped)
      try {
        window.localStorage.setItem(storageKey, String(clamped))
      } catch {
        return undefined
      }
    },
    [storageKey, bounds]
  )

  return [toViewport(stored, bounds, viewport), set]
}

interface ResizeHandleProps {
  label: string
  width: number
  bounds: PaneWidthBounds
  onResize: (next: number) => void
  paneRef?: RefObject<HTMLElement | null>
}

const KEY_STEP = 16

const fitWidth = (pane: HTMLElement): number | null => {
  const labels = pane.querySelectorAll<HTMLElement>('.truncate')
  if (labels.length === 0) return null
  const paneRect = pane.getBoundingClientRect()
  let widest = 0
  for (const el of labels) {
    const rect = el.getBoundingClientRect()
    const lead = rect.left - paneRect.left
    const trail = paneRect.right - rect.right
    widest = Math.max(widest, lead + el.scrollWidth + trail)
  }
  return Math.ceil(widest) + 1
}

export const ResizeHandle = ({ label, width, bounds, onResize, paneRef }: ResizeHandleProps) => {
  const { t: translate } = useTranslation()
  const [dragging, setDragging] = useState(false)
  const startRef = useRef<{ x: number; width: number } | null>(null)

  useEffect(() => {
    if (!dragging) return undefined
    const { style } = document.body
    const prevCursor = style.cursor
    const prevSelect = style.userSelect
    style.cursor = 'col-resize'
    style.userSelect = 'none'
    return () => {
      style.cursor = prevCursor
      style.userSelect = prevSelect
    }
  }, [dragging])

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return undefined
      e.preventDefault()
      startRef.current = { x: e.clientX, width }
      e.currentTarget.setPointerCapture(e.pointerId)
      setDragging(true)
    },
    [width]
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const start = startRef.current
      if (!start) return undefined
      onResize(start.width + (e.clientX - start.x))
    },
    [onResize]
  )

  const stop = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return undefined
    startRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setDragging(false)
  }, [])

  const onDoubleClick = useCallback(() => {
    const pane = paneRef?.current
    if (!pane) return undefined
    const fit = fitWidth(pane)
    if (fit === null) return undefined
    onResize(fit)
  }, [paneRef, onResize])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onResize(width - KEY_STEP)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onResize(width + KEY_STEP)
      }
    },
    [onResize, width]
  )

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      title={paneRef ? translate('preview.dragToResizeDoubleClickToFit') : undefined}
      className={`relative w-px shrink-0 cursor-col-resize transition-colors focus:outline-none ${
        dragging ? 'bg-primary' : 'bg-border hover:bg-primary/70 focus-visible:bg-primary'
      }`}
    >
      <span className="absolute inset-y-0 -left-1 -right-1 block" />
    </div>
  )
}
