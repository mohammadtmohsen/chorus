import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, type LucideIcon } from 'lucide-react'
import type * as ExcalidrawModule from '@excalidraw/excalidraw'
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { cx } from '@/components/ui/utils/cx'
import {
  QUICK_CONNECT_DIRECTIONS,
  boxOf,
  buildConnection,
  buildQuickConnect,
  containsPoint,
  corridorOf,
  discardQuickConnect,
  entryAnchor,
  findDropTarget,
  findHoverSource,
  findNearbySource,
  isQuickConnectSource,
  planDrop,
  planQuickConnect,
  previewDrag,
  sideFacing,
  sidePoint,
  type QuickConnectDirection,
  type QuickConnectIds,
  type QuickConnectResult,
  type QuickConnectSource,
  type SceneBox,
  type ScenePoint,
} from '@/components/diagram/quickConnectLayout'

type ExcaliModule = typeof ExcalidrawModule

interface Props {
  api: ExcalidrawImperativeAPI
  mod: ExcaliModule
  hostRef: RefObject<HTMLDivElement | null>
}

interface PendingText extends QuickConnectIds {
  entry: QuickConnectDirection
  width: number
  height: number
}

interface DragState {
  sourceId: string
  direction: QuickConnectDirection
  pointerId: number
  startX: number
  startY: number
  moved: boolean
}

const DRAG_THRESHOLD_PX = 5
const TARGET_PAD_PX = 4
const HOVER_MARGIN_PX = 24
const ARROW_OFFSET_PX = 30
const ROTATION_HANDLE_CLEARANCE_PX = 18
const ARROW_BUTTON_PX = 24
const ARROWHEAD_PX = 10

const hasDragged = (drag: DragState, event: { clientX: number; clientY: number }): boolean =>
  drag.moved ||
  Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= DRAG_THRESHOLD_PX

const ARROW_ICONS: Record<QuickConnectDirection, LucideIcon> = {
  up: ArrowUp,
  right: ArrowRight,
  down: ArrowDown,
  left: ArrowLeft,
}

const isBusy = (appState: AppState): boolean =>
  appState.viewModeEnabled ||
  appState.activeTool.type !== 'selection' ||
  appState.editingTextElement !== null ||
  appState.newElement !== null ||
  appState.selectionElement !== null ||
  appState.resizingElement !== null ||
  appState.multiElement !== null ||
  appState.editingLinearElement !== null ||
  appState.croppingElementId !== null ||
  appState.openDialog !== null ||
  appState.contextMenu !== null ||
  appState.isResizing ||
  appState.isRotating ||
  appState.selectedElementsAreBeingDragged

const arrowOffsetPx = (
  direction: QuickConnectDirection,
  element: QuickConnectSource,
  appState: AppState
): number =>
  direction === 'up' && appState.selectedElementIds[element.id]
    ? ARROW_OFFSET_PX + ROTATION_HANDLE_CLEARANCE_PX
    : ARROW_OFFSET_PX

const toPoints = (points: readonly ScenePoint[]): string =>
  points.map((p) => `${String(p.x)},${String(p.y)}`).join(' ')

const arrowheadOf = (route: readonly ScenePoint[]): string => {
  const tip = route[route.length - 1]
  const prev = route[route.length - 2]
  if (!tip || !prev) return ''
  const length = Math.hypot(tip.x - prev.x, tip.y - prev.y) || 1
  const ux = (tip.x - prev.x) / length
  const uy = (tip.y - prev.y) / length
  const baseX = tip.x - ux * ARROWHEAD_PX
  const baseY = tip.y - uy * ARROWHEAD_PX
  const half = ARROWHEAD_PX * 0.6
  return toPoints([
    tip,
    { x: baseX - uy * half, y: baseY + ux * half },
    { x: baseX + uy * half, y: baseY - ux * half },
  ])
}

const cornerRadius = (element: QuickConnectSource, box: SceneBox, zoom: number): number => {
  if (!element.roundness) return 0
  const minSide = Math.min(element.width, element.height)
  const radius =
    element.roundness.type === 3
      ? Math.min(minSide * 0.25, element.roundness.value ?? 32)
      : minSide * 0.25
  return Math.min(radius * zoom, box.width / 2, box.height / 2)
}

