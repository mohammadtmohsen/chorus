import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { WEB_TAB_NAME_MAX, WEB_TABS_MAX, type WebTab } from '../../../shared/workspace-layout.js'
import { ComposerMenu } from '../ComposerMenu.js'
import { useWebTabs } from './hooks.js'
import { useShellOverlay } from './overlay.js'
import { useWorkspaceStore } from './store.js'
import { railSlotAt } from './useTabDrag.js'
import {
  canDuplicateWebTab,
  duplicateWebTab,
  runWebCommand,
  useWebPageStates,
} from './web-pages.js'

const WEB_TAB_WIDTH = 200
const CARD_DELAY_MS = 250
const CARD_SWITCH_MS = 300
const GLOBE_ICON = (
  <svg className="web-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <ellipse cx="12" cy="12" rx="4" ry="9" />
    <path d="M3 12h18M5 7h14M5 17h14" />
  </svg>
)

function nonEmpty(text: string | null | undefined): string | undefined {
  return text === null || text === undefined || text === '' ? undefined : text
}

function pageHost(url: string | null | undefined): string {
  if (url == null || url === 'about:blank') return ''
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

interface WebTabGesture {
  readonly id: string
  readonly pointerId: number
  readonly element: HTMLButtonElement
  readonly startX: number
  readonly startY: number
  x: number
  y: number
  started: boolean
}

interface WebTabDrag {
  readonly id: string
  readonly offset: number
  readonly marker: number | null
}

function webTabTarget(strip: HTMLDivElement, id: string, x: number, y: number) {
  const bounds = strip.getBoundingClientRect()
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
  const others = [...strip.querySelectorAll<HTMLElement>('[data-web-tab]')].filter(
    (tab) => tab.dataset['webTab'] !== id
  )
  const rects = others.map((tab) => tab.getBoundingClientRect())
  const index = railSlotAt(
    rects.map((rect) => rect.left + rect.width / 2),
    x
  )
  return {
    index,
    marker: (rects[index]?.left ?? rects.at(-1)?.right ?? bounds.left) - bounds.left,
  }
}

function useWebTabDrag(tabs: RefObject<HTMLDivElement | null>, onStart: () => void) {
  const gesture = useRef<WebTabGesture | null>(null)
  const frame = useRef<number | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<WebTabDrag | null>(null)
  useShellOverlay(drag !== null)

  const finish = useCallback(
    (commit: boolean): void => {
      const current = gesture.current
      gesture.current = null
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      if (current !== null) {
        if (current.started) suppressClick.current = true
        if (commit && current.started && tabs.current !== null) {
          const target = webTabTarget(tabs.current, current.id, current.x, current.y)
          if (target !== null) useWorkspaceStore.getState().moveWebTab(current.id, target.index)
        }
        if (current.element.hasPointerCapture(current.pointerId)) {
          current.element.releasePointerCapture(current.pointerId)
        }
      }
      setDrag(null)
    },
    [tabs]
  )

  const paint = useCallback(
    function paintDrag(): void {
      frame.current = null
      const current = gesture.current
      const strip = tabs.current
      if (current === null || !current.started || strip === null) return
      const target = webTabTarget(strip, current.id, current.x, current.y)
      setDrag({
        id: current.id,
        offset: current.x - current.startX,
        marker: target?.marker ?? null,
      })
    },
    [tabs]
  )

  useEffect(() => {
    if (drag === null) return
    const cancel = (): void => {
      finish(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    const unsubscribe = useWorkspaceStore.subscribe(
      (state) => state.webTabs.tabs,
      (roster) => {
        const id = gesture.current?.id
        if (id !== undefined && !roster.some((tab) => tab.id === id)) cancel()
      }
    )
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      unsubscribe()
    }
  }, [drag === null, finish])

  useEffect(
    () => () => {
      const current = gesture.current
      gesture.current = null
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      if (current?.element.hasPointerCapture(current.pointerId)) {
        current.element.releasePointerCapture(current.pointerId)
      }
    },
    []
  )

  const onPointerDown = (id: string, event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return
    finish(false)
    suppressClick.current = false
    if (useWorkspaceStore.getState().webTabs.tabs.length < 2) return
    event.stopPropagation()
    gesture.current = {
      id,
      pointerId: event.pointerId,
      element: event.currentTarget,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const current = gesture.current
    if (current?.pointerId !== event.pointerId) return
    current.x = event.clientX
    current.y = event.clientY
    if (!current.started) {
      if (Math.hypot(current.x - current.startX, current.y - current.startY) < 5) return
      current.started = true
      onStart()
      setDrag({ id: current.id, offset: 0, marker: null })
    }
    event.preventDefault()
    frame.current ??= requestAnimationFrame(paint)
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const current = gesture.current
    if (current?.pointerId !== event.pointerId) return
    current.x = event.clientX
    current.y = event.clientY
    finish(true)
  }

  const onPointerCancel = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (gesture.current?.pointerId === event.pointerId) finish(false)
  }

  return {
    drag,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    consumeSuppressedClick: (): boolean => {
      if (!suppressClick.current) return false
      suppressClick.current = false
      return true
    },
  }
}

function useWebTabHoverCard(roster: readonly WebTab[]) {
  const [id, setId] = useState<string | null>(null)
  const pending = useRef<{ id: string; timer: number } | null>(null)
  const lastHidden = useRef(-Infinity)
  const pointerDown = useRef(false)
  const touchInput = useRef(false)
  const suppressedTabId = useRef<string | null>(null)

  const cancelPending = useCallback(() => {
    if (pending.current !== null) window.clearTimeout(pending.current.timer)
    pending.current = null
  }, [])

  const hide = useCallback(() => {
    cancelPending()
    if (id !== null) lastHidden.current = performance.now()
    setId(null)
  }, [cancelPending, id])

  useEffect(() => {
    const press = (event: PointerEvent): void => {
      pointerDown.current = true
      touchInput.current = event.pointerType === 'touch'
      const slot =
        event.target instanceof Element ? event.target.closest<HTMLElement>('[data-web-tab]') : null
      suppressedTabId.current = slot?.dataset['webTab'] ?? null
      hide()
    }
    const release = (event: PointerEvent): void => {
      pointerDown.current = event.buttons !== 0
    }
    const blur = (): void => {
      pointerDown.current = false
      suppressedTabId.current = null
      hide()
    }
    const keyDown = (): void => {
      touchInput.current = false
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('keydown', keyDown, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('blur', blur)
    }
  }, [hide])
  useEffect(() => cancelPending, [cancelPending])
  useLayoutEffect(() => {
    const pendingId = pending.current?.id
    if (pendingId !== undefined && !roster.some((tab) => tab.id === pendingId)) cancelPending()
    if (id !== null && !roster.some((tab) => tab.id === id)) hide()
  }, [roster, id, cancelPending, hide])

  const show = (next: string, immediate: boolean): void => {
    if (pointerDown.current || touchInput.current) return
    if (id === next) return
    if (!immediate && (suppressedTabId.current === next || pending.current?.id === next)) return
    cancelPending()
    if (immediate || id !== null || performance.now() - lastHidden.current < CARD_SWITCH_MS) {
      setId(next)
      return
    }
    const timer = window.setTimeout(() => {
      pending.current = null
      setId(next)
    }, CARD_DELAY_MS)
    pending.current = { id: next, timer }
  }

  const hover = (tabId: string, event: ReactPointerEvent<HTMLDivElement>): void => {
    pointerDown.current = event.buttons !== 0
    touchInput.current = event.pointerType === 'touch'
    if (pointerDown.current || touchInput.current) hide()
    else show(tabId, false)
  }

  const leave = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (suppressedTabId.current === event.currentTarget.dataset['webTab']) {
      suppressedTabId.current = null
    }
    cancelPending()
  }

  return { id, hide, show, hover, leave }
}

export function WebTabStrip(): React.JSX.Element {
  const { t } = useTranslation()
  const webTabs = useWebTabs()
  const pages = useWebPageStates()
  const tabs = useRef<HTMLDivElement>(null)
  const cardElement = useRef<HTMLDivElement>(null)
  const tooltipId = useId()
  const renameCancelled = useRef(false)
  const [stripWidth, setStripWidth] = useState(Infinity)
  const [renaming, setRenaming] = useState<{
    id: string
    title: string
    width: number
  } | null>(null)
  const [menu, setMenu] = useState<{
    id: string
    anchor: DOMRect
    trigger: HTMLButtonElement
  } | null>(null)
  const widthPerTab = webTabs.tabs.length === 0 ? Infinity : stripWidth / webTabs.tabs.length
  const compact = widthPerTab < 72
  const narrow = widthPerTab < WEB_TAB_WIDTH
  const card = useWebTabHoverCard(webTabs.tabs)
  const dragging = useWebTabDrag(tabs, card.hide)
  const cardAllowed = dragging.drag === null && menu === null && renaming === null
  const cardTab =
    cardAllowed && card.id !== null ? webTabs.tabs.find((tab) => tab.id === card.id) : undefined
  const cardTabId = cardTab?.id ?? null
  const cardPage = cardTabId === null ? undefined : pages[cardTabId]
  const cardHost = pageHost(cardPage?.url)
  const expandedId = narrow ? (renaming?.id ?? null) : null
  useShellOverlay(cardTabId !== null)

  useLayoutEffect(() => {
    if (renaming !== null && !webTabs.tabs.some((tab) => tab.id === renaming.id)) setRenaming(null)
    if (menu !== null && !webTabs.tabs.some((tab) => tab.id === menu.id)) setMenu(null)
  }, [renaming, menu, webTabs.tabs])
  useLayoutEffect(() => {
    const strip = tabs.current
    if (strip === null) return
    const update = (): void => {
      setStripWidth(strip.clientWidth)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(strip)
    return () => {
      observer.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    if (expandedId === null) return
    const strip = tabs.current
    const slot = strip?.querySelector<HTMLElement>('[data-expanded="true"]')
    if (strip == null || slot == null) return
    const bounds = strip.getBoundingClientRect()
    const rect = slot.getBoundingClientRect()
    const width = Math.min(WEB_TAB_WIDTH, bounds.width)
    const roomBefore = rect.right - bounds.left
    const roomAfter = bounds.right - rect.left
    const anchor = roomBefore >= width || roomBefore >= roomAfter ? rect.right - width : rect.left
    const left = Math.max(bounds.left, Math.min(anchor, bounds.right - width))
    slot.style.setProperty('--web-tab-rename-left', `${String(left - rect.left)}px`)
    slot.style.setProperty('--web-tab-rename-width', `${String(width)}px`)
  }, [expandedId, stripWidth, webTabs.tabs])

  useLayoutEffect(() => {
    if (cardTabId === null) return
    const strip = tabs.current
    const tooltip = cardElement.current
    const slot = strip?.querySelector<HTMLElement>(`[data-web-tab="${CSS.escape(cardTabId)}"]`)
    if (strip === null || slot == null || tooltip === null) return
    const place = (): void => {
      const rect = slot.getBoundingClientRect()
      const maxLeft = window.innerWidth - tooltip.getBoundingClientRect().width - 8
      tooltip.style.left = `${String(Math.max(8, Math.min(rect.left, maxLeft)))}px`
      tooltip.style.top = `${String(rect.bottom + 4)}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(strip)
    observer.observe(slot)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [cardTabId, webTabs.tabs])

  const hoverTab = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const id = event.currentTarget.dataset['webTab']
    if (cardAllowed && id !== undefined) card.hover(id, event)
  }
  const tabTitle = (tab: WebTab | undefined): string => {
    const page = tab === undefined ? undefined : pages[tab.id]
    return (
      tab?.name ?? nonEmpty(page?.title) ?? nonEmpty(pageHost(page?.url)) ?? t('webTabs.newTab')
    )
  }
  const beginRename = (tab: WebTab, slot: Element): void => {
    const width = narrow ? Math.min(WEB_TAB_WIDTH, stripWidth) : slot.getBoundingClientRect().width
    card.hide()
    renameCancelled.current = false
    setRenaming({ id: tab.id, title: tabTitle(tab), width })
  }
  const activeTitle = tabTitle(webTabs.tabs.find((tab) => tab.id === webTabs.activeId))
  const close = (id: string): void => {
    useWorkspaceStore.getState().closeWebTab(id)
  }
  return (
    <div
      className="web-tab-group"
      style={{ '--web-tab-count': webTabs.tabs.length } as CSSProperties}
    >
      <span className="web-tab-divider" aria-hidden="true" />
      <div
        className="web-tabs"
        ref={tabs}
        data-compact={compact}
        data-narrow={narrow}
        onPointerLeave={card.hide}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) card.hide()
        }}
      >
        {webTabs.tabs.map((tab) => {
          const page = pages[tab.id]
          const selected = webTabs.showing && webTabs.activeId === tab.id
          const title = tabTitle(tab)
          const editing = renaming?.id === tab.id ? renaming : null
          return (
            <div
              className="web-tab"
              key={tab.id}
              data-web-tab={tab.id}
              data-active={selected}
              data-expanded={expandedId === tab.id}
              data-renaming={editing !== null}
              data-dragging={dragging.drag?.id === tab.id}
              style={
                dragging.drag?.id === tab.id
                  ? { transform: `translateX(${String(dragging.drag.offset)}px)` }
                  : editing !== null && !narrow
                    ? { flex: `0 0 ${String(editing.width)}px` }
                    : undefined
              }
              onPointerEnter={hoverTab}
              onPointerMove={hoverTab}
              onPointerLeave={card.leave}
              onFocus={(event) => {
                if (cardAllowed && event.target.matches(':focus-visible')) card.show(tab.id, true)
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault()
                  close(tab.id)
                }
              }}
              onContextMenu={(event) => {
                if (editing !== null) return
                event.preventDefault()
                const slot = event.currentTarget
                const trigger = slot.querySelector<HTMLButtonElement>('.web-tab-main')
                if (trigger === null || dragging.drag !== null) return
                const anchor =
                  event.clientX === 0 && event.clientY === 0
                    ? slot.getBoundingClientRect()
                    : new DOMRect(event.clientX, event.clientY, 0, 0)
                card.hide()
                setMenu({ id: tab.id, anchor, trigger })
              }}
            >
              <div className="web-tab-face">
                {editing !== null ? (
                  <input
                    className="workspace-tab-rename-field web-tab-rename-field"
                    defaultValue={editing.title}
                    maxLength={WEB_TAB_NAME_MAX}
                    size={1}
                    autoFocus
                    aria-label={t('webTabs.renameTitle')}
                    placeholder={t('webTabs.namePlaceholder')}
                    onKeyDown={(event) => {
                      if (
                        event.key !== 'Escape' &&
                        (event.key !== 'Enter' || event.nativeEvent.isComposing)
                      ) {
                        return
                      }
                      event.preventDefault()
                      event.stopPropagation()
                      renameCancelled.current = event.key === 'Escape'
                      const slot = event.currentTarget.closest('.web-tab')
                      event.currentTarget.blur()
                      requestAnimationFrame(() => {
                        if (document.activeElement === document.body) {
                          const button = slot?.querySelector<HTMLButtonElement>('.web-tab-main')
                          button?.focus({ preventScroll: true })
                        }
                      })
                    }}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim()
                      if (
                        !renameCancelled.current &&
                        (tab.name !== undefined || name !== editing.title.trim())
                      ) {
                        useWorkspaceStore.getState().renameWebTab(tab.id, name)
                      }
                      setRenaming(null)
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="web-tab-main"
                    id={`web-tab-${tab.id}`}
                    role="tab"
                    aria-label={title}
                    aria-selected={selected}
                    aria-controls="web-tab-stage"
                    aria-haspopup="menu"
                    aria-describedby={cardTabId === tab.id ? tooltipId : undefined}
                    onPointerDown={(event) => {
                      dragging.onPointerDown(tab.id, event)
                    }}
                    onPointerMove={dragging.onPointerMove}
                    onPointerUp={dragging.onPointerUp}
                    onPointerCancel={dragging.onPointerCancel}
                    onLostPointerCapture={dragging.onPointerCancel}
                    onClick={(event) => {
                      if (event.detail > 0 && dragging.consumeSuppressedClick()) {
                        event.preventDefault()
                        return
                      }
                      if (selected) {
                        useWorkspaceStore.getState().showProjects()
                        return
                      }
                      useWorkspaceStore.getState().activateWebTab(tab.id)
                    }}
                    onKeyDown={(event) => {
                      if (event.defaultPrevented || menu !== null) return
                      if (event.key === 'Delete' || event.key === 'Backspace') {
                        event.preventDefault()
                        const index = webTabs.tabs.findIndex((item) => item.id === tab.id)
                        const next = webTabs.tabs[index + 1] ?? webTabs.tabs[index - 1]
                        close(tab.id)
                        if (next !== undefined) {
                          const button = document.getElementById(`web-tab-${next.id}`)
                          button?.focus({ preventScroll: true })
                        }
                        return
                      }
                      const buttons =
                        tabs.current?.querySelectorAll<HTMLButtonElement>('.web-tab-main')
                      if (buttons === undefined) return
                      const index = webTabs.tabs.findIndex((item) => item.id === tab.id)
                      const next =
                        event.key === 'ArrowLeft'
                          ? (index - 1 + buttons.length) % buttons.length
                          : event.key === 'ArrowRight'
                            ? (index + 1) % buttons.length
                            : event.key === 'Home'
                              ? 0
                              : event.key === 'End'
                                ? buttons.length - 1
                                : null
                      if (next === null) return
                      event.preventDefault()
                      buttons[next]?.focus({ preventScroll: true })
                    }}
                  >
                    {page?.status === 'loading' ? (
                      <span className="web-tab-spinner" aria-label={t('webTabs.loading')} />
                    ) : page?.icon != null ? (
                      <img className="web-tab-icon" src={page.icon} alt="" draggable={false} />
                    ) : (
                      GLOBE_ICON
                    )}
                    <span className="web-tab-title">{title}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="web-tab-close"
                  aria-label={t('webTabs.closeTab', { title })}
                  title={cardTabId === tab.id ? undefined : t('webTabs.closeTab', { title })}
                  onClick={() => {
                    close(tab.id)
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          )
        })}
        {dragging.drag?.marker != null && (
          <span
            className="web-tab-insertion"
            style={{ left: dragging.drag.marker }}
            aria-hidden="true"
          />
        )}
      </div>
      {compact && webTabs.activeId !== null && (
        <button
          type="button"
          className="web-tab-close web-tab-active-close"
          aria-label={t('webTabs.closeTab', { title: activeTitle })}
          title={t('webTabs.closeTab', { title: activeTitle })}
          onClick={() => {
            if (webTabs.activeId !== null) close(webTabs.activeId)
          }}
        >
          ×
        </button>
      )}
      <button
        type="button"
        className="web-tab-add"
        aria-label={t('webTabs.addTab')}
        title={webTabs.tabs.length >= WEB_TABS_MAX ? t('webTabs.limit') : t('webTabs.addTab')}
        disabled={webTabs.tabs.length >= WEB_TABS_MAX}
        onClick={() => {
          runWebCommand('new-tab')
        }}
      >
        +
      </button>
      {cardTab !== undefined &&
        createPortal(
          <div className="web-tab-card" ref={cardElement} role="tooltip" id={tooltipId}>
            {cardPage?.icon != null ? (
              <img className="web-tab-icon" src={cardPage.icon} alt="" draggable={false} />
            ) : (
              GLOBE_ICON
            )}
            <div className="web-tab-card-text">
              <div className="web-tab-card-title">{tabTitle(cardTab)}</div>
              {cardHost !== '' && <div className="web-tab-card-host">{cardHost}</div>}
            </div>
          </div>,
          document.body
        )}
      {menu !== null && (
        <ComposerMenu
          anchor={menu.anchor}
          trigger={menu.trigger}
          label={t('webTabs.menu')}
          onClose={() => {
            setMenu(null)
            if (menu.trigger.matches(':focus-visible')) card.show(menu.id, true)
          }}
          items={[
            {
              key: 'rename',
              label: t('webTabs.rename'),
              onChoose: () => {
                const tab = webTabs.tabs.find((item) => item.id === menu.id)
                const slot = menu.trigger.closest('.web-tab')
                if (tab !== undefined && slot !== null) beginRename(tab, slot)
              },
            },
            {
              key: 'duplicate',
              label: t('webTabs.duplicate'),
              disabled: !canDuplicateWebTab(pages[menu.id]?.url ?? '', webTabs.tabs.length),
              onChoose: () => {
                duplicateWebTab(menu.id)
              },
            },
          ]}
        />
      )}
    </div>
  )
}
