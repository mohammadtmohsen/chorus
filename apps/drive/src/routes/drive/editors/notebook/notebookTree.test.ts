import { describe, expect, it } from 'vitest'
import type { NotebookContent } from '@/types/drive'
import {
  countSubtree,
  createTab,
  findTab,
  firstLeafTabId,
  flattenTabs,
  insertTab,
  invalidDropTargets,
  isContainerTab,
  moveTab,
  moveTabToRoot,
  normalizeNotebook,
  removeTab,
  updateTabContent,
  updateTabTitle,
} from './notebookTree'

const tree = (): NotebookContent => ({
  v: 1,
  tabs: [
    {
      id: 'a',
      title: 'A',
      type: 'folder',
      content: null,
      children: [
        { id: 'a1', title: 'A1', type: 'word', content: { html: '<p>hi</p>' } },
        {
          id: 'a2',
          title: 'A2',
          type: 'folder',
          content: null,
          children: [{ id: 'a2x', title: 'A2X', type: 'md', content: 'deep' }],
        },
      ],
    },
    { id: 'b', title: 'B', type: 'json', content: {} },
  ],
  activeTabId: 'a1',
})

const ids = (content: NotebookContent): string[] => flattenTabs(content).map((t) => t.id)

describe('flattenTabs / findTab', () => {
  it('walks depth-first in tree order', () => {
    expect(ids(tree())).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
  })

  it('finds tabs at any depth and returns null otherwise', () => {
    expect(findTab(tree(), 'a2x')?.title).toBe('A2X')
    expect(findTab(tree(), 'nope')).toBeNull()
  })
})

describe('isContainerTab / firstLeafTabId', () => {
  it('treats only folders as containers', () => {
    expect(isContainerTab('folder')).toBe(true)
    expect(isContainerTab('word')).toBe(false)
  })

  it('skips folders when resolving the first activatable tab', () => {
    expect(firstLeafTabId(tree())).toBe('a1')
  })

  it('returns null when the notebook holds only folders', () => {
    const foldersOnly: NotebookContent = {
      v: 1,
      tabs: [{ id: 'f', title: 'F', type: 'folder', content: null }],
    }
    expect(firstLeafTabId(foldersOnly)).toBeNull()
  })
})

describe('immutability', () => {
  it('does not mutate the input when updating content', () => {
    const before = tree()
    const snapshot = JSON.stringify(before)
    const after = updateTabContent(before, 'a2x', 'changed')
    expect(JSON.stringify(before)).toBe(snapshot)
    expect(findTab(after, 'a2x')?.content).toBe('changed')
  })

  it('does not mutate the input when renaming', () => {
    const before = tree()
    const snapshot = JSON.stringify(before)
    const after = updateTabTitle(before, 'b', 'Renamed')
    expect(JSON.stringify(before)).toBe(snapshot)
    expect(findTab(after, 'b')?.title).toBe('Renamed')
  })
})

describe('insertTab', () => {
  it('appends at the root when no ref is given', () => {
    const next = insertTab(tree(), createTab('md', 'New'), null)
    expect(next.tabs.at(-1)?.title).toBe('New')
  })

  it('inserts as a sibling directly after the ref', () => {
    const next = insertTab(tree(), { ...createTab('md'), id: 'n' }, 'a1')
    expect(ids(next)).toEqual(['a', 'a1', 'n', 'a2', 'a2x', 'b'])
  })

  it('inserts as the last child when asChild, and expands the parent', () => {
    const collapsed: NotebookContent = {
      v: 1,
      tabs: [{ id: 'f', title: 'F', type: 'folder', content: null, collapsed: true }],
    }
    const next = insertTab(collapsed, { ...createTab('md'), id: 'n' }, 'f', true)
    expect(findTab(next, 'f')?.children?.map((c) => c.id)).toEqual(['n'])
    expect(findTab(next, 'f')?.collapsed).toBe(false)
  })
})

