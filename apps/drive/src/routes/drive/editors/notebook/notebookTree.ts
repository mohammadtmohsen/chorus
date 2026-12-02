import i18n from '@/i18n'
import type { NotebookContent, NotebookTab, NotebookTabType } from '@/types/drive'

import { EMPTY_TAB_CONTENT } from '@chorus/drive-protocol'
export { EMPTY_TAB_CONTENT } from '@chorus/drive-protocol'

export const TAB_TYPE_LABEL: Record<NotebookTabType, string> = {
  word: i18n.t('fileTypes.document'),
  excel: i18n.t('fileTypes.sheet'),
  diagram: i18n.t('fileTypes.diagram'),
  md: i18n.t('fileTypes.markdown'),
  json: i18n.t('fileTypes.json'),
  pdf: i18n.t('fileTypes.pdf'),
  image: i18n.t('fileTypes.image'),
  folder: i18n.t('common.folder'),
}

export const TAB_TYPES: NotebookTabType[] = [
  'folder',
  'word',
  'excel',
  'diagram',
  'md',
  'json',
  'pdf',
  'image',
]

export const UPLOAD_TAB_TYPES: NotebookTabType[] = ['pdf', 'image']

export const isContainerTab = (type: NotebookTabType): boolean => type === 'folder'

const newTabId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `tab-${crypto.randomUUID()}`
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export const createTab = (type: NotebookTabType, title?: string): NotebookTab => ({
  id: newTabId(),
  title: title ?? TAB_TYPE_LABEL[type],
  type,
  content: EMPTY_TAB_CONTENT[type],
})

export const flattenTabs = (content: NotebookContent): NotebookTab[] => {
  const out: NotebookTab[] = []
  const visit = (tabs: NotebookTab[]): void => {
    for (const t of tabs) {
      out.push(t)
      if (t.children?.length) visit(t.children)
    }
  }
  visit(content.tabs)
  return out
}

export const firstTabId = (content: NotebookContent): string | null => content.tabs[0]?.id ?? null

export const firstLeafTabId = (content: NotebookContent): string | null =>
  flattenTabs(content).find((t) => !isContainerTab(t.type))?.id ?? null

export const findTab = (content: NotebookContent, id: string): NotebookTab | null => {
  for (const t of flattenTabs(content)) if (t.id === id) return t
  return null
}

const mapTabs = (tabs: NotebookTab[], fn: (tab: NotebookTab) => NotebookTab): NotebookTab[] =>
  tabs.map((t) => {
    const withChildren = t.children?.length ? { ...t, children: mapTabs(t.children, fn) } : t
    return fn(withChildren)
  })

export const updateTabContent = (
  content: NotebookContent,
  id: string,
  next: unknown
): NotebookContent => ({
  ...content,
  tabs: mapTabs(content.tabs, (t) => (t.id === id ? { ...t, content: next } : t)),
})

export const updateTabTitle = (
  content: NotebookContent,
  id: string,
  title: string
): NotebookContent => ({
  ...content,
  tabs: mapTabs(content.tabs, (t) => (t.id === id ? { ...t, title } : t)),
})

export const toggleCollapse = (content: NotebookContent, id: string): NotebookContent => ({
  ...content,
  tabs: mapTabs(content.tabs, (t) => (t.id === id ? { ...t, collapsed: !t.collapsed } : t)),
})

export const insertTab = (
  content: NotebookContent,
  tab: NotebookTab,
  refId: string | null,
  asChild = false
): NotebookContent => {
  if (!refId) {
    return { ...content, tabs: [...content.tabs, tab] }
  }
  const insertInto = (tabs: NotebookTab[]): NotebookTab[] => {
    const out: NotebookTab[] = []
    for (const t of tabs) {
      if (t.id === refId) {
        if (asChild) {
          out.push({ ...t, children: [...(t.children ?? []), tab], collapsed: false })
        } else {
          out.push(t.children?.length ? { ...t, children: insertInto(t.children) } : t)
          out.push(tab)
          continue
        }
      } else {
        out.push(t.children?.length ? { ...t, children: insertInto(t.children) } : t)
      }
    }
    return out
  }
  return { ...content, tabs: insertInto(content.tabs) }
}

