import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { StagedBlob } from '@chorus/drive-protocol'

export const DRIVE_STAGE_MAX_BYTES = 256 * 1024 * 1024

export async function stageDriveBytes(directory: string, raw: unknown): Promise<StagedBlob> {
  if (!(raw instanceof Uint8Array) || raw.byteLength > DRIVE_STAGE_MAX_BYTES)
    throw new Error('invalid-drive-upload')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('invalid-drive-staging')
  const stagingId = randomUUID()
  const path = join(directory, stagingId)
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(raw)
    await file.close()
    return { stagingId, sizeBytes: raw.byteLength }
  } catch (error) {
    await file.close().catch(() => undefined)
    await unlink(path).catch(() => undefined)
    throw error
  }
}