describe('removeTab', () => {
  it('removes a subtree and reports what was removed', () => {
    const { content, removed } = removeTab(tree(), 'a2')
    expect(removed?.id).toBe('a2')
    expect(ids(content)).toEqual(['a', 'a1', 'b'])
  })

  it('reports null for an unknown id and leaves the tree alone', () => {
    const { content, removed } = removeTab(tree(), 'nope')
    expect(removed).toBeNull()
    expect(ids(content)).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
  })
})

describe('countSubtree', () => {
  it('counts the node itself plus every descendant', () => {
    expect(countSubtree(findTab(tree(), 'a')!)).toBe(4)
    expect(countSubtree(findTab(tree(), 'b')!)).toBe(1)
  })
})

describe('invalidDropTargets', () => {
  it('blocks the dragged tab and everything under it', () => {
    const blocked = invalidDropTargets(tree(), 'a')
    expect([...blocked].sort()).toEqual(['a', 'a1', 'a2', 'a2x'])
  })

  it('blocks only the tab itself when it has no children', () => {
    expect([...invalidDropTargets(tree(), 'b')]).toEqual(['b'])
  })

  it('is empty when nothing is being dragged', () => {
    expect(invalidDropTargets(tree(), null).size).toBe(0)
  })
})

describe('moveTab', () => {
  it('moves a tab inside a folder', () => {
    const next = moveTab(tree(), 'b', 'a2', 'inside')
    expect(findTab(next, 'a2')?.children?.map((c) => c.id)).toEqual(['a2x', 'b'])
  })

  it('moves a tab before a sibling', () => {
    const next = moveTab(tree(), 'b', 'a1', 'before')
    expect(ids(next)).toEqual(['a', 'b', 'a1', 'a2', 'a2x'])
  })

  it('moves a tab after a sibling', () => {
    const next = moveTab(tree(), 'b', 'a1', 'after')
    expect(ids(next)).toEqual(['a', 'a1', 'b', 'a2', 'a2x'])
  })

  it('refuses to move a folder into its own descendant', () => {
    const next = moveTab(tree(), 'a', 'a2x', 'inside')
    expect(ids(next)).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
  })

  it('refuses to move a tab onto itself', () => {
    const next = moveTab(tree(), 'a1', 'a1', 'after')
    expect(ids(next)).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
  })

  it('keeps the moved subtree intact', () => {
    const next = moveTab(tree(), 'a2', 'b', 'after')
    expect(ids(next)).toEqual(['a', 'a1', 'b', 'a2', 'a2x'])
    expect(findTab(next, 'a2')?.children?.map((c) => c.id)).toEqual(['a2x'])
  })
})

describe('moveTabToRoot', () => {
  it('pulls a deeply nested tab out to the end of the root', () => {
    const next = moveTabToRoot(tree(), 'a2x')
    expect(next.tabs.map((t) => t.id)).toEqual(['a', 'b', 'a2x'])
    expect(findTab(next, 'a2')?.children ?? []).toEqual([])
  })

  it('is a no-op for an unknown id', () => {
    expect(ids(moveTabToRoot(tree(), 'nope'))).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
  })
})

describe('normalizeNotebook', () => {
  it('passes through valid content', () => {
    const c = tree()
    expect(normalizeNotebook(c)).toBe(c)
  })

  it.each([[null], [undefined], [{}], [{ tabs: [] }], ['nonsense'], [42]])(
    'seeds a single word tab for %o',
    (input) => {
      const out = normalizeNotebook(input)
      expect(out.tabs).toHaveLength(1)
      expect(out.tabs[0]?.type).toBe('word')
      expect(out.activeTabId).toBe(out.tabs[0]?.id)
    }
  )
})

describe('createTab', () => {
  it('seeds empty content per type and defaults the title to the type label', () => {
    expect(createTab('md').content).toBe('')
    expect(createTab('json').content).toEqual({})
    expect(createTab('folder').content).toBeNull()
    expect(createTab('word').title).toBe('Document')
    expect(createTab('md', 'Custom').title).toBe('Custom')
  })

  it('generates unique ids', () => {
    const seen = new Set(Array.from({ length: 50 }, () => createTab('md').id))
    expect(seen.size).toBe(50)
  })
})
