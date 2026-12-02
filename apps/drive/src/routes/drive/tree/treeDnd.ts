import type { DriveFolder } from '@/types/drive'

export const TREE_ITEM_MIME = 'application/x-flowdrive-tree-item'

export const DRAG_EXPAND_MS = 700

export interface DragItem {
  kind: 'folder' | 'file'
  id: string
  parentId: string
}

export const encodeDragItem = (item: DragItem): string => JSON.stringify(item)

export const decodeDragItem = (raw: string): DragItem | null => {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return null
    const { kind, id, parentId } = parsed as Record<string, unknown>
    if (kind !== 'folder' && kind !== 'file') return null
    if (typeof id !== 'string' || !id) return null
    if (typeof parentId !== 'string' || !parentId) return null
    return { kind, id, parentId }
  } catch {
    return null
  }
}

export const descendantFolderIds = (
  folders: readonly DriveFolder[],
  rootId: string
): Set<string> => {
  const childrenOf = new Map<string, string[]>()
  for (const f of folders) {
    const key = f.parentId ?? 'root'
    const list = childrenOf.get(key)
    if (list) list.push(f.id)
    else childrenOf.set(key, [f.id])
  }

  const out = new Set<string>()
  const queue: string[] = [rootId]
  while (queue.length > 0) {
    const next = queue.pop()
    if (next === undefined) break
    for (const child of childrenOf.get(next) ?? []) {
      if (out.has(child)) continue
      out.add(child)
      queue.push(child)
    }
  }
  return out
}

export const blockedDropTargets = (
  folders: readonly DriveFolder[],
  item: DragItem | null
): ReadonlySet<string> => {
  if (!item) return new Set<string>()
  const blocked = new Set<string>([item.parentId])
  if (item.kind === 'folder') {
    blocked.add(item.id)
    for (const id of descendantFolderIds(folders, item.id)) blocked.add(id)
  }
  return blocked
}

export type DropPosition = 'before' | 'inside' | 'after'

const EDGE_BAND = 0.3

export const dropPositionFor = (
  offsetY: number,
  height: number,
  canNest: boolean
): DropPosition => {
  if (height <= 0) return canNest ? 'inside' : 'before'
  const ratio = Math.min(1, Math.max(0, offsetY / height))
  if (!canNest) return ratio < 0.5 ? 'before' : 'after'
  if (ratio < EDGE_BAND) return 'before'
  if (ratio > 1 - EDGE_BAND) return 'after'
  return 'inside'
}

export const blockedSiblingTargets = (
  folders: readonly DriveFolder[],
  item: DragItem | null
): ReadonlySet<string> => {
  if (!item) return new Set<string>()
  const blocked = new Set<string>([item.id])
  if (item.kind === 'folder') {
    for (const id of descendantFolderIds(folders, item.id)) blocked.add(id)
  }
  return blocked
}
