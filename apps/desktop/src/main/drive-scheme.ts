import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Session } from 'electron'
import { DRIVE_HOST, DRIVE_SCHEME } from '@chorus/drive-protocol'
import type { DriveResolveRequest, DriveResolveResult } from '@chorus/drive-protocol'

export const DRIVE_APP_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
}

export function drivePath(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (
      parsed.protocol !== `${DRIVE_SCHEME}:` ||
      parsed.host !== DRIVE_HOST ||
      parsed.username !== '' ||
      parsed.password !== ''
    )
      return null
    const raw = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i.exec(url)?.[1] ?? '/'
    const path = decodeURIComponent(raw)
    if (
      path.includes('\\') ||
      path.includes('\0') ||
      path.split('/').some((part) => part === '.' || part === '..')
    )
      return null
    return path
  } catch {
    return null
  }
}

interface DriveSchemeDeps {
  readonly root: string
  readonly resolve: (request: DriveResolveRequest) => Promise<DriveResolveResult>
}

function within(root: string, path: string): boolean {
  const child = relative(root, path)
  return (
    child !== '..' && !child.startsWith('../') && !child.startsWith('..\\') && !isAbsolute(child)
  )
}

function rangeFor(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (match === null || (match[1] === '' && match[2] === '') || size === 0) return null
  const first = match[1] === '' ? null : Number(match[1])
  const last = match[2] === '' ? null : Number(match[2])
  if (
    (first !== null && !Number.isSafeInteger(first)) ||
    (last !== null && !Number.isSafeInteger(last))
  )
    return null
  const start = first ?? Math.max(0, size - (last ?? 0))
  const end = first === null || last === null ? size - 1 : Math.min(last, size - 1)
  return start >= size || end < start || (first === null && last === 0) ? null : { start, end }
}

async function streamFile(
  path: string,
  request: Request,
  type: string,
  sandbox: boolean,
  name?: string
): Promise<Response> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile()) {
      await file.close()
      return new Response(null, { status: 404 })
    }
    const headers = new Headers({
      'content-type': type,
      'content-security-policy': sandbox ? 'sandbox' : DRIVE_APP_POLICY,
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      'cache-control': sandbox ? 'no-store' : 'no-cache',
    })
    if (name !== undefined)
      headers.set('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(name)}`)
    const rangeHeader = request.headers.get('range')
    const range = rangeHeader === null ? null : rangeFor(rangeHeader, info.size)
    if (rangeHeader !== null && range === null) {
      headers.set('content-range', `bytes */${String(info.size)}`)
      headers.set('content-length', '0')
      await file.close()
      return new Response(null, { status: 416, headers })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? info.size - 1
    headers.set('content-length', String(Math.max(0, end - start + 1)))
    if (range !== null)
      headers.set('content-range', `bytes ${String(start)}-${String(end)}/${String(info.size)}`)
    const status = range === null ? 200 : 206
    if (request.method === 'HEAD' || info.size === 0) {
      await file.close()
      return new Response(null, { status, headers })
    }
    const stream = file.createReadStream({ start, end, autoClose: true })
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array<ArrayBuffer>>, {
      status,
      headers,
    })
  } catch (error) {
    await file.close()
    throw error
  }
}

export function createDriveHandler(deps: DriveSchemeDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const path = drivePath(request.url)
    if (path === null) return new Response(null, { status: 404 })
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
    try {
      const file = /^\/files\/([^/]+)\/content$/.exec(path)
      const asset = /^\/notebook-assets\/([^/]+)\/([^/]+)$/.exec(path)
      if (file !== null || asset !== null) {
        const target =
          file !== null
            ? { kind: 'file' as const, id: file[1] ?? '' }
            : {
                kind: 'notebook-asset' as const,
                notebookId: asset?.[1] ?? '',
                assetId: asset?.[2] ?? '',
              }
        const content = await deps.resolve(target)
        if (content === null) return new Response(null, { status: 404 })
        const type = 'mimeType' in content ? content.mimeType : content.contentType
        return await streamFile(
          content.path,
          request,
          type,
          true,
          'name' in content ? content.name : undefined
        )
      }
      const root = await realpath(deps.root)
      let target = resolve(root, `.${path === '/' ? '/index.html' : path}`)
      if (!within(root, target)) return new Response(null, { status: 404 })
      try {
        const info = await stat(target)
        if (!info.isFile()) return new Response(null, { status: 404 })
      } catch (error) {
        if (
          !(error instanceof Error && 'code' in error && error.code === 'ENOENT') ||
          extname(path) !== ''
        )
          return new Response(null, { status: 404 })
        target = resolve(root, 'index.html')
      }
      target = await realpath(target)
      if (!within(root, target)) return new Response(null, { status: 404 })
      return await streamFile(
        target,
        request,
        MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
        false
      )
    } catch {
      return new Response(null, { status: 404 })
    }
  }
}

export function serveDrive(session: Session, deps: DriveSchemeDeps): void {
  session.protocol.handle(DRIVE_SCHEME, createDriveHandler(deps))
}
