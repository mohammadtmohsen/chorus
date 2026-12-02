import { describe, expect, it, vi, afterEach } from 'vitest'
import type { ChorusDriveBridge, DriveErrorCode, DriveFileFull } from '@chorus/drive-protocol'
import i18n from '@/i18n'
import {
  connectDriveBridge,
  finalizeUpload,
  driveCall,
  DriveCallError,
  RevisionConflictError,
  unwrapDriveResult,
} from './service'
import { bus } from './bus'

const file: DriveFileFull = {
  id: 'a'.repeat(24),
  folderId: null,
  name: 'note.md',
  surface: 'md',
  mimeType: 'text/markdown',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision: 3,
}
afterEach(() => vi.unstubAllGlobals())

describe('unwrapDriveResult', () => {
  it('maps every storage code without exposing the engine message', () => {
    const codes: Record<DriveErrorCode, true> = {
      'not-found': true,
      invalid: true,
      'name-taken': true,
      cycle: true,
      'parent-missing': true,
      'stale-revision': true,
      'not-a-notebook': true,
      'staging-missing': true,
      internal: true,
    }
    for (const code of Object.keys(codes) as DriveErrorCode[]) {
      try {
        unwrapDriveResult<'getFile'>({ ok: false, code, message: 'private engine detail' })
        throw new Error('expected a translated error')
      } catch (error) {
        expect(error).toBeInstanceOf(DriveCallError)
        if (error instanceof DriveCallError) {
          expect(error.code).toBe(code)
          expect(error.message).not.toContain('private engine detail')
          expect(error.message).not.toMatch(/^(errors|drive)\./)
        }
      }
    }
    expect(() =>
      unwrapDriveResult<'getFile'>({ ok: false, code: 'internal', message: 'drive unavailable' })
    ).toThrow(i18n.t('errors.driveUnavailable'))
  })

  it('returns a successful value and preserves the current file on a stale write', () => {
    expect(unwrapDriveResult<'getFile'>({ ok: true, value: file })).toBe(file)
    try {
      unwrapDriveResult<'updateFile'>({
        ok: false,
        code: 'stale-revision',
        message: 'stale',
        current: file,
      })
      throw new Error('expected a conflict')
    } catch (error) {
      expect(error).toBeInstanceOf(RevisionConflictError)
      if (error instanceof RevisionConflictError) {
        expect(error.current).toBe(file)
        expect(error.code).toBe('stale-revision')
        expect(error.message).toBe(
          i18n.t('drive.thisFileHasChangedReloadTheirsOrOverwriteWithMine')
        )
      }
    }
  })
})

describe('Drive bridge', () => {
  it('translates an unavailable transport without exposing native details', async () => {
    vi.stubGlobal('window', {
      chorusDrive: {
        call: vi.fn().mockRejectedValue(new Error('private native transport detail')),
      },
    })
    await expect(driveCall('getFile', { id: file.id })).rejects.toThrow(
      i18n.t('errors.driveUnavailable')
    )
  })

  it('translates the native upload cap and unknown staging failures', async () => {
    const stage = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("Error invoking remote method 'drive:stage': Error: invalid-drive-upload")
      )
      .mockRejectedValueOnce(new Error('private staging path'))
    const call = vi.fn()
    vi.stubGlobal('window', { chorusDrive: { stage, call } })
    const input = {
      folderId: null,
      name: 'note.md',
      mimeType: 'text/markdown',
      blob: new Blob(['abc']),
      sizeBytes: 3,
    }
    await expect(finalizeUpload(input)).rejects.toThrow(
      i18n.t('errors.uploadTooLarge', { limit: 256 })
    )
    await expect(finalizeUpload(input)).rejects.toThrow(i18n.t('errors.uploadUnavailable'))
    expect(call).not.toHaveBeenCalled()
  })

  it('keeps delivering an event when an earlier subscriber throws', () => {
    const stopThrowing = bus.on('drive.file.updated', () => {
      throw new Error('subscriber failed')
    })
    const received = vi.fn()
    const stopReceiving = bus.on('drive.file.updated', received)
    bus.emit({ type: 'drive.file.updated', data: { ...file, contentChanged: true } })
    expect(received).toHaveBeenCalledOnce()
    stopThrowing()
    stopReceiving()
  })

  it('forwards push events once and unsubscribes', () => {
    const stop = vi.fn()
    let listener: Parameters<ChorusDriveBridge['onChanged']>[0] | undefined
    const bridge: ChorusDriveBridge = {
      call: vi.fn(),
      stage: vi.fn(),
      onChanged: (callback) => {
        listener = callback
        return stop
      },
    }
    const received = vi.fn()
    const off = bus.on('drive.file.updated', received)
    const disconnect = connectDriveBridge(bridge)
    listener?.({ type: 'drive.file.updated', data: { ...file, contentChanged: true } })
    expect(received).toHaveBeenCalledWith({ ...file, contentChanged: true })
    disconnect()
    expect(stop).toHaveBeenCalledOnce()
    off()
  })

  it('stages upload bytes and sends only the staging handle over call', async () => {
    const stage = vi.fn().mockResolvedValue({ stagingId: 'staged', sizeBytes: 3 })
    const call = vi.fn().mockResolvedValue({ ok: true, value: file })
    vi.stubGlobal('window', { chorusDrive: { stage, call } })
    await finalizeUpload({
      folderId: null,
      name: 'note.md',
      mimeType: 'text/markdown',
      blob: new Blob(['abc']),
      sizeBytes: 3,
    })
    expect(stage).toHaveBeenCalledWith(new Uint8Array([97, 98, 99]))
    expect(call).toHaveBeenCalledWith('finalizeUpload', {
      folderId: null,
      name: 'note.md',
      mimeType: 'text/markdown',
      staged: { stagingId: 'staged', sizeBytes: 3 },
    })
  })
})
