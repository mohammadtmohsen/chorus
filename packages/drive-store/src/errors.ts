import type { DriveErrorCode, DriveFileFull } from '@chorus/drive-protocol'

export class DriveStoreError extends Error {
  constructor(
    readonly code: DriveErrorCode,
    message: string,
    readonly current?: DriveFileFull
  ) {
    super(message)
    this.name = 'DriveStoreError'
  }
}

export function invalid(message: string): never {
  throw new DriveStoreError('invalid', message)
}
