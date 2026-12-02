import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import type { DriveFileFull, NotebookTab } from '@/types/drive'
import { getFile, isNotebookContent } from '@/storage'
import { extOf } from '@/storage/mimes'
import { toCsv } from '@/storage/csv'

export interface ExportResult {
  blob: Blob
  mimeType: string
  filename: string
}

export class ExportUnsupportedError extends TranslatedError {
  constructor(message: string) {
    super(message)
    this.name = 'ExportUnsupportedError'
  }
}

const baseName = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

const textBlob = (text: string, mimeType: string): Blob => new Blob([text], { type: mimeType })

const exportDiagram = (file: DriveFileFull): ExportResult => {
  const ic = (file.inlineContent as Record<string, unknown> | null | undefined) ?? {}
  const rawElements = Array.isArray(ic['elements']) ? ic['elements'] : []
  const elements = rawElements.filter((el): boolean => {
    if (!el || typeof el !== 'object') return false
    return (el as { isDeleted?: unknown }).isDeleted !== true
  })
  const files: Record<string, unknown> =
    ic['files'] && typeof ic['files'] === 'object'
      ? { ...(ic['files'] as Record<string, unknown>) }
      : {}
  const wrapped = {
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements,
    appState:
      ic['appState'] && typeof ic['appState'] === 'object'
        ? ic['appState']
        : { viewBackgroundColor: '#ffffff', gridModeEnabled: true },
    files,
  }
  return {
    blob: textBlob(JSON.stringify(wrapped, null, 2), 'application/json'),
    mimeType: 'application/json',
    filename: `${baseName(file.name)}.excalidraw`,
  }
}

const exportMarkdown = (file: DriveFileFull): ExportResult => {
  const ic = file.inlineContent
  const text = typeof ic === 'string' ? ic : ''
  return {
    blob: textBlob(text, 'text/markdown; charset=utf-8'),
    mimeType: 'text/markdown; charset=utf-8',
    filename: `${baseName(file.name)}.md`,
  }
}

const exportJson = (file: DriveFileFull): ExportResult => {
  const ic = file.inlineContent ?? null
  return {
    blob: textBlob(JSON.stringify(ic, null, 2), 'application/json'),
    mimeType: 'application/json',
    filename: `${baseName(file.name)}.json`,
  }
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

interface UniverCell {
  v?: unknown
  p?: unknown
}

const extractCellValue = (cell: unknown): string | number | boolean | undefined => {
  if (!cell || typeof cell !== 'object') return undefined
  const c = cell as UniverCell
  if (c.v != null) {
    if (typeof c.v === 'string' || typeof c.v === 'number' || typeof c.v === 'boolean') {
      return c.v
    }
    return JSON.stringify(c.v)
  }
  if (c.p != null) {
    const flat = flattenUniverRichText(c.p)
    return flat || undefined
  }
  return undefined
}

const sanitizeSheetName = (raw: string, used: Set<string>): string => {
  const stripped =
    raw
      .replace(/[\\/?*[\]]/g, '_')
      .trim()
      .slice(0, 31) || i18n.t('fileTypes.sheet')
  let candidate = stripped
  let n = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = `-${String(n)}`
    candidate = `${stripped.slice(0, 31 - suffix.length)}${suffix}`
    n += 1
  }
  used.add(candidate.toLowerCase())
  return candidate
}

