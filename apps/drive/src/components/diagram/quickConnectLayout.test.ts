import { describe, expect, it } from 'vitest'
import type {
  ExcalidrawElement,
  ExcalidrawRectangleElement,
  ExcalidrawTextElement,
} from '@excalidraw/excalidraw/element/types'
import {
  buildConnection,
  buildQuickConnect,
  discardQuickConnect,
  entryAnchor,
  findDropTarget,
  findFreeSlot,
  findHoverSource,
  planDrop,
  planQuickConnect,
  previewDrag,
  sideFacing,
} from '@/components/diagram/quickConnectLayout'

const base = {
  angle: 0 as ExcalidrawElement['angle'],
  strokeColor: '#1e1e1e',
  backgroundColor: '#ffc9c9',
  fillStyle: 'solid' as const,
  strokeWidth: 2,
  strokeStyle: 'dashed' as const,
  roundness: { type: 3 as const },
  roughness: 1,
  opacity: 90,
  seed: 1,
  version: 1,
  versionNonce: 1,
  index: null,
  isDeleted: false,
  groupIds: ['g1'],
  frameId: null,
  boundElements: null,
  updated: 0,
  link: null,
  locked: false,
}

const rect = (id: string, x: number, y: number, extra: Partial<ExcalidrawRectangleElement> = {}) =>
  ({
    ...base,
    id,
    type: 'rectangle',
    x,
    y,
    width: 200,
    height: 60,
    ...extra,
  }) as ExcalidrawRectangleElement

const text = (id: string, x: number, y: number, extra: Partial<ExcalidrawTextElement> = {}) =>
  ({
    ...base,
    id,
    type: 'text',
    x,
    y,
    width: 120,
    height: 25,
    fontSize: 20,
    fontFamily: 5,
    text: '- Sub list',
    originalText: '- Sub list',
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    autoResize: true,
    lineHeight: 1.25 as ExcalidrawTextElement['lineHeight'],
    ...extra,
  }) as ExcalidrawTextElement

describe('findHoverSource', () => {
  it('returns the container when the pointer is over its label', () => {
    const box = rect('box', 0, 0)
    const label = text('label', 40, 20, { containerId: 'box' })
    expect(findHoverSource([box, label], { x: 50, y: 30 })?.id).toBe('box')
  })

  it('returns nothing when the topmost element under the pointer is locked', () => {
    const below = rect('below', 0, 0)
    const locked = rect('locked', 0, 0, { locked: true })
    expect(findHoverSource([below, locked], { x: 10, y: 10 })).toBeNull()
  })

  it('looks through arrows to the shape beneath', () => {
    const box = rect('box', 0, 0)
    const arrow = { ...rect('arrow', 0, 0), type: 'arrow' } as unknown as ExcalidrawElement
    expect(findHoverSource([box, arrow], { x: 10, y: 10 })?.id).toBe('box')
  })

  it('accepts free text', () => {
    expect(findHoverSource([text('t', 0, 0)], { x: 5, y: 5 })?.id).toBe('t')
  })

  it.each(['diamond', 'ellipse'] as const)('ignores empty corners around the %s', (type) => {
    const below = rect('below', 0, 0)
    const shape = { ...rect('shape', 0, 0), type }
    expect(findHoverSource([below, shape], { x: 10, y: 5 })?.id).toBe('below')
    expect(findHoverSource([shape], { x: 100, y: 30 })?.id).toBe('shape')
  })
})

