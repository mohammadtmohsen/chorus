import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertBytesToInlineContent, convertFile, RevisionConflictError } from './service'
import type { DriveFileFull } from '@chorus/drive-protocol'

interface Workbook {
  sheets: Record<string, { cellData: Record<string, Record<string, { v: unknown }>> }>
}
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer
const file: DriveFileFull = {
  id: 'a'.repeat(24),
  folderId: null,
  name: 'table.csv',
  surface: 'excel',
  mimeType: 'text/csv',
  sizeBytes: 10,
  createdAt: '',
  updatedAt: '',
  contentRevision: 1,
}
afterEach(() => vi.unstubAllGlobals())

describe('convertBytesToInlineContent', () => {
  it('converts real CSV bytes to a workbook while preserving quoted numbers and identifiers', async () => {
    const converted = (await convertBytesToInlineContent(
      bytes('id,value,quoted\r\n001,42,"42"'),
      'table.csv'
    )) as Workbook
    const rows = converted.sheets['sh-0']?.cellData
    expect(rows?.['0']?.['0']?.v).toBe('id')
    expect(rows?.['1']?.['0']?.v).toBe('001')
    expect(rows?.['1']?.['1']?.v).toBe(42)
    expect(rows?.['1']?.['2']?.v).toBe('42')
  })
  it('rejects invalid JSON instead of adopting an empty replacement', async () => {
    await expect(convertBytesToInlineContent(bytes('{'), 'invalid.json')).rejects.toThrow(
      'not valid JSON'
    )
  })
})

describe('convertFile', () => {
  it('converts downloaded CSV bytes and adopts only the store response when another write wins', async () => {
    const winner = {
      ...file,
      hasInlineContent: true,
      inlineContent: { winner: true },
      contentRevision: 2,
    }
    const call = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve({ ok: true, value: method === 'getFile' ? file : winner })
      )
    vi.stubGlobal('window', { chorusDrive: { call } })
    const download = vi.fn().mockResolvedValue(new Response('x,y\n1,2'))
    vi.stubGlobal('fetch', download)
    expect(await convertFile(file.id)).toEqual(winner)
    expect(download).toHaveBeenCalledWith(`chorus-drive://app/files/${file.id}/content`)
    expect(call).toHaveBeenLastCalledWith(
      'adoptConvertedContent',
      expect.objectContaining({
        id: file.id,
        ifMatchContentRevision: 1,
        inlineContent: expect.objectContaining({ sheets: expect.any(Object) }),
      })
    )
  })
  it('uses the read revision even when raw bytes are restored again during conversion', async () => {
    const restored = { ...file, contentRevision: 7 }
    const current = { ...file, contentRevision: 8 }
    const call = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve(
          method === 'getFile'
            ? { ok: true, value: restored }
            : { ok: false, code: 'stale-revision', message: 'Changed while converting', current }
        )
      )
    vi.stubGlobal('window', { chorusDrive: { call } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x,y\n1,2')))
    await expect(convertFile(file.id)).rejects.toBeInstanceOf(RevisionConflictError)
    expect(call).toHaveBeenLastCalledWith(
      'adoptConvertedContent',
      expect.objectContaining({
        id: file.id,
        ifMatchContentRevision: 7,
      })
    )
  })

  it('converts a restored raw upload using its new content revision', async () => {
    const restored = { ...file, contentRevision: 9 }
    const converted = {
      ...restored,
      hasInlineContent: true,
      inlineContent: { sheets: {} },
      contentRevision: 10,
    }
    const call = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve({ ok: true, value: method === 'getFile' ? restored : converted })
      )
    vi.stubGlobal('window', { chorusDrive: { call } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x,y\n1,2')))
    expect(await convertFile(file.id)).toEqual(converted)
    expect(call).toHaveBeenLastCalledWith(
      'adoptConvertedContent',
      expect.objectContaining({ ifMatchContentRevision: 9 })
    )
  })
})
