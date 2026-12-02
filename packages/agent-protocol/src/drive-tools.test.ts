import { z } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import type { DriveFileFull, DriveResult, DriveSurface } from '@chorus/drive-protocol'
import {
  DRIVE_READ_ONLY,
  DRIVE_READ_TOOL_NAMES,
  DRIVE_TOOL_INPUT_SCHEMAS,
  DRIVE_TOOL_NAMES,
  DRIVE_TOOL_OUTPUT_BYTES,
  NO_DRIVE_ACCESS,
  driveToolNames,
  formatDriveValue,
  readOnlyDrive,
  runDriveTool,
  type DriveAccess,
} from './drive-tools.js'

const ID = '0123456789abcdef01234567'
const FILE: DriveFileFull = {
  id: ID,
  folderId: null,
  name: 'Notes.md',
  surface: 'md',
  mimeType: 'text/markdown',
  sizeBytes: 4,
  contentRevision: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  inlineContent: 'old',
}

const fileFor = (surface: DriveSurface): DriveFileFull => {
  const formats: Record<DriveSurface, { name: string; mimeType: string }> = {
    md: { name: 'Notes.md', mimeType: 'text/markdown' },
    text: { name: 'Notes.txt', mimeType: 'text/plain' },
    json: { name: 'Data.json', mimeType: 'application/json' },
    word: {
      name: 'Document.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    },
    excel: {
      name: 'Workbook.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
    diagram: { name: 'Diagram.excalidraw', mimeType: 'application/json' },
    notebook: { name: 'Notebook', mimeType: 'application/vnd.hub.notebook+json' },
    pdf: { name: 'File.pdf', mimeType: 'application/pdf' },
    image: { name: 'Image.png', mimeType: 'image/png' },
    other: { name: 'File.bin', mimeType: 'application/octet-stream' },
  }
  return { ...FILE, ...formats[surface], surface }
}

function binding(file: DriveFileFull = FILE) {
  const read = vi.fn((method: string, args: unknown) => {
    if (method === 'getFile') return { ok: true, value: file }
    return { ok: true, value: { method, args } }
  })
  const write = vi.fn((_method: string, _args: unknown) => ({ ok: true as const, value: file }))
  const access: DriveAccess = {
    read: (method, args) => read(method, args) as DriveResult<typeof method>,
    write: (method, args) => write(method, args),
  }
  return { access, read, write }
}

const element = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'box',
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  angle: 0,
  index: 'a0',
  isDeleted: false,
  groupIds: [],
  frameId: null,
  boundElements: null,
  link: null,
  locked: false,
  opacity: 100,
  strokeColor: '#000000',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 1,
  strokeStyle: 'solid',
  roughness: 1,
  roundness: null,
  ...patch,
})

const scene = (elements: unknown[]): Record<string, unknown> => ({
  type: 'excalidraw',
  version: 2,
  elements,
  appState: {},
  files: {},
})