describe('findFreeSlot', () => {
  it('places the copy one gap away in the chosen direction', () => {
    const box = rect('box', 0, 0)
    expect(findFreeSlot(box, [box], 'right')).toEqual({ x: 300, y: 0, width: 200, height: 60 })
    expect(findFreeSlot(box, [box], 'down')).toEqual({ x: 0, y: 160, width: 200, height: 60 })
  })

  it('slides sideways to the next free spot when the first one is taken', () => {
    const box = rect('box', 0, 0)
    const blocker = text('blocker', 10, 170)
    expect(findFreeSlot(box, [box, blocker], 'down')).toEqual({
      x: 300,
      y: 160,
      width: 200,
      height: 60,
    })
  })

  it('ignores the source label and arrows', () => {
    const box = rect('box', 0, 0)
    const label = text('label', 40, 20, { containerId: 'box' })
    const arrow = { ...rect('arrow', 300, 0), type: 'arrow' } as unknown as ExcalidrawElement
    expect(findFreeSlot(box, [box, label, arrow], 'right').x).toBe(300)
  })

  it('keeps sliding when the nearest thirteen positions are occupied', () => {
    const box = rect('box', 0, 0)
    const obstacles = Array.from({ length: 13 }, (_, i) => rect(String(i), (i - 6) * 300, 160))
    expect(findFreeSlot(box, [box, ...obstacles], 'down')).toMatchObject({ x: 2100, y: 160 })
  })

  it('chooses the nearer side of a tall obstacle', () => {
    const box = rect('box', 0, 0)
    const tall = rect('tall', 300, -70, { height: 1000 })
    expect(findFreeSlot(box, [box, tall], 'right')).toMatchObject({ x: 300, y: -160 })
  })
})

describe('entryAnchor', () => {
  it.each([13, 120, 300])('keeps a five-unit gap when text is %i units wide', (width) => {
    const node = text('target', 330, 100, { width })
    const leftEdge = entryAnchor(node, 'left')
    const rightEdge = entryAnchor(node, 'right')
    expect(leftEdge.fixedPoint[0] * width).toBeCloseTo(-5)
    expect(rightEdge.fixedPoint[0] * width).toBeCloseTo(width + 5)
  })
})

describe('buildQuickConnect', () => {
  it('copies the shape style with no group and binds an elbow arrow to both ends', () => {
    const box = rect('box', 0, 0)
    const elements = [box]
    const result = buildQuickConnect({
      source: box,
      plan: planQuickConnect(box, elements, 'right'),
      elements,
      endArrowhead: 'arrow',
      now: 5,
    })

    expect(result.node).toMatchObject({
      type: 'rectangle',
      x: 300,
      y: 0,
      width: 200,
      height: 60,
      backgroundColor: '#ffc9c9',
      strokeStyle: 'dashed',
      roundness: { type: 3 },
      opacity: 90,
      groupIds: [],
      boundElements: [{ id: result.arrow.id, type: 'arrow' }],
    })
    expect(result.arrow).toMatchObject({
      elbowed: true,
      x: 205,
      y: 30,
      points: [
        [0, 0],
        [90, 0],
      ],
      startArrowhead: null,
      endArrowhead: 'arrow',
    })
    expect(result.arrow.startBinding?.elementId).toBe('box')
    expect(result.arrow.endBinding?.elementId).toBe(result.node.id)
    expect(result.source.boundElements).toEqual([{ id: result.arrow.id, type: 'arrow' }])
    expect(result.source.version).toBe(2)
  })

  it('creates empty free text in the same font when the source is free text', () => {
    const source = text('t', 0, 0)
    const elements = [source]
    const { node } = buildQuickConnect({
      source,
      plan: planQuickConnect(source, elements, 'down'),
      elements,
      endArrowhead: 'arrow',
      now: 5,
    })
    expect(node).toMatchObject({
      type: 'text',
      text: '',
      originalText: '',
      fontSize: 20,
      fontFamily: 5,
      textAlign: 'center',
      containerId: null,
    })
  })

  it('grows new text on the left away from the source', () => {
    const source = text('t', 0, 0)
    const { node } = buildQuickConnect({
      source,
      plan: planQuickConnect(source, [source], 'left'),
      elements: [source],
      endArrowhead: 'arrow',
      now: 5,
    })
    expect(node).toMatchObject({ type: 'text', textAlign: 'right' })
  })

  it('routes an elbow when the copy had to slide sideways', () => {
    const box = rect('box', 0, 0)
    const elements = [box, text('blocker', 10, 170)]
    const { arrow } = buildQuickConnect({
      source: box,
      plan: planQuickConnect(box, elements, 'down'),
      elements,
      endArrowhead: null,
      now: 5,
    })
    expect(arrow.points).toEqual([
      [0, 0],
      [0, 45],
      [300, 45],
      [300, 90],
    ])
  })

  it('keeps the source frame only when the copy lands inside it', () => {
    const frame = {
      ...rect('frame', -50, -50),
      type: 'frame',
      name: null,
      width: 1000,
      height: 200,
    } as unknown as ExcalidrawElement
    const box = rect('box', 0, 0, { frameId: 'frame' })
    const elements = [frame, box]
    const right = buildQuickConnect({
      source: box,
      plan: planQuickConnect(box, elements, 'right'),
      elements,
      endArrowhead: null,
      now: 5,
    })
    const down = buildQuickConnect({
      source: box,
      plan: planQuickConnect(box, elements, 'down'),
      elements,
      endArrowhead: null,
      now: 5,
    })
    expect(right.node.frameId).toBe('frame')
    expect(down.node.frameId).toBeNull()
  })
})

