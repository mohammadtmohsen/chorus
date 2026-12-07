'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { usePathname } from '@/routing/navigation'

const HIDE_DELAY_MS = 300
const COLLAPSED_KEY = 'flowdrive.pane.tree.collapsed'

const readCollapsed = (): boolean => {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

const writeCollapsed = (collapsed: boolean): void => {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, String(collapsed))
  } catch {
    return undefined
  }
}

export interface SidebarReveal {
  overlay: boolean
  open: boolean
  toggle: () => void
  reveal: () => void
  scheduleHide: () => void
}

export const useSidebarReveal = (asideRef: RefObject<HTMLElement | null>): SidebarReveal => {
  const pathname = usePathname()

  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [hovering, setHovering] = useState(false)
  const timerRef = useRef<number | null>(null)

  const overlay = collapsed
  const open = overlay ? hovering : true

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
    const next = !collapsed
    setCollapsed(next)
    writeCollapsed(next)
  }, [cancelHide, collapsed])

  useEffect(() => {
    cancelHide()
    setHovering(false)
  }, [pathname, cancelHide])

  useEffect(() => cancelHide, [cancelHide])

  return { overlay, open, toggle, reveal, scheduleHide }
}
