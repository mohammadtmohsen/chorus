import type {
  Arrowhead,
  ExcalidrawElbowArrowElement,
  ExcalidrawElement,
  FixedPoint,
} from '@excalidraw/excalidraw/element/types'

export type QuickConnectDirection = 'up' | 'right' | 'down' | 'left'

export type QuickConnectSource = Extract<
  ExcalidrawElement,
  { type: 'rectangle' | 'diamond' | 'ellipse' | 'text' }
>

export interface ScenePoint {
  x: number
  y: number
}

export interface SceneBox {
  x: number
  y: number
  width: number
  height: number
}

export interface QuickConnectPlan {
  direction: QuickConnectDirection
  entry: QuickConnectDirection
  slot: SceneBox
  route: ScenePoint[]
}

export interface QuickConnectResult {
  source: QuickConnectSource
  node: QuickConnectSource
  arrow: ExcalidrawElbowArrowElement
}

export interface ConnectionResult {
  source: QuickConnectSource
  target: QuickConnectSource
  arrow: ExcalidrawElbowArrowElement
}

export type DropTarget =
  | { kind: 'source' }
  | { kind: 'blocked' }
  | { kind: 'empty' }
  | { kind: 'target'; element: QuickConnectSource }

export interface DragPreview {
  drop: DropTarget
  ghost: SceneBox | null
  route: ScenePoint[]
}

export interface QuickConnectIds {
  sourceId: string
  nodeId: string
  arrowId: string
}

export const QUICK_CONNECT_DIRECTIONS: readonly QuickConnectDirection[] = [
  'up',
  'right',
  'down',
  'left',
]

const NODE_GAP = 100
const BINDING_GAP = 5
const DRAG_BEND_GAP = 35
const CLEARANCE = 20
const HIT_EPSILON = 0.0001
const CENTER_RATIO = 0.5001
const ID_LENGTH = 21
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

const SOURCE_TYPES = new Set<ExcalidrawElement['type']>(['rectangle', 'diamond', 'ellipse', 'text'])

const PASS_THROUGH_TYPES = new Set<ExcalidrawElement['type']>([
  'arrow',
  'line',
  'freedraw',
  'frame',
  'magicframe',
  'selection',
])

const OPPOSITE: Record<QuickConnectDirection, QuickConnectDirection> = {
  up: 'down',
  right: 'left',
  down: 'up',
  left: 'right',
}

const TEXT_ALIGN = { up: 'center', down: 'center', left: 'left', right: 'right' } as const

const randomInteger = (): number => Math.floor(Math.random() * 2 ** 31)

const randomElementId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(ID_LENGTH)), (byte) =>
    ID_ALPHABET.charAt(byte & 63)
  ).join('')

const isHorizontal = (direction: QuickConnectDirection): boolean =>
  direction === 'left' || direction === 'right'

export const isQuickConnectSource = (element: ExcalidrawElement): element is QuickConnectSource =>
  SOURCE_TYPES.has(element.type) &&
  !element.isDeleted &&
  !element.locked &&
  element.angle === 0 &&
  !(element.type === 'text' && element.containerId !== null)

export const boxOf = (element: ExcalidrawElement): SceneBox => {
  if (element.angle === 0) {
    return { x: element.x, y: element.y, width: element.width, height: element.height }
  }
  const angle = Number(element.angle)
  const cos = Math.abs(Math.cos(angle))
  const sin = Math.abs(Math.sin(angle))
  const width = element.width * cos + element.height * sin
  const height = element.width * sin + element.height * cos
  return {
    x: element.x + element.width / 2 - width / 2,
    y: element.y + element.height / 2 - height / 2,
    width,
    height,
  }
}

export const containsPoint = (box: SceneBox, point: ScenePoint, margin = 0): boolean =>
  point.x >= box.x - margin &&
  point.x <= box.x + box.width + margin &&
  point.y >= box.y - margin &&
  point.y <= box.y + box.height + margin

const overlaps = (a: SceneBox, b: SceneBox, margin: number): boolean =>
  a.x < b.x + b.width + margin &&
  b.x < a.x + a.width + margin &&
  a.y < b.y + b.height + margin &&
  b.y < a.y + a.height + margin

const containsBox = (outer: SceneBox, inner: SceneBox): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height