describe('the Drive tool contract', () => {
  it('has exactly sixteen tools and seven reads, with no purge or version restore', () => {
    const { access } = binding()
    expect(driveToolNames(access)).toEqual([
      'list',
      'list_all_folders',
      'search',
      'recent',
      'stats',
      'list_trash',
      'read_file',
      'create_folder',
      'update_folder',
      'trash_folder',
      'restore_folder',
      'create_file',
      'write_file',
      'move_file',
      'trash_file',
      'restore_file',
    ])
    expect(driveToolNames(readOnlyDrive(access))).toEqual(DRIVE_READ_TOOL_NAMES)
    expect(readOnlyDrive(access).write).toBeUndefined()
    expect(Object.keys(DRIVE_TOOL_INPUT_SCHEMAS)).toEqual(DRIVE_TOOL_NAMES)
    for (const schema of Object.values(DRIVE_TOOL_INPUT_SCHEMAS))
      expect(schema['additionalProperties']).toBe(false)
  })

  it('refuses missing capability, unknown tools and forged read-only writes', () => {
    const { access, write } = binding()
    expect(runDriveTool(undefined, 'stats', {})).toEqual({ ok: false, text: NO_DRIVE_ACCESS })
    for (const tool of ['purge_file', 'restore_file_version', 'whoami'])
      expect(runDriveTool(access, tool, {}).ok).toBe(false)
    for (const tool of DRIVE_TOOL_NAMES.filter(
      (tool) => !(DRIVE_READ_TOOL_NAMES as readonly string[]).includes(tool)
    )) {
      expect(runDriveTool(readOnlyDrive(access), tool, {})).toEqual({
        ok: false,
        text: DRIVE_READ_ONLY,
      })
    }
    expect(write).not.toHaveBeenCalled()
  })

  it.each([
    ['list', { folderId: 'bad' }],
    ['search', { query: 'x', limit: 201 }],
    ['recent', { limit: 1.5 }],
    ['read_file', { id: ID, actor: 'person' }],
    ['create_file', { name: 'x', kind: 'pdf' }],
    ['write_file', { id: ID, ifMatchContentRevision: 0 }],
    ['update_folder', { id: ID }],
    ['write_file', { id: ID }],
    ['create_folder', { name: '' }],
  ])('refuses invalid %s arguments without reading or writing', (tool, args) => {
    const { access, read, write } = binding()
    expect(runDriveTool(access, tool, args).ok).toBe(false)
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('maps every read and metadata mutation to the shared store contract', () => {
    const { access, read, write } = binding()
    const calls: [string, Record<string, unknown>][] = [
      ['list', {}],
      ['list_all_folders', {}],
      ['search', { query: 'plans' }],
      ['recent', {}],
      ['stats', {}],
      ['list_trash', {}],
      ['read_file', { id: ID }],
      ['create_folder', { name: 'Plans' }],
      ['update_folder', { id: ID, parentId: null, name: 'Archive' }],
      ['trash_folder', { id: ID }],
      ['restore_folder', { id: ID }],
      ['create_file', { name: 'Report', kind: 'word' }],
      ['move_file', { id: ID }],
      ['trash_file', { id: ID }],
      ['restore_file', { id: ID }],
    ]
    for (const [tool, args] of calls) expect(runDriveTool(access, tool, args).ok, tool).toBe(true)
    expect(read.mock.calls).toEqual([
      ['listChildren', { folderId: 'root' }],
      ['listAllFolders', {}],
      ['search', { q: 'plans', limit: 50 }],
      ['recentFiles', { limit: 20 }],
      ['getDriveStats', {}],
      ['listTrash', {}],
      ['getFile', { id: ID }],
    ])
    expect(write.mock.calls).toEqual([
      ['createFolder', { name: 'Plans', parentId: null }],
      ['updateFolder', { id: ID, patch: { name: 'Archive', parentId: null } }],
      ['deleteFolder', { id: ID }],
      ['restoreFolder', { id: ID }],
      ['createEditableFile', { name: 'Report', kind: 'word', folderId: null }],
      ['moveFile', { id: ID, folderId: null }],
      ['deleteFile', { id: ID }],
      ['restoreFile', { id: ID }],
    ])
  })

  it('passes content revision and allows a rename without reading content', () => {
    const { access, write, read } = binding()
    expect(
      runDriveTool(access, 'write_file', { id: ID, content: 'new', ifMatchContentRevision: 2 }).ok
    ).toBe(true)
    expect(write).toHaveBeenLastCalledWith('updateFile', {
      id: ID,
      patch: { inlineContent: 'new' },
      ifMatchContentRevision: 2,
    })
    read.mockClear()
    expect(runDriveTool(access, 'write_file', { id: ID, name: 'Renamed.md' }).ok).toBe(true)
    expect(read).not.toHaveBeenCalled()
    expect(write).toHaveBeenLastCalledWith('updateFile', { id: ID, patch: { name: 'Renamed.md' } })
  })

  it('validates content against the name and MIME surface that will be saved', () => {
    const json = binding({
      ...FILE,
      name: 'data.json',
      mimeType: 'application/json',
      surface: 'json',
      inlineContent: {},
    })
    expect(
      runDriveTool(json.access, 'write_file', { id: ID, name: 'note.md', content: { value: 1 } }).ok
    ).toBe(false)
    expect(json.write).not.toHaveBeenCalled()
    const markdown = binding()
    expect(
      runDriveTool(markdown.access, 'write_file', {
        id: ID,
        name: 'data.json',
        content: { value: 1 },
      }).ok
    ).toBe(true)
    expect(markdown.write).toHaveBeenCalledWith('updateFile', {
      id: ID,
      patch: { name: 'data.json', inlineContent: { value: 1 } },
      ifMatchContentRevision: 3,
    })
  })

  it('refuses inline writes to uploaded text while allowing an explicit rename to editable Markdown', () => {
    const uploaded = fileFor('text')
    delete uploaded.inlineContent
    uploaded.hasInlineContent = false
    const { access, write } = binding(uploaded)
    expect(
      runDriveTool(access, 'write_file', { id: ID, content: 'Invisible inline edit' }).ok
    ).toBe(false)
    expect(write).not.toHaveBeenCalled()
    expect(
      runDriveTool(access, 'write_file', { id: ID, name: 'Editable.md', content: 'Editable text' })
        .ok
    ).toBe(true)
    expect(write).toHaveBeenCalledExactlyOnceWith('updateFile', {
      id: ID,
      patch: { name: 'Editable.md', inlineContent: 'Editable text' },
      ifMatchContentRevision: 3,
    })
  })
})

describe('Drive content validation and diagram normalization', () => {
  it.each<[DriveSurface, unknown]>([
    ['md', {}],
    ['word', 'text'],
    ['excel', []],
    ['notebook', { tabs: [] }],
    ['diagram', { elements: [] }],
    ['image', 'bytes'],
    ['pdf', {}],
  ])('rejects content with the wrong %s shape before writing', (surface, content) => {
    const { access, write } = binding(fileFor(surface))
    expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it.each<[DriveSurface, unknown]>([
    ['md', 'new'],
    ['json', null],
    ['word', { type: 'doc', content: [] }],
    ['excel', { sheets: {} }],
    ['notebook', { v: 1, tabs: [{ id: 't1', title: 'Notes', type: 'md', content: 'text' }] }],
  ])('accepts the editable %s shape', (surface, content) => {
    const { access, write } = binding(fileFor(surface))
    expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(true)
    expect(write).toHaveBeenCalled()
  })

  it('rejects cyclic, nonfinite and non-JSON content', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    for (const content of [
      cyclic,
      { value: Number.NaN },
      { value: undefined },
      { value: () => 0 },
    ]) {
      const { access, write } = binding(fileFor('json'))
      expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(false)
      expect(write).not.toHaveBeenCalled()
    }
  })

  it('round-trips the Word editor wrapper, including notebook Word tabs', () => {
    const content = {
      json: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved in the editor' }] }],
      },
      html: '<p>Saved in the editor</p>',
    }
    const word = binding({ ...fileFor('word'), inlineContent: content })
    expect(runDriveTool(word.access, 'write_file', { id: ID, content }).ok).toBe(true)
    expect(word.write).toHaveBeenCalledWith('updateFile', {
      id: ID,
      patch: { inlineContent: content },
      ifMatchContentRevision: 3,
    })
    const notebook = binding(fileFor('notebook'))
    const tabs = { v: 1, tabs: [{ id: 'word', title: 'Word', type: 'word', content }] }
    expect(runDriveTool(notebook.access, 'write_file', { id: ID, content: tabs }).ok).toBe(true)
    expect(notebook.write).toHaveBeenCalledWith('updateFile', {
      id: ID,
      patch: { inlineContent: tabs },
      ifMatchContentRevision: 3,
    })
  })

  it.each([
    { json: 'invalid', html: '<p>Text</p>' },
    { json: { type: 'paragraph', content: [] } },
    { json: { type: 'doc', content: [] }, html: 3 },
    { json: { type: 'doc', content: [{}] } },
  ])('rejects malformed Word editor wrappers', (content) => {
    const { access, write } = binding(fileFor('word'))
    expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('validates diagrams embedded in Word documents', () => {
    const { access, write } = binding(fileFor('word'))
    const doc = (content: unknown) => ({
      json: { type: 'doc', content: [{ type: 'diagram', attrs: { scene: content } }] },
      html: '<div></div>',
    })
    expect(
      runDriveTool(access, 'write_file', { id: ID, content: doc(scene([element()])) }).ok
    ).toBe(true)
    write.mockClear()
    expect(
      runDriveTool(access, 'write_file', {
        id: ID,
        content: doc(scene([element({ frameId: 'absent' })])),
      }).ok
    ).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('retains seeds, advances versions and fills originalText, line and elbow fields', () => {
    const previous = scene([element({ id: 'arrow', seed: 42, version: 8 })])
    const { access, write } = binding({ ...fileFor('diagram'), inlineContent: previous })
    const arrow = element({
      id: 'arrow',
      type: 'arrow',
      points: [
        [0, 0],
        [100, 0],
      ],
      startBinding: null,
      endBinding: null,
      startArrowhead: null,
      endArrowhead: 'arrow',
      elbowed: true,
    })
    const text = element({
      id: 'label',
      type: 'text',
      text: 'Label',
      fontSize: 20,
      fontFamily: 5,
      textAlign: 'left',
      verticalAlign: 'top',
      lineHeight: 1.25,
      containerId: null,
      autoResize: true,
    })
    expect(runDriveTool(access, 'write_file', { id: ID, content: scene([arrow, text]) }).ok).toBe(
      true
    )
    const update = write.mock.calls[0]?.[1] as {
      patch: { inlineContent: { elements: Record<string, unknown>[] } }
    }
    expect(update.patch.inlineContent.elements[0]).toMatchObject({
      seed: 42,
      version: 9,
      lastCommittedPoint: null,
      fixedSegments: null,
      startIsSpecial: null,
      endIsSpecial: null,
      versionNonce: expect.any(Number),
      updated: expect.any(Number),
    })
    expect(update.patch.inlineContent.elements[1]).toMatchObject({
      originalText: 'Label',
      seed: expect.any(Number),
    })
    expect(arrow).not.toHaveProperty('seed')
  })

  it.each([
    [element(), element()],
    [element({ x: Number.POSITIVE_INFINITY })],
    [element({ type: 'arrow', points: [[0, 0]], startBinding: null, endBinding: null })],
    [element({ type: 'unknown' })],
    [element({ frameId: 'missing' })],
    [
      element({ boundElements: [{ id: 'gone', type: 'text' }] }),
      element({ id: 'gone', isDeleted: true }),
    ],
    [element({ strokeColor: undefined })],
  ])('refuses an invalid scene before the writer sees it', (...elements) => {
    const { access, write } = binding(fileFor('diagram'))
    expect(runDriveTool(access, 'write_file', { id: ID, content: scene(elements) }).ok).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('normalizes diagrams inside notebooks and rejects invalid nested scenes', () => {
    const { access, write } = binding(fileFor('notebook'))
    const notebook = (content: unknown) => ({
      v: 1,
      tabs: [{ id: 'tab', title: 'Diagram', type: 'diagram', content }],
    })
    expect(
      runDriveTool(access, 'write_file', { id: ID, content: notebook(scene([element()])) }).ok
    ).toBe(true)
    write.mockClear()
    expect(
      runDriveTool(access, 'write_file', {
        id: ID,
        content: notebook(scene([element({ frameId: 'absent' })])),
      }).ok
    ).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('traverses children under every notebook tab and recognizes an active descendant', () => {
    const { access, write } = binding(fileFor('notebook'))
    const content = {
      v: 1,
      tabs: [
        {
          id: 'parent',
          title: 'Word parent',
          type: 'word',
          content: { json: { type: 'doc', content: [] }, html: '' },
          children: [{ id: 'child', title: 'Child', type: 'md', content: 'Nested notes' }],
        },
      ],
      activeTabId: 'child',
    }
    expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(true)
    expect(write).toHaveBeenCalledWith('updateFile', {
      id: ID,
      patch: { inlineContent: content },
      ifMatchContentRevision: 3,
    })
  })

  it('rejects invalid diagrams and global duplicate ids under non-folder notebook tabs', () => {
    for (const child of [
      {
        id: 'child',
        title: 'Diagram',
        type: 'diagram',
        content: scene([element({ frameId: 'missing' })]),
      },
      { id: 'parent', title: 'Duplicate', type: 'md', content: '' },
    ]) {
      const { access, write } = binding(fileFor('notebook'))
      const content = {
        v: 1,
        tabs: [
          {
            id: 'parent',
            title: 'Parent',
            type: 'word',
            content: { type: 'doc', content: [] },
            children: [child],
          },
        ],
      }
      expect(runDriveTool(access, 'write_file', { id: ID, content }).ok).toBe(false)
      expect(write).not.toHaveBeenCalled()
    }
  })
})

const READ_PAGE = z.object({
  id: z.string(),
  contentRevision: z.number(),
  totalChars: z.number(),
  offset: z.number(),
  nextOffset: z.number().nullable(),
  content: z.string(),
})

describe('lossless Drive file pages', () => {
  it('round-trips all JSON text, including embedded image bytes and escaped Unicode', () => {
    const content = {
      text: ('مرحبا😀' + String.fromCharCode(0, 1, 2, 9, 10, 13, 34, 92)).repeat(5_000),
      image: `data:image/png;base64,${'A'.repeat(100_000)}`,
    }
    const exact = JSON.stringify(content)
    const { access, write } = binding({ ...fileFor('json'), inlineContent: content })
    let offset = 0
    let joined = ''
    let pages = 0
    while (pages < 100) {
      const result = runDriveTool(access, 'read_file', { id: ID, offset, contentRevision: 3 })
      expect(result.ok).toBe(true)
      expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(24_000)
      const page = READ_PAGE.parse(JSON.parse(result.text))
      expect(page).toMatchObject({ id: ID, contentRevision: 3, offset, totalChars: exact.length })
      expect(page.content.length).toBeLessThanOrEqual(40_000)
      expect(page.content).toBe(exact.slice(offset, offset + page.content.length))
      joined += page.content
      pages++
      if (page.nextOffset === null) break
      expect(page.nextOffset).toBe(offset + page.content.length)
      expect(page.nextOffset).toBeGreaterThan(offset)
      expect(pages).toBeLessThan(100)
      offset = page.nextOffset
    }
    expect(pages).toBeGreaterThan(1)
    expect(joined).toBe(exact)
    expect(new TextEncoder().encode(joined)).toEqual(new TextEncoder().encode(exact))
    const parsed: unknown = JSON.parse(joined)
    expect(parsed).toEqual(content)
    expect(
      runDriveTool(access, 'write_file', { id: ID, content: parsed, ifMatchContentRevision: 3 }).ok
    ).toBe(true)
    expect(write).toHaveBeenCalledWith('updateFile', {
      id: ID,
      patch: { inlineContent: content },
      ifMatchContentRevision: 3,
    })
  })

  it('refuses to combine pages after the content revision changes', () => {
    let current = { ...FILE, inlineContent: 'original '.repeat(10_000) }
    const access: DriveAccess = { read: () => ({ ok: true, value: current }) }
    const first = runDriveTool(access, 'read_file', { id: ID })
    expect(first.ok).toBe(true)
    const page = READ_PAGE.parse(JSON.parse(first.text))
    expect(page.nextOffset).not.toBeNull()
    current = { ...current, contentRevision: 4, inlineContent: 'changed' }
    const next = runDriveTool(access, 'read_file', {
      id: ID,
      offset: page.nextOffset,
      contentRevision: page.contentRevision,
    })
    expect(next.ok).toBe(false)
    expect(next.text).toContain('stale-revision:')
  })

  it.each([
    JSON.stringify(FILE.inlineContent).length,
    JSON.stringify(FILE.inlineContent).length + 100,
  ])('returns an empty final page for offset %s at or past the end', (offset) => {
    const result = runDriveTool(binding().access, 'read_file', { id: ID, offset })
    expect(result.ok).toBe(true)
    expect(READ_PAGE.parse(JSON.parse(result.text))).toMatchObject({
      content: '',
      offset,
      nextOffset: null,
      totalChars: JSON.stringify(FILE.inlineContent).length,
    })
  })

  it('returns a small file and its metadata in one complete page', () => {
    const result = runDriveTool(binding().access, 'read_file', { id: ID })
    expect(result.ok).toBe(true)
    expect(JSON.parse(result.text)).toMatchObject({
      id: ID,
      name: FILE.name,
      mimeType: FILE.mimeType,
      contentRevision: 3,
      content: JSON.stringify(FILE.inlineContent),
      totalChars: 5,
      offset: 0,
      nextOffset: null,
    })
    expect(JSON.parse(result.text)).not.toHaveProperty('inlineContent')
  })

  it('returns uploaded file metadata without exposing blob bytes', () => {
    const uploaded = fileFor('pdf')
    delete uploaded.inlineContent
    uploaded.hasInlineContent = false
    const result = runDriveTool(binding(uploaded).access, 'read_file', { id: ID })
    expect(result.ok).toBe(true)
    expect(JSON.parse(result.text)).toMatchObject({
      id: ID,
      mimeType: 'application/pdf',
      hasInlineContent: false,
      contentRevision: 3,
      content: '',
      totalChars: 0,
      offset: 0,
      nextOffset: null,
    })
  })

  it.each([{ offset: -1 }, { offset: 0.5 }, { contentRevision: 0 }, { contentRevision: 1.5 }])(
    'rejects invalid page arguments before reading: %s',
    (args) => {
      const { access, read } = binding()
      expect(runDriveTool(access, 'read_file', { id: ID, ...args }).ok).toBe(false)
      expect(read).not.toHaveBeenCalled()
    }
  )
})

describe('bounded Drive tool replies', () => {
  it('bounds other successful tool results and omits data URL payloads', () => {
    const huge = {
      ...FILE,
      contentRevision: 7,
      inlineContent: {
        text: 'مرحبا😀'.repeat(100_000),
        image: `data:image/png;base64,${'A'.repeat(1_000_000)}`,
      },
    }
    const { access } = binding(huge)
    const output = runDriveTool(access, 'create_file', { name: 'Preview', kind: 'json' })
    expect(output.ok).toBe(true)
    expect(new TextEncoder().encode(output.text).length).toBeLessThanOrEqual(
      DRIVE_TOOL_OUTPUT_BYTES
    )
    expect(output.text).toContain(ID)
    expect(output.text).toContain('contentRevision')
    expect(output.text).toContain('truncated')
    expect(output.text).not.toContain('A'.repeat(500))
    expect(formatDriveValue({ image: huge.inlineContent.image })).toContain('data URL omitted')
  })

  it('bounds failures and retains the error code, message and current revision', () => {
    const access: DriveAccess = {
      read: () => ({
        ok: false,
        code: 'stale-revision',
        message: 'Content changed',
        current: { ...FILE, inlineContent: 'x'.repeat(1_000_000) },
      }),
    }
    const result = runDriveTool(access, 'read_file', { id: ID })
    expect(result.ok).toBe(false)
    expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(1_024)
    expect(result.text).toContain('stale-revision: Content changed')
    expect(result.text).toContain('contentRevision')
    const throwing: DriveAccess = {
      read: () => {
        throw new Error('Failed. '.repeat(100_000))
      },
    }
    expect(
      new TextEncoder().encode(runDriveTool(throwing, 'stats', {}).text).length
    ).toBeLessThanOrEqual(1_024)
  })
})
