import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DRIVE_SCHEME } from '@chorus/drive-protocol'
import { createDriveHandler, DRIVE_APP_POLICY, drivePath, serveDrive } from './drive-scheme.js'

let directory: string
let root: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chorus-drive-scheme-'))
  root = join(directory, 'app')
  await mkdir(root)
  await writeFile(join(root, 'index.html'), '<main>Drive</main>')
  await writeFile(join(root, 'app.js'), 'export const ready = true')
  await writeFile(join(directory, 'private.txt'), 'private')
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('Drive scheme boundary', () => {
  it('registers on the supplied partition protocol', () => {
    const handle = vi.fn()
    serveDrive({ protocol: { handle } } as unknown as Session, {
      root,
      resolve: () => Promise.resolve(null),
    })
    expect(handle).toHaveBeenCalledWith(DRIVE_SCHEME, expect.any(Function))
  })

  it('admits internal routes and queries while refusing other origins and credentials', () => {
    expect(drivePath('chorus-drive://app/drive/id?folder=somewhere')).toBe('/drive/id')
    for (const url of [
      'https://app/drive/id',
      'chorus-drive://other/drive/id',
      'chorus-drive://app:8443/',
      'chorus-drive://user:pass@app/',
      'chorus-drive://app.evil/',
      'chorus-drive://app/%zz',
      'chorus-drive://app/%2e%2e/private.txt',
      'chorus-drive://app/../private.txt',
      'chorus-drive://app/a/%2E%2E/private.txt',
      'chorus-drive://app/%5cprivate.txt',
      'chorus-drive://app/%00',
    ])
      expect(drivePath(url)).toBeNull()
  })

  it('serves the app and extensionless SPA routes with the restrictive app policy', async () => {
    const handle = createDriveHandler({ root, resolve: () => Promise.resolve(null) })
    for (const path of ['/', '/drive/abc?folder=one']) {
      const response = await handle(new Request(`chorus-drive://app${path}`))
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('<main>Drive</main>')
      expect(response.headers.get('content-security-policy')).toBe(DRIVE_APP_POLICY)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    }
    const script = await handle(new Request('chorus-drive://app/app.js'))
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await script.text()).toBe('export const ready = true')
    expect((await handle(new Request('chorus-drive://app/missing.js'))).status).toBe(404)
  })

  it('refuses symlinks escaping the static root and unknown file content', async () => {
    await symlink(join(directory, 'private.txt'), join(root, 'leaked.txt'))
    const resolve = vi.fn(() => Promise.resolve(null))
    const handle = createDriveHandler({ root, resolve })
    expect((await handle(new Request('chorus-drive://app/leaked.txt'))).status).toBe(404)
    expect((await handle(new Request('chorus-drive://app/files/missing/content'))).status).toBe(404)
    expect(resolve).toHaveBeenCalledWith({ kind: 'file', id: 'missing' })
    expect((await handle(new Request('chorus-drive://app/', { method: 'POST' }))).status).toBe(405)
  })

  it('streams opaque content with its real type and length, sandboxed without disclosing its path', async () => {
    const path = join(directory, 'upload')
    await writeFile(path, '%PDF-1.7 document')
    const resolve = vi.fn(() =>
      Promise.resolve({ path, mimeType: 'application/pdf', name: 'document.pdf', sizeBytes: 999 })
    )
    const handle = createDriveHandler({ root, resolve })
    const response = await handle(new Request('chorus-drive://app/files/one/content'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-length')).toBe('17')
    expect(response.headers.get('content-security-policy')).toBe('sandbox')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-disposition')).toContain('document.pdf')
    expect([...response.headers.values()].join(' ')).not.toContain(directory)
    expect(await response.text()).toBe((await readFile(path)).toString())
    expect(resolve).toHaveBeenCalledWith({ kind: 'file', id: 'one' })
  })

  it('serves notebook asset bytes and handles HEAD without a body', async () => {
    const path = join(directory, 'asset')
    await writeFile(path, 'image')
    const resolve = vi.fn(() => Promise.resolve({ path, contentType: 'image/png', sizeBytes: 5 }))
    const handle = createDriveHandler({ root, resolve })
    const url = 'chorus-drive://app/notebook-assets/notebook/asset'
    const response = await handle(new Request(url, { method: 'HEAD' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-length')).toBe('5')
    expect(await response.text()).toBe('')
    expect(resolve).toHaveBeenCalledWith({
      kind: 'notebook-asset',
      notebookId: 'notebook',
      assetId: 'asset',
    })
  })

  it('supports bounded, open-ended and suffix byte ranges and refuses unsatisfiable ranges', async () => {
    const path = join(directory, 'blob')
    await writeFile(path, '0123456789')
    const handle = createDriveHandler({
      root,
      resolve: () =>
        Promise.resolve({ path, mimeType: 'application/pdf', name: 'x.pdf', sizeBytes: 10 }),
    })
    for (const [range, content, expected] of [
      ['bytes=2-5', '2345', 'bytes 2-5/10'],
      ['bytes=7-', '789', 'bytes 7-9/10'],
      ['bytes=-3', '789', 'bytes 7-9/10'],
      ['bytes=8-99', '89', 'bytes 8-9/10'],
    ]) {
      const response = await handle(
        new Request('chorus-drive://app/files/one/content', { headers: { range: range ?? '' } })
      )
      expect(response.status).toBe(206)
      expect(response.headers.get('accept-ranges')).toBe('bytes')
      expect(response.headers.get('content-range')).toBe(expected)
      expect(response.headers.get('content-length')).toBe(String(content?.length))
      expect(await response.text()).toBe(content)
    }
    for (const range of [
      'bytes=10-',
      'bytes=4-2',
      'bytes=-0',
      'bytes=0-1,4-5',
      'items=1-3',
      'bytes=-',
    ]) {
      const response = await handle(
        new Request('chorus-drive://app/files/one/content', { headers: { range } })
      )
      expect(response.status).toBe(416)
      expect(response.headers.get('content-range')).toBe('bytes */10')
      expect(await response.text()).toBe('')
    }
  })
})
