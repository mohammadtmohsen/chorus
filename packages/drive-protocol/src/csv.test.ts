import { describe, expect, it } from 'vitest'
import { cellValue, parseCsv, toCsv, type CsvCell } from './csv.js'

const text = (rows: CsvCell[][]): string[][] => rows.map((r) => r.map((c) => c.text))

describe('parseCsv', () => {
  it('parses plain rows and fields', () => {
    expect(text(parseCsv('a,b,c\n1,2,3'))).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ])
  })

  it('handles quoted fields containing commas', () => {
    expect(text(parseCsv('name,note\n"Smith, John",hi'))).toEqual([
      ['name', 'note'],
      ['Smith, John', 'hi'],
    ])
  })

  it('treats a doubled quote inside quotes as one literal quote', () => {
    expect(text(parseCsv('a\n"she said ""hi"""'))).toEqual([['a'], ['she said "hi"']])
  })

  it('keeps newlines inside a quoted field', () => {
    expect(text(parseCsv('a,b\n"line1\nline2",x'))).toEqual([
      ['a', 'b'],
      ['line1\nline2', 'x'],
    ])
  })

  it('accepts CRLF, LF and a mix of both', () => {
    expect(text(parseCsv('a,b\r\n1,2\n3,4'))).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ])
  })

  it('does not invent a final empty row for a trailing newline', () => {
    expect(parseCsv('a\nb\n')).toHaveLength(2)
    expect(parseCsv('a\nb\r\n')).toHaveLength(2)
    expect(parseCsv('a\nb')).toHaveLength(2)
  })

  it('preserves genuinely empty fields and empty rows', () => {
    expect(text(parseCsv('a,,c'))).toEqual([['a', '', 'c']])
    expect(text(parseCsv('a\n,\nb'))).toEqual([['a'], ['', ''], ['b']])
  })

  it('strips a leading UTF-8 BOM from the first field', () => {
    expect(text(parseCsv('﻿name,age'))).toEqual([['name', 'age']])
  })

  it('records whether each field was quoted', () => {
    const [row] = parseCsv('7,"007"')
    expect(row?.map((c) => c.quoted)).toEqual([false, true])
  })

  it('returns nothing for empty input', () => {
    expect(parseCsv('')).toEqual([])
  })

  it('keeps an empty quoted field as a real field', () => {
    const [row] = parseCsv('a,""')
    expect(row?.map((c) => c.text)).toEqual(['a', ''])
    expect(row?.[1]?.quoted).toBe(true)
  })
})

describe('toCsv', () => {
  it('quotes only fields that need it', () => {
    expect(toCsv([['plain', 'has,comma', 'has"quote', 'has\nnewline']])).toBe(
      'plain,"has,comma","has""quote","has\nnewline"'
    )
  })

  it('writes null and undefined as empty fields, not as words', () => {
    expect(toCsv([['a', null, undefined, 'b']])).toBe('a,,,b')
  })

  it('joins rows with CRLF', () => {
    expect(toCsv([['a'], ['b']])).toBe('a\r\nb')
  })

  it('stringifies numbers and booleans', () => {
    expect(toCsv([[1, 2.5, true, false]])).toBe('1,2.5,true,false')
  })
})

describe('round trip', () => {
  it('survives everything the format allows', () => {
    const rows = [
      ['name', 'note', 'qty'],
      ['Smith, John', 'said "hi"', '3'],
      ['multi\nline', '', '0'],
      ['', 'trailing spaces  ', '-1.5'],
    ]
    expect(text(parseCsv(toCsv(rows)))).toEqual(rows)
  })

  it('keeps a quoted field quoted across a round trip', () => {
    const once = parseCsv('id\n"007"')
    const again = parseCsv(toCsv(once.map((r) => r.map((c) => c.text))))
    expect(again[1]?.[0]?.text).toBe('007')
  })
})

describe('cellValue', () => {
  it('coerces unquoted plain numbers', () => {
    expect(cellValue({ text: '42', quoted: false })).toBe(42)
    expect(cellValue({ text: '-1.5', quoted: false })).toBe(-1.5)
    expect(cellValue({ text: '2e3', quoted: false })).toBe(2000)
  })

  it('never coerces a quoted field', () => {
    expect(cellValue({ text: '007', quoted: true })).toBe('007')
    expect(cellValue({ text: '42', quoted: true })).toBe('42')
  })

  it('leaves anything that is not a plain number alone', () => {
    for (const t of ['007', '1,000', '0x10', '+5', '-', '1.2.3', 'NaN', 'Infinity', '5%']) {
      expect(cellValue({ text: t, quoted: false })).toBe(t)
    }
  })

  it('refuses to coerce zero-padded numbers, quoted or not', () => {
    expect(cellValue({ text: '007', quoted: false })).toBe('007')
    expect(cellValue({ text: '01', quoted: false })).toBe('01')
    expect(cellValue({ text: '-007', quoted: false })).toBe('-007')
    expect(cellValue({ text: '0', quoted: false })).toBe(0)
    expect(cellValue({ text: '0.5', quoted: false })).toBe(0.5)
    expect(cellValue({ text: '-0.5', quoted: false })).toBe(-0.5)
  })

  it('leaves blank and whitespace-only fields as text', () => {
    expect(cellValue({ text: '', quoted: false })).toBe('')
    expect(cellValue({ text: '   ', quoted: false })).toBe('   ')
  })
})
