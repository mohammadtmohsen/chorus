import { describe, expect, it } from 'vitest'
import { extOf, mimeToSurface } from '@chorus/drive-protocol'
import { computeSearchText } from './searchable.js'
import { computePreview } from './preview.js'
import { seedNotebook, walkNotebookTabs } from '@chorus/drive-protocol'

describe('extOf', () => {
  it.each([
    ['report.pdf', '.pdf'],
    ['Archive.TAR.GZ', '.gz'],
    ['noext', ''],
    ['trailing.', ''],
    ['.hidden', '.hidden'],
  ])('%s -> %s', (name, expected) => {
    expect(extOf(name)).toBe(expected)
  })
})

describe('mimeToSurface', () => {
  it('prefers the extension over the MIME type', () => {
    expect(mimeToSurface('application/octet-stream', 'notes.md')).toBe('md')
    expect(mimeToSurface('application/vnd.ms-excel', 'data.csv')).toBe('excel')
  })

  it('falls back to the MIME when the extension is unknown', () => {
    expect(mimeToSurface('application/pdf', 'scan')).toBe('pdf')
  })

  it('resolves notebooks by MIME only, since they carry no extension', () => {
    expect(mimeToSurface('application/vnd.hub.notebook+json', 'Book')).toBe('notebook')
  })

  it('falls back to other for anything unrecognised', () => {
    expect(mimeToSurface('application/x-thing', 'thing.xyz')).toBe('other')
  })
})

describe('computeSearchText', () => {
  it('always includes the name, lowercased and whitespace-collapsed', () => {
    expect(computeSearchText('other', undefined, '  Quarterly   Report.pdf ')).toBe(
      'quarterly report.pdf'
    )
  })

  it('extracts text from a TipTap JSON document', () => {
    const doc = {
      json: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'World' }] },
        ],
      },
    }
    expect(computeSearchText('word', doc, 'doc.docx')).toContain('hello world')
  })

  it('strips tags from a legacy {html} word document', () => {
    const html = { html: '<p>Alpha <strong>beta</strong></p>' }
    const out = computeSearchText('word', html, 'x.docx')
    expect(out).toContain('alpha beta')
    expect(out).not.toContain('<')
  })

  it('reads sheet cell values and sheet names', () => {
    const wb = {
      sheets: { s1: { name: 'Budget', cellData: { 0: { 0: { v: 'Rent' } } } } },
    }
    const out = computeSearchText('excel', wb, 'b.xlsx')
    expect(out).toContain('budget')
    expect(out).toContain('rent')
  })

  it('reads diagram element text and frame names', () => {
    const scene = {
      elements: [
        { type: 'text', text: 'Pipeline' },
        { type: 'frame', name: 'Overview' },
        { type: 'text', text: 'Deleted', isDeleted: true },
      ],
    }
    const out = computeSearchText('diagram', scene, 'd.excalidraw')
    expect(out).toContain('pipeline')
    expect(out).toContain('overview')
    expect(out).not.toContain('deleted')
  })

  it('walks a notebook tree, including nested tabs', () => {
    const nb = {
      v: 1,
      tabs: [
        {
          id: 't1',
          title: 'Outer',
          type: 'md',
          content: 'alpha',
          children: [{ id: 't2', title: 'Inner', type: 'md', content: 'bravo' }],
        },
      ],
    }
    const out = computeSearchText('notebook', nb, 'book')
    expect(out).toContain('outer')
    expect(out).toContain('alpha')
    expect(out).toContain('inner')
    expect(out).toContain('bravo')
  })

  it('yields name-only text for binary surfaces', () => {
    expect(computeSearchText('pdf', undefined, 'Scan.pdf')).toBe('scan.pdf')
  })
})

describe('computePreview', () => {
  it('flags embedded sheet and diagram blocks in a word doc', () => {
    const doc = {
      json: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
          { type: 'sheet' },
          { type: 'diagram' },
        ],
      },
    }
    const p = computePreview('word', doc, 'a.docx', 'application/x')
    expect(p?.kind).toBe('word')
    if (p?.kind === 'word') {
      expect(p.text).toContain('Intro')
      expect(p.hasSheet).toBe(true)
      expect(p.hasDiagram).toBe(true)
    }
  })

  it('projects a 5x5 cell window for sheets, padding missing cells', () => {
    const wb = { sheets: { s1: { cellData: { 0: { 0: { v: 'A1' } } } } } }
    const p = computePreview('excel', wb, 'b.xlsx', 'application/x')
    expect(p?.kind).toBe('sheet')
    if (p?.kind === 'sheet') {
      expect(p.cells).toHaveLength(5)
      expect(p.cells[0]).toHaveLength(5)
      expect(p.cells[0]?.[0]).toBe('A1')
      expect(p.cells[4]?.[4]).toBe('')
    }
  })

  it('drops deleted elements and origin-shifts the diagram bounds', () => {
    const scene = {
      elements: [
        { type: 'rectangle', x: 100, y: 100, width: 50, height: 20 },
        { type: 'ellipse', x: 200, y: 140, width: 10, height: 10 },
        { type: 'rectangle', x: 0, y: 0, width: 999, height: 999, isDeleted: true },
      ],
    }
    const p = computePreview('diagram', scene, 'd.excalidraw', 'application/json')
    expect(p?.kind).toBe('diagram')
    if (p?.kind === 'diagram') {
      expect(p.count).toBe(2)
      expect(p.kinds.sort()).toEqual(['ellipse', 'rectangle'])
      expect(p.bounds).toEqual({ w: 110, h: 50 })
      expect(p.elements[0]).toMatchObject({ x: 0, y: 0 })
    }
  })

  it('lists sorted, capped keys for json', () => {
    const obj = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`k${String(i).padStart(2, '0')}`, i])
    )
    const p = computePreview('json', obj, 'x.json', 'application/json')
    expect(p?.kind).toBe('json')
    if (p?.kind === 'json') {
      expect(p.keys).toHaveLength(12)
      expect(p.keys[0]).toBe('k00')
    }
  })

  it('summarises a notebook by tab count, types and first text', () => {
    const nb = {
      v: 1,
      tabs: [
        { id: '1', title: 'F', type: 'folder', content: null },
        { id: '2', title: 'M', type: 'md', content: 'first words' },
      ],
    }
    const p = computePreview('notebook', nb, 'book', 'application/vnd.hub.notebook+json')
    expect(p?.kind).toBe('notebook')
    if (p?.kind === 'notebook') {
      expect(p.tabCount).toBe(2)
      expect(p.types).toEqual(['folder', 'md'])
      expect(p.text).toBe('first words')
    }
  })

  it('falls back to a binary projection for viewer surfaces', () => {
    const p = computePreview('pdf', undefined, 'Scan.PDF', 'application/pdf')
    expect(p).toEqual({ kind: 'binary', mime: 'application/pdf', ext: '.pdf' })
  })
})

describe('seedNotebook / walkNotebookTabs', () => {
  it('seeds one active word tab', () => {
    const nb = seedNotebook()
    expect(nb.tabs).toHaveLength(1)
    expect(nb.tabs[0]?.type).toBe('word')
    expect(nb.activeTabId).toBe(nb.tabs[0]?.id)
  })

  it('returns an empty list for content that is not a notebook', () => {
    expect(walkNotebookTabs(null)).toEqual([])
    expect(walkNotebookTabs({ nope: true })).toEqual([])
  })
})
