import { describe, expect, it } from 'vitest'
import type { DriveFolder, DriveSearchResultFile } from '@/types/drive'
import { buildSearchTree } from './searchTree'

const folder = (id: string, parentId: string | null): DriveFolder => ({
  id,
  parentId,
  name: id,
  createdAt: '',
  updatedAt: '',
})

const file = (id: string, folderId: string | null): DriveSearchResultFile => ({
  id,
  folderId,
  name: id,
  mimeType: 'text/markdown',
  sizeBytes: 0,
  surface: 'md',
  createdAt: '',
  updatedAt: '',
})

const ALL: DriveFolder[] = [
  folder('a', null),
  folder('b', 'a'),
  folder('c', 'b'),
  folder('d', null),
]

describe('buildSearchTree', () => {
  it('is empty when nothing matched', () => {
    const tree = buildSearchTree(ALL, [], [])
    expect(tree.matchCount).toBe(0)
    expect(tree.folders.size).toBe(0)
    expect(tree.files.size).toBe(0)
  })

  it('reveals the whole ancestor chain of a matched folder', () => {
    const tree = buildSearchTree(ALL, [folder('c', 'b')], [])

    expect(tree.folders.get('root')?.map((f) => f.id)).toEqual(['a'])
    expect(tree.folders.get('a')?.map((f) => f.id)).toEqual(['b'])
    expect(tree.folders.get('b')?.map((f) => f.id)).toEqual(['c'])
    expect(tree.matchCount).toBe(1)
  })

  it('reveals the ancestor chain of a matched file', () => {
    const tree = buildSearchTree(ALL, [], [file('deep.md', 'c')])

    expect(tree.folders.get('root')?.map((f) => f.id)).toEqual(['a'])
    expect(tree.folders.get('a')?.map((f) => f.id)).toEqual(['b'])
    expect(tree.folders.get('b')?.map((f) => f.id)).toEqual(['c'])
    expect(tree.files.get('c')?.map((f) => f.id)).toEqual(['deep.md'])
  })

  it('puts root-level files under root', () => {
    const tree = buildSearchTree(ALL, [], [file('top.md', null)])

    expect(tree.files.get('root')?.map((f) => f.id)).toEqual(['top.md'])
    expect(tree.folders.size).toBe(0)
  })

  it('does not duplicate a folder revealed by two different matches', () => {
    const tree = buildSearchTree(ALL, [], [file('one.md', 'c'), file('two.md', 'c')])

    expect(tree.folders.get('b')?.map((f) => f.id)).toEqual(['c'])
    expect(tree.files.get('c')?.map((f) => f.id)).toEqual(['one.md', 'two.md'])
  })

  it('keeps siblings in the flat list order, not discovery order', () => {
    const tree = buildSearchTree(ALL, [folder('d', null), folder('a', null)], [])

    expect(tree.folders.get('root')?.map((f) => f.id)).toEqual(['a', 'd'])
  })

  it('survives a corrupt parent chain instead of hanging', () => {
    const cyclic: DriveFolder[] = [folder('x', 'y'), folder('y', 'x')]

    expect(() => buildSearchTree(cyclic, [folder('x', 'y')], [])).not.toThrow()
  })

  it('does not crash on a match whose parent is missing — but cannot render it', () => {
    const tree = buildSearchTree(ALL, [], [file('orphan.md', 'gone')])

    expect(tree.files.get('gone')?.map((f) => f.id)).toEqual(['orphan.md'])
    expect(tree.folders.get('root')).toBeUndefined()
  })
})
