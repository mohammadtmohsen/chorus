'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { usePathname } from '@/routing/navigation'

const HIDE_DELAY_MS = 300

export interface SidebarReveal {
  overlay: boolean
  open: boolean
  latched: boolean
  toggle: () => void
  reveal: () => void
  scheduleHide: () => void
}

const isFileRoute = (pathname: string): boolean => {
  const parts = pathname.split('/').filter(Boolean)
  return parts.length === 2 && parts[0] === 'drive'
}

export const useSidebarReveal = (
  asideRef: RefObject<HTMLElement | null>,
  burgerRef: RefObject<HTMLElement | null>
): SidebarReveal => {
  const pathname = usePathname()
  const onFile = isFileRoute(pathname)

  const [collapsed, setCollapsed] = useState(false)
  const [latched, setLatched] = useState(false)
  const [hovering, setHovering] = useState(false)
  const timerRef = useRef<number | null>(null)

  const overlay = onFile || collapsed
  const open = overlay ? latched || hovering : true

  const cancelHide = useCallback(() => {
    if (timerRef.current === null) return undefined
    window.clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  const reveal = useCallback(() => {
    cancelHide()
    setHovering(true)
  }, [cancelHide])

  const scheduleHide = useCallback(() => {
    cancelHide()
    const tick = (): void => {
      timerRef.current = null
      const aside = asideRef.current
      const menuOpen = document.querySelector('[role="menu"]') !== null
      const focusInside = aside?.contains(document.activeElement) === true
      if (menuOpen || focusInside) {
        timerRef.current = window.setTimeout(tick, HIDE_DELAY_MS)
        return undefined
      }
      setHovering(false)
    }
    timerRef.current = window.setTimeout(tick, HIDE_DELAY_MS)
  }, [cancelHide, asideRef])

  const toggle = useCallback(() => {
    cancelHide()
    setHovering(false)
    if (onFile) {
      setLatched((prev) => !prev)
      return undefined
    }
    setLatched(false)
    setCollapsed((prev) => !prev)
  }, [cancelHide, onFile])

  useEffect(() => {
    cancelHide()
    setLatched(false)
    setHovering(false)
  }, [pathname, cancelHide])

  useEffect(() => {
    if (!overlay || !latched) return undefined

    const close = (): void => {
      setLatched(false)
      setHovering(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return undefined
      if (asideRef.current?.contains(target)) return undefined
      if (burgerRef.current?.contains(target)) return undefined
      if (target instanceof Element && target.closest('[role="menu"]')) return undefined
      close()
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [overlay, latched, asideRef, burgerRef])

  useEffect(() => cancelHide, [cancelHide])

  return { overlay, open, latched, toggle, reveal, scheduleHide }
}
