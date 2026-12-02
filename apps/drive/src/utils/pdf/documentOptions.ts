import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api'

export const PDF_DOCUMENT_OPTIONS = {
  wasmUrl: '/pdfjs/wasm/',
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  iccUrl: '/pdfjs/iccs/',
  useWorkerFetch: true,
} satisfies Pick<
  DocumentInitParameters,
  'wasmUrl' | 'cMapUrl' | 'cMapPacked' | 'standardFontDataUrl' | 'iccUrl' | 'useWorkerFetch'
>
