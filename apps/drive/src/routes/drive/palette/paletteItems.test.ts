import { describe, expect, it } from 'vitest'
import type { DriveFolder } from '@/types/drive'
import {
  folderPathLabel,
  matchActions,
  moveIndex,
  type PaletteAction,
  type PaletteLayout,
} from './paletteItems'

const folder = (id: string, name: string, parentId: string | null): DriveFolder => ({
  id,
  parentId,
  name,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const action = (id: string, label: string, keywords: string): PaletteAction => ({
  id,
  label,
  icon: 'folderPlus',
  keywords,
  run: { type: 'newFolder' },
})

describe('moveIndex', () => {
  const grid: PaletteLayout = { length: 11, actionStart: 2, columns: 3 }

  it('returns zero when there is nothing to move through', () => {
    expect(moveIndex(0, 'down', { length: 0, actionStart: 0, columns: 3 })).toBe(0)
  })

  it('walks the rows one at a time above the grid', () => {
    expect(moveIndex(0, 'down', grid)).toBe(1)
    expect(moveIndex(1, 'up', grid)).toBe(0)
  })

  it('stops at the first row going up', () => {
    expect(moveIndex(0, 'up', grid)).toBe(0)
  })

  it('ignores left and right above the grid', () => {
    expect(moveIndex(1, 'left', grid)).toBe(1)
    expect(moveIndex(1, 'right', grid)).toBe(1)
  })

  it('steps from the last row into the first tile', () => {
    expect(moveIndex(1, 'down', grid)).toBe(2)
  })

  it('moves right within a grid row', () => {
    expect(moveIndex(2, 'right', grid)).toBe(3)
  })

  it('clamps right at the end of a row', () => {
    expect(moveIndex(4, 'right', grid)).toBe(4)
  })

  it('moves left within a grid row', () => {
    expect(moveIndex(3, 'left', grid)).toBe(2)
  })

  it('clamps left at the start of a row', () => {
    expect(moveIndex(2, 'left', grid)).toBe(2)
    expect(moveIndex(5, 'left', grid)).toBe(5)
  })

  it('steps a whole row down', () => {
    expect(moveIndex(2, 'down', grid)).toBe(5)
  })

  it('stops on the bottom row', () => {
    expect(moveIndex(8, 'down', grid)).toBe(8)
  })

  it('steps a whole row up', () => {
    expect(moveIndex(5, 'up', grid)).toBe(2)
  })

  it('leaves the top row upward into the last item above the grid', () => {
    expect(moveIndex(2, 'up', grid)).toBe(1)
  })

  it('stays put going up when the grid is the whole list', () => {
    expect(moveIndex(0, 'up', { length: 9, actionStart: 0, columns: 3 })).toBe(0)
  })

  it('stops at the last tile of a partial bottom row', () => {
    const partial: PaletteLayout = { length: 8, actionStart: 0, columns: 3 }
    expect(moveIndex(5, 'down', partial)).toBe(5)
    expect(moveIndex(7, 'right', partial)).toBe(7)
    expect(moveIndex(4, 'down', partial)).toBe(7)
  })

  it('clamps an out-of-range index before moving', () => {
    expect(moveIndex(99, 'up', grid)).toBe(7)
    expect(moveIndex(-4, 'down', grid)).toBe(1)
  })
})

describe('matchActions', () => {
  const actions = [
    action('new-folder', 'New folder', 'create make directory'),
    action('upload', 'Upload files', 'add import attach'),
    action('go-drive', 'Go to Drive', 'root home top level'),
  ]

  it('returns every action when nothing is typed', () => {
    expect(matchActions(actions, []).map((a) => a.id)).toEqual(['new-folder', 'upload', 'go-drive'])
  })

  it('does not hand back the input array', () => {
    expect(matchActions(actions, [])).not.toBe(actions)
  })

  it('matches a label whatever case the label is in', () => {
    expect(matchActions(actions, ['folder']).map((a) => a.id)).toEqual(['new-folder'])
    expect(matchActions(actions, ['drive']).map((a) => a.id)).toEqual(['go-drive'])
  })

  it('matches keywords the label does not contain', () => {
    expect(matchActions(actions, ['import']).map((a) => a.id)).toEqual(['upload'])
  })

  it('requires every token to match', () => {
    expect(matchActions(actions, ['new', 'directory']).map((a) => a.id)).toEqual(['new-folder'])
    expect(matchActions(actions, ['new', 'import'])).toEqual([])
  })

  it('matches nothing when no action contains the token', () => {
    expect(matchActions(actions, ['zzz'])).toEqual([])
  })
})

describe('folderPathLabel', () => {
  const byId = new Map(
    [
      folder('f1', 'Reports', null),
      folder('f2', '2026', 'f1'),
      folder('f3', 'Orphan', 'ghost'),
      folder('a', 'A', 'b'),
      folder('b', 'B', 'a'),
    ].map((f) => [f.id, f])
  )

  it('labels the top level as Drive', () => {
    expect(folderPathLabel(byId, null)).toBe('Drive')
  })

  it('treats the root sentinel the same as null', () => {
    expect(folderPathLabel(byId, 'root')).toBe('Drive')
  })

  it('joins the ancestors from the top down', () => {
    expect(folderPathLabel(byId, 'f1')).toBe('Drive / Reports')
    expect(folderPathLabel(byId, 'f2')).toBe('Drive / Reports / 2026')
  })

  it('falls back to Drive for a folder it has never seen', () => {
    expect(folderPathLabel(byId, 'missing')).toBe('Drive')
  })

  it('stops where the chain breaks partway up', () => {
    expect(folderPathLabel(byId, 'f3')).toBe('Drive / Orphan')
  })

  it('terminates on a cycle', () => {
    expect(folderPathLabel(byId, 'a')).toBe('Drive / B / A')
  })
})
