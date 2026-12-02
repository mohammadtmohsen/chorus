export interface CsvCell {
  text: string
  quoted: boolean
}

const BOM = '﻿'

export const parseCsv = (input: string): CsvCell[][] => {
  const src = input.startsWith(BOM) ? input.slice(1) : input
  const rows: CsvCell[][] = []
  let row: CsvCell[] = []
  let field = ''
  let quoted = false
  let inQuotes = false
  let i = 0

  const endField = (): void => {
    row.push({ text: field, quoted })
    field = ''
    quoted = false
  }
  const endRow = (): void => {
    endField()
    rows.push(row)
    row = []
  }

  while (i < src.length) {
    const ch = src.charAt(i)

    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }

    if (ch === '"') {
      inQuotes = true
      quoted = true
      i += 1
      continue
    }
    if (ch === ',') {
      endField()
      i += 1
      continue
    }
    if (ch === '\r') {
      endRow()
      i += src[i + 1] === '\n' ? 2 : 1
      continue
    }
    if (ch === '\n') {
      endRow()
      i += 1
      continue
    }
    field += ch
    i += 1
  }

  if (field !== '' || quoted || row.length > 0) endRow()

  return rows
}

const escapeField = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value

const cellText = (cell: unknown): string => {
  if (cell === null || cell === undefined) return ''
  if (typeof cell === 'string') return cell
  if (typeof cell === 'number' || typeof cell === 'boolean' || typeof cell === 'bigint')
    return String(cell)
  if (typeof cell === 'object') return JSON.stringify(cell)
  return ''
}

export const toCsv = (rows: readonly (readonly unknown[])[]): string =>
  rows.map((row) => row.map((cell) => escapeField(cellText(cell))).join(',')).join('\r\n')

export const cellValue = (cell: CsvCell): string | number => {
  if (cell.quoted) return cell.text
  const t = cell.text.trim()
  if (t === '') return cell.text
  if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/.test(t)) return cell.text
  const n = Number(t)
  return Number.isFinite(n) ? n : cell.text
}