describe('sideFacing', () => {
  it('picks the side the point lies beyond, scaled by the box shape', () => {
    const box = { x: 0, y: 0, width: 200, height: 60 }
    expect(sideFacing(box, { x: 190, y: 30 })).toBe('right')
    expect(sideFacing(box, { x: 190, y: 0 })).toBe('up')
    expect(sideFacing(box, { x: 100, y: 70 })).toBe('down')
    expect(sideFacing(box, { x: -10, y: 30 })).toBe('left')
  })
})

describe('findDropTarget', () => {
  it('returns the shape under the pointer, or the nearest within the margin', () => {
    const source = rect('source', 0, 0)
    const other = rect('other', 400, 0)
    expect(findDropTarget([source, other], { x: 450, y: 30 }, 24, 'source')).toMatchObject({
      kind: 'target',
      element: { id: 'other' },
    })
    expect(findDropTarget([source, other], { x: 390, y: 30 }, 24, 'source')).toMatchObject({
      kind: 'target',
      element: { id: 'other' },
    })
  })

  it('reports the source and empty canvas', () => {
    const source = rect('source', 0, 0)
    expect(findDropTarget([source], { x: 10, y: 10 }, 24, 'source')).toEqual({ kind: 'source' })
    expect(findDropTarget([source], { x: 900, y: 900 }, 24, 'source')).toEqual({ kind: 'empty' })
  })

  it('blocks a drop on a locked or rotated shape', () => {
    const source = rect('source', 0, 0)
    const locked = rect('locked', 400, 0, { locked: true })
    const rotated = rect('rotated', 400, 200, { angle: 0.5 as ExcalidrawElement['angle'] })
    const elements = [source, locked, rotated]
    expect(findDropTarget(elements, { x: 450, y: 30 }, 24, 'source')).toEqual({ kind: 'blocked' })
    expect(findDropTarget(elements, { x: 500, y: 230 }, 24, 'source')).toEqual({ kind: 'blocked' })
  })

  it('includes the 24-pixel boundary at fractional zoom', () => {
    const target = rect('target', 840, 500)
    const zoom = 1.25
    const drop = (gap: number) =>
      findDropTarget([target], { x: target.x - gap / zoom, y: 530 }, 24 / zoom, 'source')
    expect(drop(24).kind).toBe('target')
    expect(drop(25).kind).toBe('empty')
  })

  it.each(['diamond', 'ellipse'] as const)('measures the margin from the %s outline', (type) => {
    const target = { ...rect('target', 0, 0, { width: 200, height: 200 }), type }
    const drop = (x: number, y: number) => findDropTarget([target], { x, y }, 24, 'source')
    expect(drop(1, 1).kind).toBe('empty')
    expect(drop(100, -24).kind).toBe('target')
    const nearEdge = type === 'diamond' ? 34 : 13
    expect(drop(nearEdge, nearEdge).kind).toBe('target')
    expect(drop(nearEdge - 2, nearEdge - 2).kind).toBe('empty')
  })
})