export const sidePoint = (
  box: SceneBox,
  direction: QuickConnectDirection,
  distance: number
): ScenePoint => {
  switch (direction) {
    case 'up':
      return { x: box.x + box.width / 2, y: box.y - distance }
    case 'down':
      return { x: box.x + box.width / 2, y: box.y + box.height + distance }
    case 'left':
      return { x: box.x - distance, y: box.y + box.height / 2 }
    case 'right':
      return { x: box.x + box.width + distance, y: box.y + box.height / 2 }
  }
}

export const corridorOf = (
  box: SceneBox,
  direction: QuickConnectDirection,
  length: number,
  halfWidth: number
): SceneBox => {
  const mid = sidePoint(box, direction, 0)
  switch (direction) {
    case 'up':
      return { x: mid.x - halfWidth, y: mid.y - length, width: halfWidth * 2, height: length }
    case 'down':
      return { x: mid.x - halfWidth, y: mid.y, width: halfWidth * 2, height: length }
    case 'left':
      return { x: mid.x - length, y: mid.y - halfWidth, width: length, height: halfWidth * 2 }
    case 'right':
      return { x: mid.x, y: mid.y - halfWidth, width: length, height: halfWidth * 2 }
  }
}

const shapeAt = (
  elements: readonly ExcalidrawElement[],
  point: ScenePoint
): ExcalidrawElement | null => {
  for (let i = elements.length - 1; i >= 0; i--) {
    const element = elements[i]
    if (!element || element.isDeleted || PASS_THROUGH_TYPES.has(element.type)) continue
    const box = boxOf(element)
    if (!containsPoint(box, point)) continue
    if (element.angle === 0 && (element.type === 'diamond' || element.type === 'ellipse')) {
      const dx = Math.abs(((point.x - box.x) * 2) / box.width - 1)
      const dy = Math.abs(((point.y - box.y) * 2) / box.height - 1)
      if (element.type === 'diamond' ? dx + dy > 1 : dx * dx + dy * dy > 1) continue
    }
    const containerId = element.type === 'text' ? element.containerId : null
    return containerId ? (elements.find((el) => el.id === containerId) ?? null) : element
  }
  return null
}

export const findHoverSource = (
  elements: readonly ExcalidrawElement[],
  point: ScenePoint
): QuickConnectSource | null => {
  const shape = shapeAt(elements, point)
  return shape && isQuickConnectSource(shape) ? shape : null
}

const distanceToSource = (element: QuickConnectSource, point: ScenePoint): number => {
  const rx = element.width / 2
  const ry = element.height / 2
  const x = Math.abs(point.x - element.x - rx)
  const y = Math.abs(point.y - element.y - ry)
  if (element.type === 'diamond' && rx > 0 && ry > 0) {
    if (x / rx + y / ry <= 1) return 0
    const projection = (x * rx + (ry - y) * ry) / (rx * rx + ry * ry)
    const t = Math.min(1, Math.max(0, projection))
    return Math.hypot(x - t * rx, y - (1 - t) * ry)
  }
  if (element.type === 'ellipse' && rx > 0 && ry > 0) {
    if (Math.hypot(x / rx, y / ry) <= 1) return 0
    let low = 0
    let high = Math.PI / 2
    while (high - low > 1e-9) {
      const angle = (low + high) / 2
      const dx = x - rx * Math.cos(angle)
      const dy = y - ry * Math.sin(angle)
      if (dx * rx * Math.sin(angle) < dy * ry * Math.cos(angle)) low = angle
      else high = angle
    }
    return Math.hypot(x - rx * Math.cos(high), y - ry * Math.sin(high))
  }
  return Math.hypot(Math.max(x - rx, 0), Math.max(y - ry, 0))
}

export const findNearbySource = (
  elements: readonly ExcalidrawElement[],
  point: ScenePoint,
  margin: number
): QuickConnectSource | null => {
  let nearest: QuickConnectSource | null = null
  let nearestDistance = margin + HIT_EPSILON
  for (const element of elements) {
    if (!isQuickConnectSource(element) || !containsPoint(element, point, nearestDistance)) continue
    const distance = distanceToSource(element, point)
    if (distance > nearestDistance) continue
    nearest = element
    nearestDistance = distance
  }
  return nearest
}

