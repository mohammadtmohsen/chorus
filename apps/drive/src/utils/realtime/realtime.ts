import { useEffect } from 'react'
import { on, type DriveEventData } from '@/storage/bus'
import type { DriveEventType } from '@chorus/drive-protocol'

export type { DriveEventData } from '@/storage/bus'
export const useRealtimeEvent = <T extends DriveEventType>(
  type: T,
  handler: (data: DriveEventData<T>) => void
): void => {
  useEffect(() => on(type, handler), [type, handler])
}