describe('previewDrag', () => {
  const source = rect('source', 0, 0)
  const target = rect('target', 400, 200)

  it('points down into a top edge when dragging from the right', () => {
    const { route, ghost } = previewDrag(source, [source, target], 'right', { x: 500, y: 200 }, 24)
    expect(ghost).toBeNull()
    expect(route.at(-1)).toEqual({ x: 500, y: 195 })
    expect(route.at(-2)?.x).toBe(500)
    expect(route.at(-2)?.y).toBeLessThan(195)
  })

  it('approaches the far side of a target from outside', () => {
    const { route } = previewDrag(source, [source, target], 'right', { x: 600, y: 230 }, 24)
    expect(route.at(-1)).toEqual({ x: 605, y: 230 })
    expect(route.at(-2)?.x).toBeGreaterThan(605)
    expect(route.at(-2)?.y).toBe(230)
  })

  it('goes around an aligned box to reach its far side', () => {
    const next = rect('next', 400, 0)
    const { route } = previewDrag(source, [source, next], 'right', { x: 600, y: 30 }, 24)
    expect(route.some(({ y }) => y < 0 || y > 60)).toBe(true)
    expect(route.at(-2)?.x).toBeGreaterThan(605)
  })

  it('points into the ghost from the side facing the source', () => {
    const { route, ghost } = previewDrag(source, [source], 'right', { x: 500, y: 230 }, 24)
    expect(ghost).toEqual({ x: 400, y: 200, width: 200, height: 60 })
    expect(route.at(-2)?.x).toBe(500)
    expect(route.at(-2)?.y).toBeLessThan(195)
  })
})

describe('planDrop', () => {
  it('centres the copy on the drop point and enters on the side facing the source', () => {
    const source = rect('source', 0, 0)
    const beside = planDrop(source, 'right', { x: 600, y: 30 })
    const below = planDrop(source, 'right', { x: 600, y: 300 })
    expect(beside.slot).toEqual({ x: 500, y: 0, width: 200, height: 60 })
    expect(beside.entry).toBe('left')
    expect(below.slot).toEqual({ x: 500, y: 270, width: 200, height: 60 })
    expect(below.entry).toBe('up')
  })
})

describe('buildConnection', () => {
  it('binds one elbow arrow to both existing shapes and records it on each', () => {
    const source = rect('source', 0, 0)
    const target = rect('target', 400, 200)
    const {
      source: s,
      target: t,
      arrow,
    } = buildConnection({
      source,
      target,
      direction: 'right',
      entry: 'up',
      endArrowhead: 'arrow',
      now: 5,
    })
    expect(arrow.startBinding?.elementId).toBe('source')
    expect(arrow.endBinding).toMatchObject({ elementId: 'target', fixedPoint: [0.5001, -5 / 60] })
    expect(s.boundElements).toEqual([{ id: arrow.id, type: 'arrow' }])
    expect(t.boundElements).toEqual([{ id: arrow.id, type: 'arrow' }])
    expect(t.version).toBe(2)
  })
})

describe('discardQuickConnect', () => {
  it('deletes the arrow and the copy and unhooks the arrow from the source', () => {
    const box = rect('box', 0, 0)
    const elements = [box]
    const result = buildQuickConnect({
      source: box,
      plan: planQuickConnect(box, elements, 'right'),
      elements,
      endArrowhead: 'arrow',
      now: 5,
    })
    const ids = { sourceId: box.id, nodeId: result.node.id, arrowId: result.arrow.id }
    const next = discardQuickConnect([result.source, result.node, result.arrow], ids, 9)
    const [source, node, arrow] = next
    expect(source?.boundElements).toEqual([])
    expect(node?.isDeleted).toBe(true)
    expect(arrow?.isDeleted).toBe(true)
  })
})