export const findFreeSlot = (
  source: QuickConnectSource,
  elements: readonly ExcalidrawElement[],
  direction: QuickConnectDirection
): SceneBox => {
  const slot = boxOf(source)
  const horizontal = isHorizontal(direction)
  const sign = direction === 'right' || direction === 'down' ? 1 : -1
  if (horizontal) slot.x += sign * (slot.width + NODE_GAP)
  else slot.y += sign * (slot.height + NODE_GAP)
  const obstacles = elements
    .filter(
      (el) =>
        !el.isDeleted &&
        !PASS_THROUGH_TYPES.has(el.type) &&
        el.id !== source.id &&
        !(el.type === 'text' && el.containerId === source.id)
    )
    .map(boxOf)
  if (!obstacles.some((box) => overlaps(box, slot, CLEARANCE))) return slot

  const axis = horizontal ? 'y' : 'x'
  const size = horizontal ? 'height' : 'width'
  const step = slot[size] + NODE_GAP
  const nearest = (side: 1 | -1): number => {
    const candidate = { ...slot }
    const edge = (box: SceneBox) => (side === 1 ? box[axis] : -(box[axis] + box[size]))
    for (const box of obstacles.sort((a, b) => edge(a) - edge(b))) {
      if (!overlaps(box, candidate, CLEARANCE)) continue
      const distance = edge(box) + box[size] + CLEARANCE - edge(slot)
      candidate[axis] = slot[axis] + side * Math.ceil(distance / step) * step
    }
    return candidate[axis]
  }
  const positive = nearest(1)
  const negative = nearest(-1)
  slot[axis] = positive - slot[axis] <= slot[axis] - negative ? positive : negative
  return slot
}

const anchorOf = (
  box: SceneBox,
  side: QuickConnectDirection
): { point: ScenePoint; fixedPoint: FixedPoint } => {
  const width = Math.max(box.width, 1)
  const height = Math.max(box.height, 1)
  const point = sidePoint(box, side, BINDING_GAP)
  switch (side) {
    case 'up':
      return { point, fixedPoint: [CENTER_RATIO, -BINDING_GAP / height] }
    case 'down':
      return { point, fixedPoint: [CENTER_RATIO, 1 + BINDING_GAP / height] }
    case 'left':
      return { point, fixedPoint: [-BINDING_GAP / width, CENTER_RATIO] }
    case 'right':
      return { point, fixedPoint: [1 + BINDING_GAP / width, CENTER_RATIO] }
  }
}

export const entryAnchor = (box: SceneBox, entry: QuickConnectDirection) => anchorOf(box, entry)

export const sideFacing = (box: SceneBox, point: ScenePoint): QuickConnectDirection => {
  const dx = (point.x - (box.x + box.width / 2)) / Math.max(box.width, 1)
  const dy = (point.y - (box.y + box.height / 2)) / Math.max(box.height, 1)
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'down' : 'up'
}

export const findDropTarget = (
  elements: readonly ExcalidrawElement[],
  point: ScenePoint,
  margin: number,
  sourceId: string
): DropTarget => {
  const shape = shapeAt(elements, point)
  if (shape && SOURCE_TYPES.has(shape.type) && !isQuickConnectSource(shape)) {
    return { kind: 'blocked' }
  }
  const under = shape && isQuickConnectSource(shape) ? shape : null
  const hit = under ?? findNearbySource(elements, point, margin)
  if (!hit) return { kind: 'empty' }
  return hit.id === sourceId ? { kind: 'source' } : { kind: 'target', element: hit }
}

const routeBetween = (
  start: ScenePoint,
  end: ScenePoint,
  direction: QuickConnectDirection
): ScenePoint[] => {
  if (isHorizontal(direction)) {
    if (Math.abs(start.y - end.y) < 0.5) return [start, { x: end.x, y: start.y }]
    const midX = (start.x + end.x) / 2
    return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
  }
  if (Math.abs(start.x - end.x) < 0.5) return [start, { x: start.x, y: end.y }]
  const midY = (start.y + end.y) / 2
  return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]
}

