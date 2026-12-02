import { errorMessage, TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { cellValue, parseCsv } from '@chorus/drive-protocol'

const csvToWorkbookSnapshot = (bytes: ArrayBuffer, filename: string): unknown => {
  const rows = parseCsv(new TextDecoder().decode(bytes))

  const cellData: Record<string, Record<string, { v: string | number | boolean }>> = {}
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (cell.text === '') return undefined
      const rowKey = String(r)
      cellData[rowKey] ??= {}
      cellData[rowKey][String(c)] = { v: cellValue(cell) }
    })
  })

  return {
    id: `wb-${crypto.randomUUID()}`,
    name: filename.replace(/\.csv$/i, ''),
    sheetOrder: ['sh-0'],
    sheets: { 'sh-0': { id: 'sh-0', name: i18n.t('defaults.firstSheet'), cellData } },
  }
}

const xlsxToWorkbookSnapshot = async (bytes: ArrayBuffer, filename: string): Promise<unknown> => {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(bytes)

  const sheets: Record<
    string,
    {
      id: string
      name: string
      cellData: Record<string, Record<string, { v: string | number | boolean }>>
    }
  > = {}
  const sheetOrder: string[] = []
  let sheetIndex = 0

  wb.eachSheet((ws) => {
    const sheetId = `sh-${String(sheetIndex)}`
    sheetIndex += 1
    sheetOrder.push(sheetId)

    const cellData: Record<string, Record<string, { v: string | number | boolean }>> = {}
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const r = rowNumber - 1
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const c = colNumber - 1
        const v = extractExcelJsCellValue(cell.value)
        if (v === undefined) return undefined
        const rowKey = String(r)
        const colKey = String(c)
        cellData[rowKey] ??= {}
        cellData[rowKey][colKey] = { v }
      })
    })

    sheets[sheetId] = {
      id: sheetId,
      name: ws.name || i18n.t('defaults.sheet', { number: sheetIndex }),
      cellData,
    }
  })

  if (sheetOrder.length === 0) {
    const sheetId = 'sh-0'
    sheetOrder.push(sheetId)
    sheets[sheetId] = { id: sheetId, name: i18n.t('defaults.firstSheet'), cellData: {} }
  }

  return {
    id: `wb-${crypto.randomUUID()}`,
    name: filename.replace(/\.xlsx$/i, ''),
    sheetOrder,
    sheets,
  }
}

const extractExcelJsCellValue = (value: unknown): string | number | boolean | undefined => {
  if (value == null) return undefined
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (value instanceof Date) return value.toISOString()
  if (typeof value !== 'object') return undefined

  const v = value as {
    richText?: { text?: unknown }[]
    formula?: unknown
    result?: unknown
    sharedFormula?: unknown
    text?: unknown
    hyperlink?: unknown
    error?: unknown
  }

  if (Array.isArray(v.richText)) {
    return v.richText.map((run) => (typeof run.text === 'string' ? run.text : '')).join('')
  }
  if (v.formula !== undefined || v.sharedFormula !== undefined) {
    if (v.result !== undefined) return extractExcelJsCellValue(v.result)
    const f = v.formula ?? v.sharedFormula
    return typeof f === 'string' ? `=${f}` : undefined
  }
  if (typeof v.text === 'string') return v.text
  if (typeof v.error === 'string') return v.error
  return undefined
}

export const convertBytesToInlineContent = async (
  bytes: ArrayBuffer,
  name: string
): Promise<unknown> => {
  try {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot).toLowerCase() : ''
    if (ext === '.docx') {
      const mammoth = await import('mammoth')
      const { value: html } = await mammoth.convertToHtml({ arrayBuffer: bytes })
      return { html }
    }
    if (ext === '.md' || ext === '.markdown') {
      return new TextDecoder().decode(bytes)
    }
    if (ext === '.json') {
      try {
        return JSON.parse(new TextDecoder().decode(bytes))
      } catch {
        throw new TranslatedError(i18n.t('errors.invalidJsonFile'))
      }
    }
    if (ext === '.excalidraw') {
      try {
        return JSON.parse(new TextDecoder().decode(bytes))
      } catch {
        throw new TranslatedError(i18n.t('errors.invalidDiagramFile'))
      }
    }
    if (ext === '.xlsx') {
      return await xlsxToWorkbookSnapshot(bytes, name)
    }
    if (ext === '.csv') {
      return csvToWorkbookSnapshot(bytes, name)
    }
    throw new TranslatedError(i18n.t('errors.unsupportedConversion', { extension: ext }))
  } catch (error) {
    throw new TranslatedError(errorMessage(error, i18n.t('errors.conversionFileFailed', { name })))
  }
}
