import type { DriveFilePreview, DriveSurface } from '@chorus/drive-protocol'

import { extOf, walkNotebookTabs } from '@chorus/drive-protocol'

const WORD_TEXT_CHARS_TARGET = 200
const WORD_WALKER_STEP_CEILING = 16_000
const MD_TEXT_CHARS_TARGET = 200
const SHEET_PREVIEW_ROWS = 5
const SHEET_PREVIEW_COLS = 5
const SHEET_CELL_VALUE_MAX = 24
const JSON_KEYS_MAX = 12
const JSON_KEY_CHARS_MAX = 32

interface TipTapNode {
  type?: unknown
  text?: unknown
  content?: unknown
}

const isNode = (v: unknown): v is TipTapNode => Boolean(v) && typeof v === 'object'

const primitiveText = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

const previewWord = (inline: unknown): DriveFilePreview => {
  let text = ''
  let hasSheet = false
  let hasDiagram = false

  if (isNode(inline) && 'html' in inline) {
    const html = primitiveText((inline as { html?: unknown }).html)
    text = html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, WORD_TEXT_CHARS_TARGET)
    return { kind: 'word', text, hasSheet, hasDiagram }
  }

  const root: TipTapNode | null = isNode(inline)
    ? 'json' in inline && isNode((inline as { json?: unknown }).json)
      ? (inline as { json: TipTapNode }).json
      : inline
    : null

  if (!root) return { kind: 'word', text: '', hasSheet: false, hasDiagram: false }

  let steps = 0
  const visit = (node: TipTapNode): boolean => {
    if (steps >= WORD_WALKER_STEP_CEILING) return false
    steps += 1
    if (text.length >= WORD_TEXT_CHARS_TARGET && hasSheet && hasDiagram) {
      return false
    }
    if (node.type === 'sheet') {
      hasSheet = true
      return true
    }
    if (node.type === 'diagram') {
      hasDiagram = true
      return true
    }
    if (typeof node.text === 'string' && text.length < WORD_TEXT_CHARS_TARGET) {
      const room = WORD_TEXT_CHARS_TARGET - text.length
      text += text === '' ? node.text.slice(0, room) : ` ${node.text.slice(0, room - 1)}`
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content as unknown[]) {
        if (!isNode(child)) continue
        if (!visit(child)) return false
      }
    }
    return true
  }
  visit(root)

  return {
    kind: 'word',
    text: text.trim().slice(0, WORD_TEXT_CHARS_TARGET),
    hasSheet,
    hasDiagram,
  }
}

interface UniverCellValue {
  v?: unknown
  p?: unknown
}

const stringifyCell = (cell: unknown): string => {
  if (cell == null) return ''
  if (typeof cell !== 'object') return primitiveText(cell).slice(0, SHEET_CELL_VALUE_MAX)
  const c = cell as UniverCellValue
  if (c.v != null) return primitiveText(c.v).slice(0, SHEET_CELL_VALUE_MAX)
  if (c.p != null) return '…'
  return ''
}

const previewSheet = (inline: unknown): DriveFilePreview => {
  const cells: string[][] = Array.from({ length: SHEET_PREVIEW_ROWS }, () =>
    Array.from({ length: SHEET_PREVIEW_COLS }, () => '')
  )

  if (!isNode(inline)) return { kind: 'sheet', cells }

  const sheets = (inline as { sheets?: unknown }).sheets
  if (!sheets || typeof sheets !== 'object') return { kind: 'sheet', cells }
  const sheetMap = sheets as Record<string, unknown>

  const order =
    (inline as { sheetOrder?: unknown }).sheetOrder &&
    Array.isArray((inline as { sheetOrder: unknown[] }).sheetOrder)
      ? (inline as { sheetOrder: string[] }).sheetOrder
      : Object.keys(sheetMap)
  const firstId = order[0]
  if (!firstId) return { kind: 'sheet', cells }

  const sheet = sheetMap[firstId]
  if (!sheet || typeof sheet !== 'object') return { kind: 'sheet', cells }

  const cellData = (sheet as { cellData?: unknown }).cellData
  if (!cellData || typeof cellData !== 'object') return { kind: 'sheet', cells }

  for (let r = 0; r < SHEET_PREVIEW_ROWS; r += 1) {
    const targetRow = cells[r]
    if (!targetRow) continue
    const row = (cellData as Record<string, unknown>)[String(r)]
    if (!row || typeof row !== 'object') continue
    for (let c = 0; c < SHEET_PREVIEW_COLS; c += 1) {
      const cell = (row as Record<string, unknown>)[String(c)]
      targetRow[c] = stringifyCell(cell)
    }
  }

  return { kind: 'sheet', cells }
}