const dragRoute = (
  source: SceneBox,
  direction: QuickConnectDirection,
  target: SceneBox,
  entry: QuickConnectDirection
): ScenePoint[] => {
  const start = sidePoint(source, direction, BINDING_GAP)
  const end = sidePoint(target, entry, BINDING_GAP)
  const horizontal = isHorizontal(direction)
  const axis = horizontal ? 'x' : 'y'
  const cross = horizontal ? 'y' : 'x'
  const exit = sidePoint(source, direction, BINDING_GAP + DRAG_BEND_GAP)
  const approach = sidePoint(target, entry, BINDING_GAP + DRAG_BEND_GAP)
  const ahead = (end[axis] - start[axis]) * (exit[axis] - start[axis]) > 0

  if (horizontal !== isHorizontal(entry)) {
    if (ahead && (start[cross] - end[cross]) * (approach[cross] - end[cross]) > 0) {
      return [start, { ...start, [axis]: end[axis] }, end]
    }
    return [start, exit, { ...exit, [cross]: approach[cross] }, approach, end]
  }
  if (entry !== direction && ahead) return routeBetween(start, end, direction)
  const size = horizontal ? 'height' : 'width'
  if (Math.abs(start[cross] - end[cross]) <= Math.max(source[size], target[size]) / 2) {
    const bend =
      Math.max(source[cross] + source[size], target[cross] + target[size]) + DRAG_BEND_GAP
    return [start, exit, { ...exit, [cross]: bend }, { ...approach, [cross]: bend }, approach, end]
  }
  if (entry === direction) {
    const bend = ahead ? approach[axis] : exit[axis]
    return [start, { ...start, [axis]: bend }, { ...end, [axis]: bend }, end]
  }
  return [start, ...routeBetween(exit, approach, horizontal ? 'up' : 'left'), end]
}

export const planQuickConnect = (
  source: QuickConnectSource,
  elements: readonly ExcalidrawElement[],
  direction: QuickConnectDirection
): QuickConnectPlan => {
  const slot = findFreeSlot(source, elements, direction)
  const entry = OPPOSITE[direction]
  const start = anchorOf(boxOf(source), direction).point
  const end = anchorOf(slot, entry).point
  return { direction, entry, slot, route: routeBetween(start, end, direction) }
}

export const planDrop = (
  source: QuickConnectSource,
  direction: QuickConnectDirection,
  point: ScenePoint
): QuickConnectPlan => {
  const sourceBox = boxOf(source)
  const slot = {
    x: point.x - sourceBox.width / 2,
    y: point.y - sourceBox.height / 2,
    width: sourceBox.width,
    height: sourceBox.height,
  }
  const entry = sideFacing(slot, sidePoint(sourceBox, direction, 0))
  return { direction, entry, slot, route: dragRoute(sourceBox, direction, slot, entry) }
}

export const previewDrag = (
  source: QuickConnectSource,
  elements: readonly ExcalidrawElement[],
  direction: QuickConnectDirection,
  point: ScenePoint,
  margin: number
): DragPreview => {
  const drop = findDropTarget(elements, point, margin, source.id)
  if (drop.kind === 'source' || drop.kind === 'blocked') return { drop, ghost: null, route: [] }
  if (drop.kind === 'target') {
    const targetBox = boxOf(drop.element)
    const route = dragRoute(boxOf(source), direction, targetBox, sideFacing(targetBox, point))
    return { drop, ghost: null, route }
  }
  const plan = planDrop(source, direction, point)
  return { drop, ghost: plan.slot, route: plan.route }
}

const frameIdFor = (
  source: QuickConnectSource,
  slot: SceneBox,
  elements: readonly ExcalidrawElement[]
): string | null => {
  if (!source.frameId) return null
  const frame = elements.find((el) => el.id === source.frameId && !el.isDeleted)
  return frame && containsBox(boxOf(frame), slot) ? frame.id : null
}

const bump = <T extends ExcalidrawElement>(element: T, updates: Partial<T>, now: number): T => ({
  ...element,
  ...updates,
  version: element.version + 1,
  versionNonce: randomInteger(),
  updated: now,
})

const elbowArrow = ({
  id,
  source,
  targetId,
  start,
  end,
  route,
  frameId,
  endArrowhead,
  now,
}: {
  id: string
  source: QuickConnectSource
  targetId: string
  start: { point: ScenePoint; fixedPoint: FixedPoint }
  end: { fixedPoint: FixedPoint }
  route: readonly ScenePoint[]
  frameId: string | null
  endArrowhead: Arrowhead | null
  now: number
}): ExcalidrawElbowArrowElement => {
  const origin = route[0] ?? start.point
  const offsets = route.map((p): [number, number] => [p.x - origin.x, p.y - origin.y])
  const xs = offsets.map(([x]) => x)
  const ys = offsets.map(([, y]) => y)
  return {
    id,
    type: 'arrow',
    x: origin.x,
    y: origin.y,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    angle: source.angle,
    strokeColor: source.strokeColor,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: source.strokeWidth,
    strokeStyle: source.strokeStyle,
    roundness: null,
    roughness: source.roughness,
    opacity: source.opacity,
    seed: randomInteger(),
    version: 1,
    versionNonce: randomInteger(),
    index: null,
    isDeleted: false,
    groupIds: [],
    frameId,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
    points: offsets,
    lastCommittedPoint: null,
    startBinding: { elementId: source.id, focus: 0, gap: 0, fixedPoint: start.fixedPoint },
    endBinding: { elementId: targetId, focus: 0, gap: 0, fixedPoint: end.fixedPoint },
    startArrowhead: null,
    endArrowhead,
    elbowed: true,
    fixedSegments: null,
    startIsSpecial: null,
    endIsSpecial: null,
  }
}

