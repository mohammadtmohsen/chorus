import { describe, expect, it, vi } from 'vitest'
import { registerChorusSchemes } from './note-images.js'

const register = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ protocol: { registerSchemesAsPrivileged: register }, dialog: {} }))

describe('privileged custom schemes', () => {
  it('declares note images and Drive together in Electron’s single registration call', () => {
    registerChorusSchemes()
    expect(register).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledWith([
      { scheme: 'chorus-note', privileges: { standard: true, secure: true } },
      {
        scheme: 'chorus-drive',
        privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
      },
    ])
  })
})