interface ExcaliElement {
  type?: unknown
  isDeleted?: unknown
  x?: unknown
  y?: unknown
  width?: unknown
  height?: unknown
}

const DIAGRAM_ELEMENT_SAMPLE_MAX = 20

const previewDiagram = (inline: unknown): DriveFilePreview => {
  const fallback = (): DriveFilePreview => ({
    kind: 'diagram',
    bounds: { w: 0, h: 0 },
    count: 0,
    kinds: [],
    elements: [],
  })

  if (!isNode(inline)) return fallback()
  const rawElements = (inline as { elements?: unknown }).elements
  if (!Array.isArray(rawElements)) return fallback()

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let count = 0
  const kindSet = new Set<string>()
  const live: { type: string; x: number; y: number; w: number; h: number }[] = []

  for (const el of rawElements as unknown[]) {
    if (!isNode(el)) continue
    const e = el as ExcaliElement
    if (e.isDeleted === true) continue
    const t = typeof e.type === 'string' ? e.type : null
    if (!t) continue
    count += 1
    kindSet.add(t)
    const x = typeof e.x === 'number' ? e.x : 0
    const y = typeof e.y === 'number' ? e.y : 0
    const w = typeof e.width === 'number' ? e.width : 0
    const h = typeof e.height === 'number' ? e.height : 0
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x + w > maxX) maxX = x + w
    if (y + h > maxY) maxY = y + h
    live.push({ type: t, x, y, w, h })
  }

  if (count === 0) return fallback()

  const sampled = live
    .slice()
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, DIAGRAM_ELEMENT_SAMPLE_MAX)

  const shifted = sampled.map((el) => ({
    type: el.type,
    x: Math.round(el.x - minX),
    y: Math.round(el.y - minY),
    w: Math.max(1, Math.round(el.w)),
    h: Math.max(1, Math.round(el.h)),
  }))

  return {
    kind: 'diagram',
    bounds: {
      w: Math.max(1, Math.round(maxX - minX)),
      h: Math.max(1, Math.round(maxY - minY)),
    },
    count,
    kinds: Array.from(kindSet),
    elements: shifted,
  }
}

const previewMarkdown = (inline: unknown): DriveFilePreview => {
  const text =
    typeof inline === 'string'
      ? inline.replace(/\s+/g, ' ').trim().slice(0, MD_TEXT_CHARS_TARGET)
      : ''
  return { kind: 'md', text }
}

const previewJson = (inline: unknown): DriveFilePreview => {
  if (!isNode(inline)) return { kind: 'json', keys: [] }
  const keys = Object.keys(inline)
    .sort()
    .slice(0, JSON_KEYS_MAX)
    .map((k) => k.slice(0, JSON_KEY_CHARS_MAX))
  return { kind: 'json', keys }
}

const NOTEBOOK_TYPES_MAX = 12

const previewNotebook = (inline: unknown): DriveFilePreview => {
  const tabs = walkNotebookTabs(inline)
  const types = tabs.map((t) => t.type).slice(0, NOTEBOOK_TYPES_MAX)

  let text = ''
  for (const tab of tabs) {
    if (tab.type === 'word') {
      const p = previewWord(tab.content)
      if (p.kind === 'word' && p.text) {
        text = p.text
        break
      }
    } else if (tab.type === 'md') {
      const p = previewMarkdown(tab.content)
      if (p.kind === 'md' && p.text) {
        text = p.text
        break
      }
    }
  }

  return { kind: 'notebook', tabCount: tabs.length, types, text }
}

const previewBinary = (name: string, mimeType: string): DriveFilePreview => ({
  kind: 'binary',
  mime: mimeType,
  ext: extOf(name),
})

export const computePreview = (
  surface: DriveSurface,
  inlineContent: unknown,
  name: string,
  mimeType: string
): DriveFilePreview | undefined => {
  switch (surface) {
    case 'word':
      return previewWord(inlineContent)
    case 'excel':
      return previewSheet(inlineContent)
    case 'diagram':
      return previewDiagram(inlineContent)
    case 'md':
      return previewMarkdown(inlineContent)
    case 'json':
      return previewJson(inlineContent)
    case 'notebook':
      return previewNotebook(inlineContent)
    case 'pdf':
    case 'image':
    case 'text':
    case 'other':
      return previewBinary(name, mimeType)
    default:
      return undefined
  }
}