export const buildQuickConnect = ({
  source,
  plan,
  elements,
  endArrowhead,
  now,
}: {
  source: QuickConnectSource
  plan: QuickConnectPlan
  elements: readonly ExcalidrawElement[]
  endArrowhead: Arrowhead | null
  now: number
}): QuickConnectResult => {
  const nodeId = randomElementId()
  const arrowId = randomElementId()
  const frameId = frameIdFor(source, plan.slot, elements)

  const shared = {
    id: nodeId,
    x: plan.slot.x,
    y: plan.slot.y,
    width: plan.slot.width,
    height: plan.slot.height,
    strokeColor: source.strokeColor,
    backgroundColor: source.backgroundColor,
    fillStyle: source.fillStyle,
    strokeWidth: source.strokeWidth,
    strokeStyle: source.strokeStyle,
    roundness: source.roundness,
    roughness: source.roughness,
    opacity: source.opacity,
    seed: randomInteger(),
    version: 1,
    versionNonce: randomInteger(),
    index: null,
    isDeleted: false,
    groupIds: [],
    frameId,
    boundElements: [{ id: arrowId, type: 'arrow' as const }],
    updated: now,
    link: null,
    locked: false,
  }

  const node: QuickConnectSource =
    source.type === 'text'
      ? {
          ...shared,
          type: 'text',
          angle: source.angle,
          fontSize: source.fontSize,
          fontFamily: source.fontFamily,
          text: '',
          originalText: '',
          textAlign: source.autoResize ? TEXT_ALIGN[plan.entry] : source.textAlign,
          verticalAlign: source.verticalAlign,
          containerId: null,
          autoResize: source.autoResize,
          lineHeight: source.lineHeight,
        }
      : { ...shared, type: source.type, angle: source.angle }

  const arrow = elbowArrow({
    id: arrowId,
    source,
    targetId: nodeId,
    start: anchorOf(boxOf(source), plan.direction),
    end: anchorOf(plan.slot, plan.entry),
    route: plan.route,
    frameId: frameId !== null && frameId === source.frameId ? frameId : null,
    endArrowhead,
    now,
  })

  const updatedSource = bump(
    source,
    { boundElements: [...(source.boundElements ?? []), { id: arrowId, type: 'arrow' }] },
    now
  )

  return { source: updatedSource, node, arrow }
}

export const buildConnection = ({
  source,
  target,
  direction,
  entry,
  endArrowhead,
  now,
}: {
  source: QuickConnectSource
  target: QuickConnectSource
  direction: QuickConnectDirection
  entry: QuickConnectDirection
  endArrowhead: Arrowhead | null
  now: number
}): ConnectionResult => {
  const arrowId = randomElementId()
  const start = anchorOf(boxOf(source), direction)
  const end = anchorOf(boxOf(target), entry)
  const bound = { id: arrowId, type: 'arrow' as const }
  return {
    source: bump(source, { boundElements: [...(source.boundElements ?? []), bound] }, now),
    target: bump(target, { boundElements: [...(target.boundElements ?? []), bound] }, now),
    arrow: elbowArrow({
      id: arrowId,
      source,
      targetId: target.id,
      start,
      end,
      route: dragRoute(boxOf(source), direction, boxOf(target), entry),
      frameId: source.frameId !== null && source.frameId === target.frameId ? source.frameId : null,
      endArrowhead,
      now,
    }),
  }
}

export const discardQuickConnect = (
  elements: readonly ExcalidrawElement[],
  ids: QuickConnectIds,
  now: number
): ExcalidrawElement[] =>
  elements.map((el) => {
    if ((el.id === ids.arrowId || el.id === ids.nodeId) && !el.isDeleted) {
      return bump(el, { isDeleted: true }, now)
    }
    if (el.id === ids.sourceId && el.boundElements?.some((b) => b.id === ids.arrowId)) {
      return bump(el, { boundElements: el.boundElements.filter((b) => b.id !== ids.arrowId) }, now)
    }
    return el
  })