export const xlsxFromWorkbookSnapshot = async (
  snapshot: unknown,
  baseFilename: string
): Promise<ExportResult> => {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()

  const sheets =
    snapshot && typeof snapshot === 'object'
      ? ((snapshot as { sheets?: unknown }).sheets ?? null)
      : null
  const sheetsObj =
    sheets && typeof sheets === 'object' ? (sheets as Record<string, unknown>) : null
  const order =
    snapshot &&
    typeof snapshot === 'object' &&
    Array.isArray((snapshot as { sheetOrder?: unknown }).sheetOrder)
      ? (snapshot as { sheetOrder: unknown[] }).sheetOrder.filter(
          (id): id is string => typeof id === 'string'
        )
      : sheetsObj
        ? Object.keys(sheetsObj)
        : []

  if (!sheetsObj || order.length === 0) {
    wb.addWorksheet(i18n.t('defaults.firstSheet'))
  } else {
    const usedNames = new Set<string>()
    for (const id of order) {
      const sheet = sheetsObj[id]
      if (!sheet || typeof sheet !== 'object') continue
      const rawName =
        typeof (sheet as { name?: unknown }).name === 'string'
          ? (sheet as { name: string }).name
          : i18n.t('defaults.sheet', { number: usedNames.size + 1 })
      const name = sanitizeSheetName(rawName, usedNames)
      const ws = wb.addWorksheet(name)

      const cellData = (sheet as { cellData?: unknown }).cellData
      if (!cellData || typeof cellData !== 'object') continue

      for (const [rowKey, row] of Object.entries(cellData as Record<string, unknown>)) {
        if (!row || typeof row !== 'object') continue
        const r = Number(rowKey)
        if (!Number.isFinite(r) || r < 0) continue
        for (const [colKey, cell] of Object.entries(row as Record<string, unknown>)) {
          const c = Number(colKey)
          if (!Number.isFinite(c) || c < 0) continue
          const value = extractCellValue(cell)
          if (value !== undefined) {
            ws.getCell(r + 1, c + 1).value = value
          }
        }
      }
    }
  }

  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const buffer = await wb.xlsx.writeBuffer()
  return {
    blob: new Blob([buffer], { type: mimeType }),
    mimeType,
    filename: `${baseFilename}.xlsx`,
  }
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const htmlOf = (content: unknown): string | null =>
  content && typeof content === 'object' && typeof (content as { html?: unknown }).html === 'string'
    ? (content as { html: string }).html
    : null

const exportWord = async (file: DriveFileFull): Promise<ExportResult> => {
  const html = htmlOf(file.inlineContent)
  if (html === null) {
    throw new ExportUnsupportedError(i18n.t('errors.noDocumentHtml'))
  }
  const title = baseName(file.name)
  const { docxFromHtml } = await import('./htmlToDocx')
  return {
    blob: await docxFromHtml(html, title),
    mimeType: DOCX_MIME,
    filename: `${title}.docx`,
  }
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const univerSnapshotToHtmlTable = (snapshot: unknown): string => {
  if (!snapshot || typeof snapshot !== 'object')
    return `<p><em>${escapeHtml(i18n.t('export.emptySheet'))}</em></p>`
  const sheets = (snapshot as { sheets?: unknown }).sheets
  if (!sheets || typeof sheets !== 'object')
    return `<p><em>${escapeHtml(i18n.t('export.emptySheet'))}</em></p>`
  const order = Array.isArray((snapshot as { sheetOrder?: unknown }).sheetOrder)
    ? (snapshot as { sheetOrder: unknown[] }).sheetOrder.filter(
        (id): id is string => typeof id === 'string'
      )
    : Object.keys(sheets)
  const firstId = order[0]
  const sheet = firstId ? (sheets as Record<string, unknown>)[firstId] : null
  const cellData =
    sheet && typeof sheet === 'object' ? (sheet as { cellData?: unknown }).cellData : null
  if (!cellData || typeof cellData !== 'object')
    return `<p><em>${escapeHtml(i18n.t('export.emptySheet'))}</em></p>`

  const rowKeys = Object.keys(cellData as Record<string, unknown>)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
  if (rowKeys.length === 0) return `<p><em>${escapeHtml(i18n.t('export.emptySheet'))}</em></p>`
  let maxCol = 0
  for (const r of rowKeys) {
    const row = (cellData as Record<string, unknown>)[String(r)]
    if (row && typeof row === 'object') {
      for (const c of Object.keys(row)) {
        const cn = Number(c)
        if (Number.isFinite(cn) && cn > maxCol) maxCol = cn
      }
    }
  }

  const rows: string[] = []
  for (const r of rowKeys) {
    const row = (cellData as Record<string, unknown>)[String(r)] as
      Record<string, unknown> | undefined
    const cells: string[] = []
    for (let c = 0; c <= maxCol; c += 1) {
      const value = row ? extractCellValue(row[String(c)]) : undefined
      cells.push(`<td>${value === undefined ? '' : escapeHtml(String(value))}</td>`)
    }
    rows.push(`<tr>${cells.join('')}</tr>`)
  }
  return `<table border="1">${rows.join('')}</table>`
}

const notebookTabHtml = (tab: NotebookTab): string => {
  switch (tab.type) {
    case 'word': {
      const html = htmlOf(tab.content)
      if (html !== null) return html
      return `<p><em>${escapeHtml(i18n.t('export.documentNotReady'))}</em></p>`
    }
    case 'excel':
      return univerSnapshotToHtmlTable(tab.content)
    case 'md':
      return `<pre>${escapeHtml(typeof tab.content === 'string' ? tab.content : '')}</pre>`
    case 'json':
      return `<pre>${escapeHtml(JSON.stringify(tab.content ?? null, null, 2))}</pre>`
    case 'diagram': {
      const els = Array.isArray((tab.content as { elements?: unknown }).elements)
        ? (tab.content as { elements: unknown[] }).elements.length
        : 0
      return `<p><em>${escapeHtml(i18n.t('export.diagramPlaceholder', { count: els }))}</em></p>`
    }
    case 'pdf':
    case 'image': {
      const name =
        tab.content &&
        typeof tab.content === 'object' &&
        typeof (tab.content as { name?: unknown }).name === 'string'
          ? (tab.content as { name: string }).name
          : tab.type === 'image'
            ? i18n.t('defaults.imageFilename')
            : i18n.t('defaults.pdfFilename')
      const label = tab.type === 'image' ? i18n.t('export.imageType') : i18n.t('fileTypes.pdf')
      return `<p><em>${escapeHtml(i18n.t('export.assetPlaceholder', { type: label, name }))}</em></p>`
    }
    case 'folder':
      return ''
  }
}

const exportNotebook = async (file: DriveFileFull): Promise<ExportResult> => {
  const content = file.inlineContent
  if (!isNotebookContent(content)) {
    throw new ExportUnsupportedError(i18n.t('errors.invalidNotebook'))
  }
  const sections: string[] = []
  const walk = (tabs: NotebookTab[], depth: number): void => {
    for (const tab of tabs) {
      const level = Math.min(depth + 1, 6)
      sections.push(`<h${String(level)}>${escapeHtml(tab.title)}</h${String(level)}>`)
      sections.push(notebookTabHtml(tab))
      if (tab.children?.length) walk(tab.children, depth + 1)
    }
  }
  walk(content.tabs, 0)
  const title = baseName(file.name)
  const { docxFromHtml } = await import('./htmlToDocx')
  return {
    blob: await docxFromHtml(`<div>${sections.join('\n')}</div>`, title),
    mimeType: DOCX_MIME,
    filename: `${title}.docx`,
  }
}

export const csvFromWorkbookSnapshot = (snapshot: unknown, title: string): ExportResult => {
  const wb = snapshot as {
    sheetOrder?: string[]
    sheets?: Record<string, { cellData?: Record<string, Record<string, { v?: unknown }>> }>
  } | null

  const firstId = wb?.sheetOrder?.[0]
  const cellData =
    (firstId ? wb.sheets?.[firstId]?.cellData : undefined) ??
    Object.values(wb?.sheets ?? {})[0]?.cellData ??
    {}

  const rowKeys = Object.keys(cellData).map(Number).filter(Number.isFinite)
  const maxRow = rowKeys.length > 0 ? Math.max(...rowKeys) : -1
  let maxCol = -1
  for (const row of Object.values(cellData)) {
    for (const k of Object.keys(row)) {
      const c = Number(k)
      if (Number.isFinite(c) && c > maxCol) maxCol = c
    }
  }

  const rows: unknown[][] = []
  for (let r = 0; r <= maxRow; r += 1) {
    const row: unknown[] = []
    for (let c = 0; c <= maxCol; c += 1) {
      row.push(cellData[String(r)]?.[String(c)]?.v ?? '')
    }
    rows.push(row)
  }

  return {
    blob: new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }),
    mimeType: 'text/csv',
    filename: `${title}.csv`,
  }
}

export const exportFile = async (file: DriveFileFull): Promise<ExportResult> => {
  try {
    switch (file.surface) {
      case 'diagram':
        return exportDiagram(file)
      case 'md':
        return exportMarkdown(file)
      case 'json':
        return exportJson(file)
      case 'excel':
        return extOf(file.name) === '.csv'
          ? csvFromWorkbookSnapshot(file.inlineContent, baseName(file.name))
          : await xlsxFromWorkbookSnapshot(file.inlineContent, baseName(file.name))
      case 'word':
        return await exportWord(file)
      case 'notebook':
        return await exportNotebook(file)
      case 'pdf':
      case 'image':
      case 'text':
      case 'other':
        throw new ExportUnsupportedError(i18n.t('errors.unsupportedExport'))
    }
  } catch (error) {
    if (error instanceof TranslatedError) throw error
    throw new TranslatedError(i18n.t('errors.exportFileFailed', { name: file.name }))
  }
}

export const exportFileById = async (id: string): Promise<ExportResult> => {
  const full = await getFile(id)
  if (!full) throw new ExportUnsupportedError(i18n.t('errors.fileNotFoundLower'))
  return exportFile(full)
}