const previewDash = (element: QuickConnectSource, zoom: number): string | undefined => {
  if (element.type === 'text') return '4 4'
  if (element.strokeStyle === 'dashed') {
    return `${String(8 * zoom)} ${String((8 + element.strokeWidth) * zoom)}`
  }
  if (element.strokeStyle === 'dotted') {
    return `${String(1.5 * zoom)} ${String((6 + element.strokeWidth) * zoom)}`
  }
  return undefined
}

export const QuickConnect = ({ api, mod, hostRef }: Props) => {
  const { t: translate } = useTranslation()
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const hoveredIdRef = useRef<string | null>(null)
  const pendingRef = useRef<PendingText | null>(null)
  const frameRequestRef = useRef<number | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [direction, setDirection] = useState<QuickConnectDirection | null>(null)
  const [pressed, setPressed] = useState(false)
  const [dragView, setDragView] = useState<{
    direction: QuickConnectDirection
    point?: ScenePoint | null
  } | null>(null)
  const hasCapture = dragView !== null
  const dragging = dragView?.point !== undefined
  const [, setFrame] = useState(0)

  const hover = useCallback((id: string | null) => {
    if (hoveredIdRef.current === id) return
    hoveredIdRef.current = id
    setHoveredId(id)
    setDirection(null)
  }, [])

  const requestFrame = useCallback(() => {
    if (frameRequestRef.current !== null) return
    frameRequestRef.current = window.requestAnimationFrame(() => {
      frameRequestRef.current = null
      setFrame((n) => n + 1)
    })
  }, [])

  const discard = useCallback(
    (ids: QuickConnectIds) => {
      api.updateScene({
        elements: discardQuickConnect(api.getSceneElementsIncludingDeleted(), ids, Date.now()),
        captureUpdate: mod.CaptureUpdateAction.NEVER,
      })
    },
    [api, mod]
  )

  const dropPointAt = useCallback(
    ({ clientX, clientY }: { clientX: number; clientY: number }): ScenePoint | null => {
      const target = document.elementFromPoint(clientX, clientY)
      if (!overlayRef.current?.contains(target) && !target?.matches('canvas.interactive'))
        return null
      return mod.viewportCoordsToSceneCoords({ clientX, clientY }, api.getAppState())
    },
    [api, mod]
  )

  const focusEditor = useCallback(() => {
    const container = hostRef.current?.querySelector<HTMLElement>('.excalidraw-container')
    container?.focus({ preventScroll: true })
    return container
  }, [hostRef])

  const reroute = useCallback(
    (arrowId: string) => {
      const arrow = api.getSceneElements().find((el) => el.id === arrowId)
      if (arrow?.type !== 'arrow' || !arrow.endBinding) return
      mod.mutateElement(arrow, { endBinding: { ...arrow.endBinding } })
    },
    [api, mod]
  )

  const cancelDrag = useCallback(() => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragView(null)
    hover(null)
  }, [hover])

  useEffect(() => {
    if (!hasCapture) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (!dragRef.current || event.key !== 'Escape') return
      event.stopPropagation()
      cancelDrag()
    }
    const onLostCapture = (event: PointerEvent) => {
      if (dragRef.current?.pointerId === event.pointerId) cancelDrag()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', cancelDrag)
    window.addEventListener('lostpointercapture', onLostCapture, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', cancelDrag)
      window.removeEventListener('lostpointercapture', onLostCapture, true)
    }
  }, [hasCapture, cancelDrag])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined

    const isInsideOverlay = (target: EventTarget | null): boolean =>
      target instanceof Node && overlayRef.current?.contains(target) === true

    const isInArrowCorridor = (
      element: QuickConnectSource,
      point: ScenePoint,
      appState: AppState
    ): boolean => {
      const zoom = appState.zoom.value
      const box = boxOf(element)
      return QUICK_CONNECT_DIRECTIONS.some((dir) =>
        containsPoint(
          corridorOf(
            box,
            dir,
            (arrowOffsetPx(dir, element, appState) + ARROW_BUTTON_PX / 2) / zoom,
            ARROW_BUTTON_PX / zoom
          ),
          point
        )
      )
    }

    const onMove = (event: PointerEvent) => {
      if (event.buttons !== 0 || isInsideOverlay(event.target)) return
      const target = event.target
      if (!(target instanceof HTMLCanvasElement) || !target.classList.contains('interactive')) {
        hover(null)
        return
      }
      const appState = api.getAppState()
      const point = mod.viewportCoordsToSceneCoords(
        { clientX: event.clientX, clientY: event.clientY },
        appState
      )
      const elements = api.getSceneElements()
      const currentId = hoveredIdRef.current
      const current = currentId ? elements.find((el) => el.id === currentId) : undefined
      if (current && isQuickConnectSource(current) && isInArrowCorridor(current, point, appState)) {
        return
      }
      const hit = findHoverSource(elements, point)
      if (hit) {
        hover(hit.id)
        return
      }
      const zoom = appState.zoom.value
      if (
        current &&
        isQuickConnectSource(current) &&
        containsPoint(boxOf(current), point, ARROW_OFFSET_PX / zoom)
      ) {
        return
      }
      hover(findNearbySource(elements, point, HOVER_MARGIN_PX / zoom)?.id ?? null)
    }

    const onDown = (event: PointerEvent) => {
      if (isInsideOverlay(event.target)) return
      setPressed(true)
      hover(null)
    }
    const onUp = (event: PointerEvent) => {
      setPressed(false)
      if (dragRef.current?.pointerId === event.pointerId && !isInsideOverlay(event.target))
        cancelDrag()
    }
    const onLeave = () => {
      if (!dragRef.current) hover(null)
    }

    host.addEventListener('pointermove', onMove, { capture: true, passive: true })
    host.addEventListener('pointerdown', onDown, { capture: true, passive: true })
    host.addEventListener('pointerleave', onLeave)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      host.removeEventListener('pointermove', onMove, { capture: true })
      host.removeEventListener('pointerdown', onDown, { capture: true })
      host.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [api, mod, hostRef, hover, cancelDrag])

  useEffect(() => {
    let discardTimer: number | undefined
    const offChange = api.onChange((elements, appState) => {
      if (hoveredIdRef.current) requestFrame()
      const pending = pendingRef.current
      if (!pending) return
      const node = elements.find((el) => el.id === pending.nodeId)
      if (appState.editingTextElement?.id === pending.nodeId) {
        if (!node || node.isDeleted) return
        if (node.width === pending.width && node.height === pending.height) return
        pending.width = node.width
        pending.height = node.height
        const arrow = elements.find((el) => el.id === pending.arrowId)
        if (arrow?.type !== 'arrow' || arrow.isDeleted || arrow.endBinding?.elementId !== node.id)
          return
        const fixedPoint = entryAnchor(node, pending.entry).fixedPoint
        const endBinding = { ...arrow.endBinding, fixedPoint }
        mod.mutateElement(arrow, { endBinding })
        return
      }
      pendingRef.current = null
      if (node && !node.isDeleted) return
      discardTimer = window.setTimeout(() => {
        discard(pending)
      }, 0)
    })
    const offScroll = api.onScrollChange(() => {
      if (hoveredIdRef.current) requestFrame()
    })
    return () => {
      window.clearTimeout(discardTimer)
      offChange()
      offScroll()
    }
  }, [api, mod, requestFrame, discard])

  useEffect(
    () => () => {
      if (frameRequestRef.current !== null) window.cancelAnimationFrame(frameRequestRef.current)
    },
    []
  )

  const startEditing = useCallback(
    (result: QuickConnectResult, entry: QuickConnectDirection) => {
      const container = focusEditor()
      if (result.node.type === 'text') {
        pendingRef.current = {
          sourceId: result.source.id,
          nodeId: result.node.id,
          arrowId: result.arrow.id,
          entry,
          width: result.node.width,
          height: result.node.height,
        }
      }
      flushSync(() => {
        container?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
          })
        )
      })
      const pending = pendingRef.current
      if (pending && api.getAppState().editingTextElement?.id !== pending.nodeId) {
        pendingRef.current = null
        discard(pending)
      }
    },
    [api, focusEditor, discard]
  )

  const create = useCallback(
    (sourceId: string, dir: QuickConnectDirection, dropPoint?: ScenePoint) => {
      const elements = api.getSceneElementsIncludingDeleted()
      const source = elements.find((el) => el.id === sourceId)
      const state = api.getAppState()
      if (isBusy(state) || !source || !isQuickConnectSource(source)) return
      const plan = dropPoint
        ? planDrop(source, dir, dropPoint)
        : planQuickConnect(source, elements, dir)
      const result = buildQuickConnect({
        source,
        plan,
        elements,
        endArrowhead: state.currentItemEndArrowhead,
        now: Date.now(),
      })
      const { node } = result
      const [label] =
        node.type === 'text'
          ? []
          : mod.convertToExcalidrawElements([
              {
                type: 'text',
                text: '',
                x: node.x + node.width / 2,
                y: node.y + node.height / 2,
                containerId: node.id,
                frameId: node.frameId,
                textAlign: 'center',
                verticalAlign: 'middle',
                fontSize: state.currentItemFontSize,
                fontFamily: state.currentItemFontFamily,
                strokeColor: state.currentItemStrokeColor,
                opacity: state.currentItemOpacity,
              },
            ])
      const next = elements.map((el) => (el.id === source.id ? result.source : el))
      if (label?.type === 'text') {
        const boundElements = [
          ...(node.boundElements ?? []),
          { type: 'text' as const, id: label.id },
        ]
        next.push({ ...node, boundElements }, { ...label, index: null })
      } else {
        next.push(node)
      }
      flushSync(() => {
        api.updateScene({
          elements: [...next, result.arrow],
          appState: { selectedElementIds: { [node.id]: true }, selectedGroupIds: {} },
          captureUpdate: mod.CaptureUpdateAction.EVENTUALLY,
        })
        hover(null)
      })
      if (dropPoint) reroute(result.arrow.id)
      startEditing(result, plan.entry)
    },
    [api, mod, hover, reroute, startEditing]
  )

  const connect = useCallback(
    (sourceId: string, dir: QuickConnectDirection, point: ScenePoint) => {
      const elements = api.getSceneElementsIncludingDeleted()
      const source = elements.find((el) => el.id === sourceId)
      const state = api.getAppState()
      if (isBusy(state) || !source || !isQuickConnectSource(source)) return
      const drop = findDropTarget(elements, point, HOVER_MARGIN_PX / state.zoom.value, source.id)
      if (drop.kind === 'source' || drop.kind === 'blocked') return
      if (drop.kind === 'empty') {
        create(source.id, dir, point)
        return
      }
      const target = drop.element
      const result = buildConnection({
        source,
        target,
        direction: dir,
        entry: sideFacing(boxOf(target), point),
        endArrowhead: state.currentItemEndArrowhead,
        now: Date.now(),
      })
      focusEditor()
      api.updateScene({
        elements: [
          ...elements.map((el) =>
            el.id === source.id ? result.source : el.id === target.id ? result.target : el
          ),
          result.arrow,
        ],
        captureUpdate: mod.CaptureUpdateAction.EVENTUALLY,
      })
      reroute(result.arrow.id)
      const routed = api.getSceneElementsIncludingDeleted()
      api.updateScene({ elements, captureUpdate: mod.CaptureUpdateAction.EVENTUALLY })
      api.updateScene({ elements: routed, captureUpdate: mod.CaptureUpdateAction.IMMEDIATELY })
    },
    [api, mod, create, focusEditor, reroute]
  )

  if (!hoveredId || pressed) return null
  const appState = api.getAppState()
  if (isBusy(appState)) return null
  const elements = api.getSceneElements()
  const element = elements.find((el) => el.id === hoveredId)
  if (!element || !isQuickConnectSource(element)) return null

  const arrowLabels: Record<QuickConnectDirection, string> = {
    up: translate('diagram.quickConnectUp'),
    right: translate('diagram.quickConnectRight'),
    down: translate('diagram.quickConnectDown'),
    left: translate('diagram.quickConnectLeft'),
  }
  const zoom = appState.zoom.value
  const toScreen = (p: ScenePoint): ScenePoint => {
    const v = mod.sceneCoordsToViewportCoords({ sceneX: p.x, sceneY: p.y }, appState)
    return { x: v.x - appState.offsetLeft, y: v.y - appState.offsetTop }
  }
  const toScreenBox = (box: SceneBox): SceneBox => {
    const topLeft = toScreen(box)
    return { ...topLeft, width: box.width * zoom, height: box.height * zoom }
  }

  const screenBox = toScreenBox(boxOf(element))
  const preview = dragView?.point
    ? previewDrag(element, elements, dragView.direction, dragView.point, HOVER_MARGIN_PX / zoom)
    : null
  const plan = !dragging && direction ? planQuickConnect(element, elements, direction) : null
  const ghostBox = preview ? preview.ghost : plan ? plan.slot : null
  const ghost = ghostBox ? toScreenBox(ghostBox) : null
  const route = (preview?.route ?? plan?.route ?? []).map(toScreen)
  const targetBox =
    preview?.drop.kind === 'target' ? toScreenBox(boxOf(preview.drop.element)) : null

  const ghostShape = !ghost ? null : element.type === 'ellipse' ? (
    <ellipse
      cx={ghost.x + ghost.width / 2}
      cy={ghost.y + ghost.height / 2}
      rx={ghost.width / 2}
      ry={ghost.height / 2}
    />
  ) : element.type === 'diamond' ? (
    <polygon
      points={toPoints([
        { x: ghost.x + ghost.width / 2, y: ghost.y },
        { x: ghost.x + ghost.width, y: ghost.y + ghost.height / 2 },
        { x: ghost.x + ghost.width / 2, y: ghost.y + ghost.height },
        { x: ghost.x, y: ghost.y + ghost.height / 2 },
      ])}
    />
  ) : (
    <rect
      x={ghost.x}
      y={ghost.y}
      width={ghost.width}
      height={ghost.height}
      rx={element.type === 'text' ? 4 : cornerRadius(element, ghost, zoom)}
    />
  )

  return (
    <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-[3]">
      {route.length > 1 ? (
        <svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          {targetBox ? (
            <rect
              x={targetBox.x - TARGET_PAD_PX}
              y={targetBox.y - TARGET_PAD_PX}
              width={targetBox.width + TARGET_PAD_PX * 2}
              height={targetBox.height + TARGET_PAD_PX * 2}
              rx={6}
              className="fill-primary/10 stroke-primary"
              strokeWidth={2}
            />
          ) : null}
          {ghostShape ? (
            <g
              fill={
                CSS.supports('color', element.backgroundColor) ? element.backgroundColor : 'none'
              }
              stroke={
                CSS.supports('color', element.strokeColor) ? element.strokeColor : 'currentColor'
              }
              strokeWidth={Math.max(1, element.strokeWidth * zoom)}
              strokeLinecap="round"
              strokeDasharray={previewDash(element, zoom)}
              opacity={0.55}
              style={{
                filter:
                  appState.theme === mod.THEME.DARK ? 'invert(93%) hue-rotate(180deg)' : 'none',
              }}
            >
              {ghostShape}
            </g>
          ) : null}
          <polyline
            points={toPoints(route)}
            className="fill-none stroke-primary opacity-60"
            strokeWidth={1.5}
            strokeDasharray="6 4"
          />
          <polygon points={arrowheadOf(route)} className="fill-primary opacity-60" />
        </svg>
      ) : null}
      {QUICK_CONNECT_DIRECTIONS.map((dir) => {
        const Icon = ARROW_ICONS[dir]
        const center = sidePoint(screenBox, dir, arrowOffsetPx(dir, element, appState))
        return (
          <button
            key={dir}
            type="button"
            aria-label={arrowLabels[dir]}
            title={arrowLabels[dir]}
            className={cx(
              'pointer-events-auto absolute flex items-center justify-center rounded-full transition-colors',
              direction === dir || dragView?.direction === dir
                ? 'bg-primary/20 text-primary'
                : 'text-primary/45 hover:text-primary',
              dragging && dragView?.direction !== dir && 'invisible'
            )}
            style={{
              left: center.x - ARROW_BUTTON_PX / 2,
              top: center.y - ARROW_BUTTON_PX / 2,
              width: ARROW_BUTTON_PX,
              height: ARROW_BUTTON_PX,
            }}
            onPointerEnter={() => {
              setDirection(dir)
            }}
            onPointerLeave={() => {
              setDirection((cur) => (cur === dir ? null : cur))
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary || dragRef.current) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragView({ direction: dir })
              dragRef.current = {
                sourceId: element.id,
                direction: dir,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                moved: false,
              }
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current
              if (!drag || drag.pointerId !== event.pointerId || !hasDragged(drag, event)) return
              drag.moved = true
              setDragView({ direction: drag.direction, point: dropPointAt(event) })
            }}
            onPointerUp={(event) => {
              const drag = dragRef.current
              if (!drag || drag.pointerId !== event.pointerId) return
              cancelDrag()
              if (hasDragged(drag, event)) {
                const point = dropPointAt(event)
                if (point) connect(drag.sourceId, drag.direction, point)
              } else {
                create(drag.sourceId, drag.direction)
              }
            }}
            onPointerCancel={cancelDrag}
            onClick={(event) => {
              if (event.detail === 0) create(element.id, dir)
            }}
          >
            <Icon size={18} strokeWidth={2.5} />
          </button>
        )
      })}
    </div>
  )
}
