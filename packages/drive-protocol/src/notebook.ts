import type { NotebookContent, NotebookTab, NotebookTabType } from './drive.js'

export const NOTEBOOK_MIME = 'application/vnd.hub.notebook+json'

export const EMPTY_TAB_CONTENT: Record<NotebookTabType, unknown> = {
  word: { type: 'doc', content: [{ type: 'paragraph' }] },
  md: '',
  json: {},
  excel: { sheets: {} },
  diagram: {
    type: 'excalidraw',
    version: 2,
    source: 'hub-drive',
    elements: [],
    appState: { viewBackgroundColor: '#ffffff', gridModeEnabled: true },
    files: {},
  },
  pdf: null,
  image: null,
  folder: null,
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object'

export const isNotebookTab = (v: unknown): v is NotebookTab =>
  isObj(v) && typeof v['id'] === 'string' && typeof v['type'] === 'string' && 'content' in v

export const isNotebookContent = (v: unknown): v is NotebookContent =>
  isObj(v) && Array.isArray((v as { tabs?: unknown }).tabs)

export const seedNotebook = (): NotebookContent => {
  const tab: NotebookTab = {
    id: 'tab-1',
    title: 'Tab 1',
    type: 'word',
    content: EMPTY_TAB_CONTENT.word,
  }
  return { v: 1, tabs: [tab], activeTabId: tab.id }
}

export const walkNotebookTabs = (content: unknown, ceiling = 5_000): NotebookTab[] => {
  if (!isNotebookContent(content)) return []
  const out: NotebookTab[] = []
  const visit = (tabs: unknown): void => {
    if (!Array.isArray(tabs)) return
    for (const t of tabs) {
      if (out.length >= ceiling) return
      if (!isNotebookTab(t)) continue
      out.push(t)
      if (Array.isArray(t.children)) visit(t.children)
    }
  }
  visit(content.tabs)
  return out
}
