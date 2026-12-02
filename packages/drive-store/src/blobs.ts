import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { StagedBlob } from '@chorus/drive-protocol'
import { DriveStoreError, invalid } from './errors.js'
import { isValidStagingId } from './validation.js'

export interface ImportedBlob {
  sha256: string
  sizeBytes: number
  contentType: string
  commit(): void
  rollback(isReferenced: (sha256: string) => boolean): void
}

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined

const removeIfPresent = (path: string): void => {
  try {
    unlinkSync(path)
  } catch {
    return
  }
}

export const sniffContentType = (buf: Uint8Array): string => {
  const ascii = (start: number, end: number): string =>
    Buffer.from(buf.subarray(start, end)).toString('ascii')
  if (buf.length >= 4 && ascii(0, 4) === '%PDF') return 'application/pdf'
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png'
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 4 && ascii(0, 4) === 'GIF8') return 'image/gif'
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  const head = Buffer.from(buf.subarray(0, 16)).toString('utf8').trimStart()
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'image/svg+xml'
  return 'application/octet-stream'
}

export class DriveBlobs {
  readonly directory: string
  readonly staging: string
  private readonly blobs: string

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true })
    this.directory = realpathSync(resolve(directory))
    this.staging = join(this.directory, 'staging')
    this.blobs = join(this.directory, 'blobs')
    this.ensureDirectory(this.staging)
    this.ensureDirectory(this.blobs)
  }

  private ensureDirectory(path: string): void {
    if (!existsSync(path)) mkdirSync(path)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(path) !== path) {
      invalid('untrusted drive directory')
    }
  }

  private blobPath(sha256: string, create: boolean): string | null {
    if (!/^[a-f\d]{64}$/.test(sha256)) return null
    this.ensureDirectory(this.blobs)
    const shard = join(this.blobs, sha256.slice(0, 2))
    const leaf = join(shard, sha256.slice(2, 4))
    if (!create && (!existsSync(shard) || !existsSync(leaf))) return null
    this.ensureDirectory(shard)
    this.ensureDirectory(leaf)
    return join(leaf, sha256)
  }

  resolve(sha256: string): string | null {
    try {
      const path = this.blobPath(sha256, false)
      if (!path) return null
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path) return null
      return path
    } catch {
      return null
    }
  }

  remove(sha256: string): void {
    const path = this.resolve(sha256)
    if (path) removeIfPresent(path)
  }

  cleanupStaged(stagingId: string): () => void {
    if (!isValidStagingId(stagingId)) return () => undefined
    this.ensureDirectory(this.staging)
    const path = join(this.staging, stagingId)
    try {
      const original = lstatSync(path)
      if (
        !original.isFile() ||
        original.isSymbolicLink() ||
        original.nlink !== 1 ||
        realpathSync(path) !== path
      ) {
        return () => undefined
      }
      return () => {
        this.ensureDirectory(this.staging)
        const current = lstatSync(path)
        if (
          current.dev === original.dev &&
          current.ino === original.ino &&
          current.isFile() &&
          !current.isSymbolicLink() &&
          realpathSync(path) === path
        ) {
          unlinkSync(path)
        }
      }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return () => undefined
      throw error
    }
  }

  ingest(staged: StagedBlob): ImportedBlob {
    if (!isValidStagingId(staged.stagingId)) invalid('invalid staging id')
    this.ensureDirectory(this.staging)
    this.ensureDirectory(this.blobs)
    const stagePath = join(this.staging, staged.stagingId)
    let source: number | undefined
    let destination: number | undefined
    let temporary: string | undefined
    let promotedPath: string | undefined
    let created = false
    try {
      const info = lstatSync(stagePath)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        realpathSync(stagePath) !== stagePath
      ) {
        invalid('untrusted staged file')
      }
      source = openSync(stagePath, constants.O_RDONLY | constants.O_NOFOLLOW)
      const opened = fstatSync(source)
      if (opened.dev !== info.dev || opened.ino !== info.ino || !opened.isFile()) {
        invalid('staged file changed')
      }
      if (opened.size !== staged.sizeBytes) invalid('staged size does not match')
      temporary = join(this.blobs, `${randomUUID()}.pending`)
      destination = openSync(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600
      )
      const hash = createHash('sha256')
      const buffer = Buffer.allocUnsafe(1024 * 1024)
      const head = Buffer.alloc(16)
      let total = 0
      let count: number
      while ((count = readSync(source, buffer, 0, buffer.length, null)) > 0) {
        if (total < head.length) buffer.copy(head, total, 0, Math.min(count, head.length - total))
        hash.update(buffer.subarray(0, count))
        let offset = 0
        while (offset < count) offset += writeSync(destination, buffer, offset, count - offset)
        total += count
        if (total > staged.sizeBytes) invalid('staged file changed')
      }
      const after = fstatSync(source)
      if (
        total !== staged.sizeBytes ||
        opened.mtimeMs !== after.mtimeMs ||
        opened.ctimeMs !== after.ctimeMs
      ) {
        invalid('staged file changed')
      }
      const sha256 = hash.digest('hex')
      closeSync(destination)
      destination = undefined
      const path = this.blobPath(sha256, true)
      if (!path) invalid('invalid blob hash')
      try {
        linkSync(temporary, path)
        promotedPath = path
        created = true
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error
        if (this.resolve(sha256) !== path || lstatSync(path).size !== total) {
          invalid('untrusted existing blob')
        }
      }
      removeIfPresent(temporary)
      temporary = undefined
      return {
        sha256,
        sizeBytes: total,
        contentType: sniffContentType(head.subarray(0, Math.min(total, head.length))),
        commit: () => {
          try {
            this.ensureDirectory(this.staging)
            const current = lstatSync(stagePath)
            if (
              current.dev === opened.dev &&
              current.ino === opened.ino &&
              current.isFile() &&
              !current.isSymbolicLink() &&
              realpathSync(stagePath) === stagePath
            ) {
              unlinkSync(stagePath)
            }
          } catch {
            return
          }
        },
        rollback: (isReferenced) => {
          if (created && !isReferenced(sha256)) this.remove(sha256)
        },
      }
    } catch (error) {
      if (created && promotedPath) removeIfPresent(promotedPath)
      if (error instanceof DriveStoreError) throw error
      if (errorCode(error) === 'ENOENT')
        throw new DriveStoreError('staging-missing', 'staged file not found')
      if (errorCode(error) === 'ELOOP') invalid('untrusted staged file')
      throw error
    } finally {
      if (source !== undefined) closeSync(source)
      if (destination !== undefined) closeSync(destination)
      if (temporary) removeIfPresent(temporary)
    }
  }
}
