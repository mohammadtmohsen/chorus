import { invalid } from './errors.js'

const ORDER_ABSENT = Number.MAX_SAFE_INTEGER

export const byName = <T extends { nameLower: string }>(a: T, b: T): number =>
  a.nameLower.localeCompare(b.nameLower, 'en')

export const byOrderThenName = <T extends { nameLower: string; order?: number }>(
  a: T,
  b: T
): number => {
  const delta = (a.order ?? ORDER_ABSENT) - (b.order ?? ORDER_ABSENT)
  return delta !== 0 ? delta : byName(a, b)
}

export const nextOrderFor = (siblings: readonly { order?: number }[]): number | undefined => {
  const orders = siblings.map((s) => s.order).filter((o): o is number => o !== undefined)
  return orders.length === 0 ? undefined : Math.max(...orders) + 1
}

export const planSiblingOrder = <T extends { nameLower: string; order?: number; deletedAt?: Date }>(
  raw: readonly T[]
): { doc: T; order: number }[] =>
  raw
    .filter((d) => !d.deletedAt)
    .sort(byOrderThenName)
    .map((doc, order) => ({ doc, order }))
    .filter(({ doc, order }) => doc.order !== order)

export const planReorder = (
  ids: readonly string[],
  id: string,
  targetId: string,
  position: 'before' | 'after'
): Map<string, number> => {
  const next = [...ids]
  const from = next.indexOf(id)
  if (from === -1 || !next.includes(targetId)) {
    invalid('reorder: item and target must be siblings in this folder')
  }
  next.splice(from, 1)
  const at = next.indexOf(targetId)
  next.splice(position === 'before' ? at : at + 1, 0, id)
  return new Map(next.map((docId, i) => [docId, i]))
}