export const removeTab = (
  content: NotebookContent,
  id: string
): { content: NotebookContent; removed: NotebookTab | null } => {
  let removed: NotebookTab | null = null
  const strip = (tabs: NotebookTab[]): NotebookTab[] => {
    const out: NotebookTab[] = []
    for (const t of tabs) {
      if (t.id === id) {
        removed = t
        continue
      }
      out.push(t.children?.length ? { ...t, children: strip(t.children) } : t)
    }
    return out
  }
  const tabs = strip(content.tabs)
  return { content: { ...content, tabs }, removed }
}

export const collectAssetIds = (tab: NotebookTab): string[] => {
  const ids: string[] = []
  const visit = (t: NotebookTab): void => {
    if ((t.type === 'pdf' || t.type === 'image') && t.content && typeof t.content === 'object') {
      const id = (t.content as { assetId?: unknown }).assetId
      if (typeof id === 'string') ids.push(id)
    }
    if (t.children?.length) for (const c of t.children) visit(c)
  }
  visit(tab)
  return ids
}

export const collectTabIds = (tab: NotebookTab): string[] => {
  const ids = [tab.id]
  if (tab.children?.length) for (const c of tab.children) ids.push(...collectTabIds(c))
  return ids
}

export const invalidDropTargets = (
  content: NotebookContent,
  dragId: string | null
): Set<string> => {
  if (!dragId) return new Set()
  const dragged = findTab(content, dragId)
  return dragged ? new Set(collectTabIds(dragged)) : new Set()
}

export const countSubtree = (tab: NotebookTab): number => {
  let n = 1
  if (tab.children?.length) for (const c of tab.children) n += countSubtree(c)
  return n
}

export type MovePosition = 'before' | 'after' | 'inside'

const insertSibling = (
  content: NotebookContent,
  tab: NotebookTab,
  refId: string,
  position: 'before' | 'after'
): NotebookContent => {
  const place = (tabs: NotebookTab[]): NotebookTab[] => {
    const out: NotebookTab[] = []
    for (const t of tabs) {
      const recursed = t.children?.length ? { ...t, children: place(t.children) } : t
      if (t.id === refId) {
        if (position === 'before') {
          out.push(tab)
          out.push(recursed)
        } else {
          out.push(recursed)
          out.push(tab)
        }
      } else {
        out.push(recursed)
      }
    }
    return out
  }
  return { ...content, tabs: place(content.tabs) }
}

export const moveTab = (
  content: NotebookContent,
  dragId: string,
  targetId: string,
  position: MovePosition
): NotebookContent => {
  if (dragId === targetId) return content
  if (invalidDropTargets(content, dragId).has(targetId)) return content

  const { content: without, removed } = removeTab(content, dragId)
  if (!removed) return content
  if (position === 'inside') return insertTab(without, removed, targetId, true)
  return insertSibling(without, removed, targetId, position)
}

export const moveTabToRoot = (content: NotebookContent, dragId: string): NotebookContent => {
  const { content: without, removed } = removeTab(content, dragId)
  if (!removed) return content
  return insertTab(without, removed, null)
}

export const normalizeNotebook = (inline: unknown): NotebookContent => {
  if (
    inline &&
    typeof inline === 'object' &&
    Array.isArray((inline as { tabs?: unknown }).tabs) &&
    (inline as { tabs: unknown[] }).tabs.length > 0
  ) {
    return inline as NotebookContent
  }
  const tab = createTab('word', i18n.t('defaults.firstTab'))
  return { v: 1, tabs: [tab], activeTabId: tab.id }
}
