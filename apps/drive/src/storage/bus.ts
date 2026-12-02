import type { DriveEvent, DriveEventType } from '@chorus/drive-protocol'

export type { DriveEvent, DriveEventType } from '@chorus/drive-protocol'
export type DriveEventData<T extends DriveEventType> = Extract<DriveEvent, { type: T }>['data']
type Handler = (data: never) => void
const listeners = new Map<DriveEventType, Set<Handler>>()

export const on = <T extends DriveEventType>(
  type: T,
  handler: (data: DriveEventData<T>) => void
): (() => void) => {
  const set = listeners.get(type) ?? new Set<Handler>()
  listeners.set(type, set)
  set.add(handler)
  return () => {
    set.delete(handler)
    if (set.size === 0) listeners.delete(type)
  }
}

export const bus = {
  emit(event: DriveEvent): void {
    const handlers = listeners.get(event.type)
    if (handlers)
      for (const handler of [...handlers]) {
        try {
          handler(event.data as never)
        } catch {
          continue
        }
      }
  },
  on,
}
