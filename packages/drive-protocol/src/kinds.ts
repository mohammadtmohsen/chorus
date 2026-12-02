import type { DriveEditableKind } from './drive.js'

import { NOTEBOOK_MIME, seedNotebook } from './notebook.js'

export interface KindSpec {
  ext: string
  mime: string
  emptyContent: unknown
}

export const KIND_SPECS: Record<DriveEditableKind, KindSpec> = {
  word: {
    ext: '.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    emptyContent: { type: 'doc', content: [{ type: 'paragraph' }] },
  },
  md: { ext: '.md', mime: 'text/markdown', emptyContent: '' },
  json: { ext: '.json', mime: 'application/json', emptyContent: {} },
  excel: {
    ext: '.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    emptyContent: { sheets: {} },
  },
  csv: {
    ext: '.csv',
    mime: 'text/csv',
    emptyContent: { sheets: {} },
  },
  diagram: {
    ext: '.excalidraw',
    mime: 'application/json',
    emptyContent: {
      type: 'excalidraw',
      version: 2,
      source: 'hub-drive',
      elements: [],
      appState: { viewBackgroundColor: '#ffffff', gridModeEnabled: true },
      files: {},
    },
  },
  notebook: {
    ext: '',
    mime: NOTEBOOK_MIME,
    emptyContent: seedNotebook(),
  },
}
