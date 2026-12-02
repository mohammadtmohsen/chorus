import type { DriveSurface, NotebookTabType } from '@chorus/drive-protocol'

import { walkNotebookTabs } from '@chorus/drive-protocol'

const MAX_TOTAL_CHARS = 8_000
const WORD_WALKER_STEP_CEILING = 32_000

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

const collectWordText = (inline: unknown): string => {
  const root: TipTapNode | null = isNode(inline)
    ? 'json' in inline && isNode((inline as { json?: unknown }).json)
      ? (inline as { json: TipTapNode }).json
      : 'html' in inline
        ? null
        : inline
    : null

  if (root === null && isNode(inline) && 'html' in inline) {
    const html = primitiveText((inline as { html?: unknown }).html)
    return html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TOTAL_CHARS)
  }
  if (!root) return ''

  const parts: string[] = []
  let chars = 0
  let steps = 0
  const visit = (node: TipTapNode): boolean => {
    if (steps >= WORD_WALKER_STEP_CEILING) return false
    steps += 1
    if (chars >= MAX_TOTAL_CHARS) return false
    if (typeof node.text === 'string' && node.text.length > 0) {
      const room = MAX_TOTAL_CHARS - chars
      const slice = node.text.slice(0, room)
      parts.push(slice)
      chars += slice.length + 1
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
  return parts.join(' ')
}

interface UniverCellValue {
  v?: unknown
  p?: unknown
}

const flattenUniverRichText = (p: unknown): string => {
  if (!p || typeof p !== 'object') return ''
  const body = (p as { body?: unknown }).body
  if (!body || typeof body !== 'object') return ''
  const dataStream = (body as { dataStream?: unknown }).dataStream
  if (typeof dataStream !== 'string') return ''
  return dataStream
    .replace(/[\r\b]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const collectSheetText = (inline: unknown): string => {
  if (!isNode(inline)) return ''
  const sheets = (inline as { sheets?: unknown }).sheets
  if (!sheets || typeof sheets !== 'object') return ''

  const parts: string[] = []
  let chars = 0
  for (const sheet of Object.values(sheets as Record<string, unknown>)) {
    if (!sheet || typeof sheet !== 'object') continue
    const name = (sheet as { name?: unknown }).name
    if (typeof name === 'string' && name.length > 0) {
      parts.push(name)
      chars += name.length + 1
    }
    const cellData = (sheet as { cellData?: unknown }).cellData
    if (!cellData || typeof cellData !== 'object') continue
    for (const row of Object.values(cellData as Record<string, unknown>)) {
      if (!row || typeof row !== 'object') continue
      for (const cell of Object.values(row as Record<string, unknown>)) {
        if (chars >= MAX_TOTAL_CHARS) return parts.join(' ')
        if (!cell || typeof cell !== 'object') continue
        const c = cell as UniverCellValue
        let text = ''
        if (c.v != null) {
          text = primitiveText(c.v)
        } else if (c.p != null) {
          text = flattenUniverRichText(c.p)
        }
        if (!text) continue
        const room = MAX_TOTAL_CHARS - chars
        const slice = text.slice(0, room)
        parts.push(slice)
        chars += slice.length + 1
      }
    }
  }
  return parts.join(' ')
}

interface ExcaliElement {
  type?: unknown
  text?: unknown
  name?: unknown
  isDeleted?: unknown
  label?: unknown
}

const collectDiagramText = (inline: unknown): string => {
  if (!isNode(inline)) return ''
  const elements = (inline as { elements?: unknown }).elements
  if (!Array.isArray(elements)) return ''

  const parts: string[] = []
  let chars = 0
  for (const el of elements as unknown[]) {
    if (chars >= MAX_TOTAL_CHARS) break
    if (!isNode(el)) continue
    const e = el as ExcaliElement
    if (e.isDeleted === true) continue
    if (typeof e.text === 'string' && e.text.length > 0) {
      const room = MAX_TOTAL_CHARS - chars
      const slice = e.text.slice(0, room)
      parts.push(slice)
      chars += slice.length + 1
    }
    if (typeof e.name === 'string' && e.name.length > 0) {
      const room = MAX_TOTAL_CHARS - chars
      const slice = e.name.slice(0, room)
      parts.push(slice)
      chars += slice.length + 1
    }
    if (e.label && typeof e.label === 'object') {
      const labelText = (e.label as { text?: unknown }).text
      if (typeof labelText === 'string' && labelText.length > 0) {
        const room = MAX_TOTAL_CHARS - chars
        const slice = labelText.slice(0, room)
        parts.push(slice)
        chars += slice.length + 1
      }
    }
  }
  return parts.join(' ')
}

const collectJsonText = (inline: unknown): string => {
  if (inline == null) return ''
  try {
    return JSON.stringify(inline).slice(0, MAX_TOTAL_CHARS)
  } catch {
    return ''
  }
}

const collectMarkdownText = (inline: unknown): string =>
  typeof inline === 'string' ? inline.slice(0, MAX_TOTAL_CHARS) : ''

const collectTabText = (type: NotebookTabType, content: unknown): string => {
  switch (type) {
    case 'word':
      return collectWordText(content)
    case 'excel':
      return collectSheetText(content)
    case 'diagram':
      return collectDiagramText(content)
    case 'md':
      return collectMarkdownText(content)
    case 'json':
      return collectJsonText(content)
    case 'pdf':
    case 'image':
    case 'folder':
      return ''
  }
}

const collectNotebookText = (inline: unknown): string => {
  const parts: string[] = []
  let chars = 0
  for (const tab of walkNotebookTabs(inline)) {
    if (chars >= MAX_TOTAL_CHARS) break
    if (tab.title) {
      parts.push(tab.title)
      chars += tab.title.length + 1
    }
    const body = collectTabText(tab.type, tab.content)
    if (!body) continue
    const room = MAX_TOTAL_CHARS - chars
    if (room <= 0) break
    const slice = body.slice(0, room)
    parts.push(slice)
    chars += slice.length + 1
  }
  return parts.join(' ')
}

export const computeSearchText = (
  surface: DriveSurface,
  inlineContent: unknown,
  name: string
): string => {
  let body = ''
  switch (surface) {
    case 'word':
      body = collectWordText(inlineContent)
      break
    case 'excel':
      body = collectSheetText(inlineContent)
      break
    case 'diagram':
      body = collectDiagramText(inlineContent)
      break
    case 'md':
      body = collectMarkdownText(inlineContent)
      break
    case 'json':
      body = collectJsonText(inlineContent)
      break
    case 'notebook':
      body = collectNotebookText(inlineContent)
      break
    case 'pdf':
    case 'image':
    case 'text':
    case 'other':
    default:
      break
  }
  const combined = `${name} ${body}`.toLowerCase()
  return combined.replace(/\s+/g, ' ').trim().slice(0, MAX_TOTAL_CHARS)
}
