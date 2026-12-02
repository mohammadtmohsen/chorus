import { describe, expect, it } from 'vitest'
import { PDF_DOCUMENT_OPTIONS } from './documentOptions'

describe('PDF_DOCUMENT_OPTIONS', () => {
  it('loads decoder, CMap, font, and ICC support data from the Drive origin', () => {
    const origin = 'chorus-drive://app/drive/file'
    expect(new URL(`${PDF_DOCUMENT_OPTIONS.wasmUrl}openjpeg.wasm`, origin).href).toBe(
      'chorus-drive://app/pdfjs/wasm/openjpeg.wasm'
    )
    expect(new URL(`${PDF_DOCUMENT_OPTIONS.wasmUrl}openjpeg_nowasm_fallback.js`, origin).href).toBe(
      'chorus-drive://app/pdfjs/wasm/openjpeg_nowasm_fallback.js'
    )
    for (const prefix of [
      PDF_DOCUMENT_OPTIONS.cMapUrl,
      PDF_DOCUMENT_OPTIONS.standardFontDataUrl,
      PDF_DOCUMENT_OPTIONS.iccUrl,
    ]) {
      expect(new URL(prefix, origin).protocol).toBe('chorus-drive:')
      expect(new URL(prefix, origin).host).toBe('app')
    }
    expect(PDF_DOCUMENT_OPTIONS.cMapPacked).toBe(true)
    expect(PDF_DOCUMENT_OPTIONS.useWorkerFetch).toBe(true)
  })
})
