import { describe, expect, it } from 'vitest'
import type { DriveFolder } from '@/types/drive'
import {
  blockedDropTargets,
  blockedSiblingTargets,
  decodeDragItem,
  descendantFolderIds,
  dropPositionFor,
  encodeDragItem,
  type DragItem,
} from './treeDnd'

const folder = (id: string, parentId: string | null): DriveFolder => ({
  id,
  parentId,
  name: id.toUpperCase(),
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
})

const FOLDERS: DriveFolder[] = [
  folder('a', null),
  folder('a1', 'a'),
  folder('a1x', 'a1'),
  folder('a2', 'a'),
  folder('b', null),
]

const sorted = (ids: ReadonlySet<string>): string[] => [...ids].sort()

describe('descendantFolderIds', () => {
  it('collects every folder below one, at any depth', () => {
    expect(sorted(descendantFolderIds(FOLDERS, 'a'))).toEqual(['a1', 'a1x', 'a2'])
  })

  it('is empty for a leaf folder', () => {
    expect(descendantFolderIds(FOLDERS, 'b').size).toBe(0)
  })

  it('treats a null parent as the root sentinel', () => {
    expect(sorted(descendantFolderIds(FOLDERS, 'root'))).toEqual(['a', 'a1', 'a1x', 'a2', 'b'])
  })

  it('never includes the folder it started from', () => {
    expect(descendantFolderIds(FOLDERS, 'a').has('a')).toBe(false)
  })

  it('terminates on a corrupt parent chain instead of hanging', () => {
    const cyclic = [folder('x', 'y'), folder('y', 'x')]
    expect(sorted(descendantFolderIds(cyclic, 'x'))).toEqual(['x', 'y'])
  })
})

describe('blockedDropTargets', () => {
  it('blocks nothing when no drag is in flight', () => {
    expect(blockedDropTargets(FOLDERS, null).size).toBe(0)
  })

  it('blocks a dragged folder, its whole subtree, and where it already lives', () => {
    const item: DragItem = { kind: 'folder', id: 'a', parentId: 'root' }
    expect(sorted(blockedDropTargets(FOLDERS, item))).toEqual(['a', 'a1', 'a1x', 'a2', 'root'])
  })

  it('blocks only the current parent for a file, which cannot create a cycle', () => {
    const item: DragItem = { kind: 'file', id: 'f1', parentId: 'a' }
    expect(sorted(blockedDropTargets(FOLDERS, item))).toEqual(['a'])
  })

  it('leaves a sibling subtree droppable', () => {
    const item: DragItem = { kind: 'folder', id: 'a1', parentId: 'a' }
    const blocked = blockedDropTargets(FOLDERS, item)
    expect(blocked.has('b')).toBe(false)
    expect(blocked.has('a2')).toBe(false)
    expect(blocked.has('a')).toBe(true)
    expect(blocked.has('a1')).toBe(true)
    expect(blocked.has('a1x')).toBe(true)
  })

  it('blocks the root for something already at the top level', () => {
    const item: DragItem = { kind: 'file', id: 'f1', parentId: 'root' }
    expect(blockedDropTargets(FOLDERS, item).has('root')).toBe(true)
  })
})

describe('encodeDragItem / decodeDragItem', () => {
  it('round-trips an item', () => {
    const item: DragItem = { kind: 'folder', id: 'abc', parentId: 'root' }
    expect(decodeDragItem(encodeDragItem(item))).toEqual(item)
  })

  it.each([
    ['empty payload', ''],
    ['not json', 'not json at all'],
    ['json but not an object', '"a string"'],
    ['null', 'null'],
    ['unknown kind', '{"kind":"wormhole","id":"a","parentId":"root"}'],
    ['missing id', '{"kind":"file","parentId":"root"}'],
    ['empty id', '{"kind":"file","id":"","parentId":"root"}'],
    ['missing parent', '{"kind":"file","id":"a"}'],
    ['non-string parent', '{"kind":"file","id":"a","parentId":7}'],
  ])('returns null for %s', (_label, raw) => {
    expect(decodeDragItem(raw)).toBeNull()
  })

  it('never throws, whatever lands on the drag', () => {
    expect(() => decodeDragItem('{"kind":')).not.toThrow()
    expect(() => decodeDragItem('[1,2,3]')).not.toThrow()
  })
})

describe('dropPositionFor', () => {
  const H = 100

  it('splits a nestable row 30 / 40 / 30', () => {
    expect(dropPositionFor(0, H, true)).toBe('before')
    expect(dropPositionFor(29, H, true)).toBe('before')
    expect(dropPositionFor(30, H, true)).toBe('inside')
    expect(dropPositionFor(50, H, true)).toBe('inside')
    expect(dropPositionFor(70, H, true)).toBe('inside')
    expect(dropPositionFor(71, H, true)).toBe('after')
    expect(dropPositionFor(100, H, true)).toBe('after')
  })

  it('splits a non-nestable row evenly, with no inside band', () => {
    expect(dropPositionFor(0, H, false)).toBe('before')
    expect(dropPositionFor(49, H, false)).toBe('before')
    expect(dropPositionFor(50, H, false)).toBe('after')
    expect(dropPositionFor(100, H, false)).toBe('after')
  })

  it('clamps a pointer that reports outside the row', () => {
    expect(dropPositionFor(-20, H, true)).toBe('before')
    expect(dropPositionFor(500, H, true)).toBe('after')
  })

  it('does not divide by zero before layout settles', () => {
    expect(dropPositionFor(0, 0, true)).toBe('inside')
    expect(dropPositionFor(0, 0, false)).toBe('before')
  })
})

describe('blockedSiblingTargets', () => {
  const folders: DriveFolder[] = [
    { id: 'a', parentId: null, name: 'a', createdAt: '', updatedAt: '' },
    { id: 'b', parentId: 'a', name: 'b', createdAt: '', updatedAt: '' },
    { id: 'c', parentId: 'b', name: 'c', createdAt: '', updatedAt: '' },
    { id: 'd', parentId: null, name: 'd', createdAt: '', updatedAt: '' },
  ]

  it('blocks the dragged row itself — adjacent to itself is a no-op', () => {
    const item: DragItem = { kind: 'file', id: 'f1', parentId: 'root' }
    expect(blockedSiblingTargets(folders, item).has('f1')).toBe(true)
  })

  it('blocks a folder from being placed among its own descendants', () => {
    const item: DragItem = { kind: 'folder', id: 'a', parentId: 'root' }
    const blocked = blockedSiblingTargets(folders, item)
    expect(blocked.has('b')).toBe(true)
    expect(blocked.has('c')).toBe(true)
    expect(blocked.has('d')).toBe(false)
  })

  it('does NOT block the current parent — reordering in place is the point', () => {
    const item: DragItem = { kind: 'file', id: 'f1', parentId: 'a' }
    expect(blockedSiblingTargets(folders, item).has('a')).toBe(false)
    expect(blockedDropTargets(folders, item).has('a')).toBe(true)
  })

  it('is empty with no drag in flight', () => {
    expect(blockedSiblingTargets(folders, null).size).toBe(0)
  })
})
