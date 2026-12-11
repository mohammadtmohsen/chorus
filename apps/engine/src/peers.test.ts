import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IPC_CONTRACT,
  TERMINAL_PUSH_CHANNEL,
  terminalRefKey,
  type TerminalRefShape,
} from '../../desktop/src/shared/ipc.js'
import { EnginePeer, PeerRegistry } from './peers.js'
import type { Hello } from './protocol.js'
import type { ClientState } from './state.js'

const peerIn = (registry: PeerRegistry): EnginePeer => {
  const socket = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableLength: 0,
    write: () => true,
  }) as unknown as Socket
  const peer = new EnginePeer(socket, { lastSeq: 0 } as Hello, {} as ClientState)
  peer.ready = true
  registry.peers.add(peer)
  return peer
}

describe('PeerRegistry', () => {
  it('reports no focused client when nobody is looking at Chorus', () => {
    const registry = new PeerRegistry()
    const window = peerIn(registry)
    registry.focus(window, true, ['p'], 0, 'p', false)
    expect(registry.focused()).toBeNull()
    expect(registry.choose('p')).toBe(window)
  })

  it('reports the client whose Chorus tab is showing in the focused window', () => {
    const registry = new PeerRegistry()
    peerIn(registry)
    const window = peerIn(registry)
    registry.focus(window, true, ['p'], 0, 'p', true)
    expect(registry.focused()).toBe(window)
  })

  it('routes to the most recently focused window even while its Chorus tab is hidden', () => {
    const registry = new PeerRegistry()
    const first = peerIn(registry)
    const second = peerIn(registry)
    registry.focus(first, true, ['p'], 0, 'p', false)
    registry.focus(second, true, ['p'], 0, 'p', false)
    expect(registry.choose('p')).toBe(second)
  })
})

const peerAs = (
  role: Hello['role']
): { readonly peer: EnginePeer; readonly writes: () => number } => {
  const write = vi.fn(() => true)
  const socket = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableLength: 0,
    write,
  }) as unknown as Socket
  const peer = new EnginePeer(socket, { lastSeq: 0, role } as Hello, {} as ClientState)
  return { peer, writes: () => write.mock.calls.length }
}

const MAIN: Hello['role'] = { kind: 'main' }
const DETACHED: Hello['role'] = { kind: 'detached', projectId: 'p1' }

describe('terminals seen from a window', () => {
  const shellOf = (projectId: string): TerminalRefShape => ({
    scope: 'shell',
    projectId,
    id: 's1',
  })
  const adopted = (): boolean => true
  const gone = (): boolean => false

  it('checks every terminal operation in the contract, clear and describe included', () => {
    const { peer } = peerAs(DETACHED)
    const channels = Object.keys(IPC_CONTRACT).filter((channel) => channel.startsWith('terminal:'))
    expect(channels).toEqual(expect.arrayContaining(['terminal:clear', 'terminal:describe']))
    for (const channel of channels) {
      const request = { ref: shellOf('p2'), epoch: 1, data: 'x', cols: 80, rows: 24, seq: 1 }
      expect(peer.mayTouchTerminal(channel, request, adopted)).toBe(false)
    }
  })

  it('lets a detached window touch only its own project’s run and shell terminals', () => {
    const { peer } = peerAs(DETACHED)
    const write = (ref: TerminalRefShape): unknown => ({ ref, epoch: 1, data: 'x' })
    expect(peer.mayTouchTerminal('terminal:write', write(shellOf('p1')), adopted)).toBe(true)
    expect(peer.mayTouchTerminal('terminal:write', write(shellOf('p2')), adopted)).toBe(false)
    expect(peer.mayTouchTerminal('terminal:kill', { ref: shellOf('p2') }, adopted)).toBe(false)
    expect(
      peer.mayTouchTerminal('terminal:attach', { ref: { scope: 'global', id: 't1' } }, adopted)
    ).toBe(true)
    expect(peer.mayTouchTerminal('settings:read', write(shellOf('p2')), adopted)).toBe(true)
  })

  it('lets the main window release a terminal it holds after its project is gone, and nothing more', () => {
    const { peer } = peerAs(MAIN)
    const held = { ref: shellOf('p2'), epoch: 2 }
    expect(peer.mayTouchTerminal('terminal:attach', held, adopted)).toBe(true)
    expect(peer.mayTouchTerminal('terminal:detach', held, gone)).toBe(false)

    peer.terminals.set(terminalRefKey(shellOf('p2')), { ref: shellOf('p2'), epoch: 2 })
    expect(
      peer.mayTouchTerminal(
        'terminal:detach',
        { ...held, ref: { ...shellOf('p2'), repo: 'x' } },
        gone
      )
    ).toBe(true)
    expect(peer.mayTouchTerminal('terminal:detach', held, gone)).toBe(true)
    expect(peer.mayTouchTerminal('terminal:ack', { ...held, seq: 1 }, gone)).toBe(true)
    expect(peer.mayTouchTerminal('terminal:detach', { ...held, epoch: 1 }, gone)).toBe(false)
    expect(peer.mayTouchTerminal('terminal:attach', held, gone)).toBe(false)
    expect(peer.mayTouchTerminal('terminal:kill', { ref: shellOf('p2') }, gone)).toBe(false)
  })

  it('sends a detached window only its own project’s terminal output', () => {
    const detached = peerAs(DETACHED)
    const output = (ref: unknown): unknown => ({
      kind: 'data',
      ref,
      epoch: 1,
      generation: 1,
      seq: 1,
      data: 'x',
    })
    detached.peer.send(TERMINAL_PUSH_CHANNEL, output(shellOf('p2')))
    expect(detached.writes()).toBe(0)
    detached.peer.send(TERMINAL_PUSH_CHANNEL, output(shellOf('p1')))
    detached.peer.send(TERMINAL_PUSH_CHANNEL, output({ scope: 'global', id: 't1' }))
    expect(detached.writes()).toBe(2)

    const main = peerAs(MAIN)
    main.peer.send(TERMINAL_PUSH_CHANNEL, output(shellOf('p2')))
    expect(main.writes()).toBe(1)
  })
})

describe('EnginePeer.requestHost', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives up on a host call that never answers', async () => {
    vi.useFakeTimers()
    const call = peerIn(new PeerRegistry()).requestHost('editor.snapshot', {})
    const rejected = expect(call).rejects.toThrow('host-timeout')
    await vi.advanceTimersByTimeAsync(300_000)
    await rejected
  })

  it.each(['pickDirectory', 'pickFiles'])(
    'waits on %s for as long as the person takes, until the window goes away',
    async (method) => {
      vi.useFakeTimers()
      const peer = peerIn(new PeerRegistry())
      const settled = vi.fn()
      peer.requestHost(method, {}).then(settled, settled)
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(settled).not.toHaveBeenCalled()
      ;(peer.socket as unknown as EventEmitter).emit('close')
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledWith(new Error('host-disconnected'))
    }
  )
})
