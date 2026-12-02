import { lstat, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DRIVE_STAGE_MAX_BYTES, stageDriveBytes } from './drive-staging.js'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chorus-drive-stage-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('Drive staging files', () => {
  it('writes actual binary bytes under a private exclusive staging id', async () => {
    const staging = join(directory, 'drive', 'staging')
    const bytes = new Uint8Array([0, 255, 32, 128])
    const first = await stageDriveBytes(staging, bytes)
    const second = await stageDriveBytes(staging, bytes)
    expect(first.stagingId).toMatch(/^[a-f\d-]{36}$/)
    expect(first.sizeBytes).toBe(4)
    expect(second.stagingId).not.toBe(first.stagingId)
    expect(new Uint8Array(await readFile(join(staging, first.stagingId)))).toEqual(bytes)
    expect((await lstat(join(staging, first.stagingId))).mode & 0o777).toBe(0o600)
    expect(Object.keys(first).sort()).toEqual(['sizeBytes', 'stagingId'])
  })

  it('rejects malformed uploads before creating any staging directory', async () => {
    const staging = join(directory, 'staging')
    for (const value of [null, 'bytes', [1, 2], new ArrayBuffer(3), { byteLength: 3 }])
      await expect(stageDriveBytes(staging, value)).rejects.toThrow('invalid-drive-upload')
    expect(await readdir(directory)).toEqual([])
  })

  it('rejects an upload beyond the byte cap before creating files', async () => {
    const staging = join(directory, 'staging')
    const bytes = new Uint8Array(DRIVE_STAGE_MAX_BYTES + 1)
    await expect(stageDriveBytes(staging, bytes)).rejects.toThrow('invalid-drive-upload')
    expect(await readdir(directory)).toEqual([])
  })

  it('refuses a substituted staging directory', async () => {
    const staging = join(directory, 'staging')
    await symlink(directory, staging)
    await expect(stageDriveBytes(staging, new Uint8Array([1]))).rejects.toThrow(
      'invalid-drive-staging'
    )
    expect(await readdir(directory)).toEqual(['staging'])
  })
})
