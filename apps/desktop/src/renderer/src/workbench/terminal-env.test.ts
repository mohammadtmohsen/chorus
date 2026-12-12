import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_ENV_DEADLINE_MS,
  type WorkbenchTerminalEnv,
} from '../../../shared/workbench-ipc.js'
import {
  configuredCwd,
  cwdPath,
  issueTerminalEnv,
  parseIssuedTerminalEnv,
  reviveTerminalEnv,
  savedTerminalCwds,
  withTerminalVariables,
} from './terminal-env.js'
import { TERMINAL_ENV_RECORD as TERMINAL_ENV_MARKER } from '../../../shared/traffic-ipc.js'

const CAPTURE = { name: 'EXPO_PUBLIC_API_BASE_URL', value: 'http://127.0.0.1:30100' }
const PORT = { name: 'PORT', value: '32001' }

afterEach(() => {
  vi.unstubAllGlobals()
})

const terminal = (env: unknown, cwd: unknown = '/repo'): Record<string, unknown> => ({
  id: 3,
  shellLaunchConfig: { name: 'zsh', env: { FROM_PROFILE: '1' } },
  processDetails: { cwd, title: 'zsh' },
  processLaunchConfig: { env, executableEnv: { PATH: '/bin' }, options: { cols: 80 } },
  replayEvent: { events: [{ cols: 80, rows: 24, data: 'npm run dev:clean\r\n' }] },
  timestamp: 1,
})
const saved = (...state: unknown[]): string => JSON.stringify({ version: 1, state })
const read = (raw: string | undefined): unknown => {
  const value: unknown = JSON.parse(raw ?? 'null')
  return value
}
const envAt = (raw: string | undefined, index: number): Readonly<Record<string, unknown>> => {
  const parsed = read(raw) as {
    readonly state: readonly { readonly processLaunchConfig: { readonly env: object } }[]
  }
  return { ...parsed.state[index]?.processLaunchConfig.env }
}
const withoutMarker = (
  env: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => name !== TERMINAL_ENV_MARKER))
const markerOf = (env: Readonly<Record<string, unknown>> | undefined): unknown => {
  const raw = env?.[TERMINAL_ENV_MARKER]
  return typeof raw === 'string' ? JSON.parse(decodeURIComponent(raw)) : undefined
}
const marked = (
  env: Readonly<Record<string, string | null>>,
  applied: Readonly<Record<string, string>>,
  before: Readonly<Record<string, string | null>>
): Record<string, string | null> => ({
  ...env,
  [TERMINAL_ENV_MARKER]: encodeURIComponent(JSON.stringify({ v: 1, applied, before })),
})

describe('the variables in terminals the editor revives', () => {
  const NAME = CAPTURE.name
  const at = (port: number): WorkbenchTerminalEnv => ({
    name: NAME,
    value: `http://127.0.0.1:${String(port)}`,
  })

  it('removes a URL an earlier build handed out when it has nothing to hand out now', () => {
    const raw = saved(terminal({ HOME: '/Users/me', [NAME]: at(30100).value }))

    const revived = reviveTerminalEnv(raw, [at(30100)], [[]])

    expect(read(revived.raw)).toEqual({ version: 1, state: [terminal({ HOME: '/Users/me' })] })
    expect(revived.cleaned).toBe(true)
  })

  it('replaces an earlier build’s port with the current one, and records what it applied', () => {
    const raw = saved(terminal({ HOME: '/', [NAME]: at(30100).value }))

    const env = envAt(reviveTerminalEnv(raw, [at(30100), at(30105)], [[at(30105)]]).raw, 0)

    expect(withoutMarker(env)).toEqual({ HOME: '/', [NAME]: at(30105).value })
    expect(markerOf(env)).toEqual({ v: 1, applied: { [NAME]: at(30105).value }, before: {} })
  })

  it('gives each terminal its own folder’s variables', () => {
    const raw = saved(
      terminal({ HOME: '/', [NAME]: at(30100).value }, '/repo'),
      terminal({ HOME: '/', [NAME]: at(30100).value }, '/repo/mobile')
    )

    const revived = reviveTerminalEnv(raw, [at(30100)], [[at(30100)], [at(30101), PORT]])

    expect(withoutMarker(envAt(revived.raw, 0))).toEqual({ HOME: '/', [NAME]: at(30100).value })
    expect(withoutMarker(envAt(revived.raw, 1))).toEqual({
      HOME: '/',
      [NAME]: at(30101).value,
      PORT: PORT.value,
    })
  })

  it('moves the value from a renamed variable to the current name', () => {
    const old = { name: 'OLD_API_URL', value: at(30100).value }
    const raw = saved(terminal({ HOME: '/', OLD_API_URL: old.value }))

    const env = envAt(reviveTerminalEnv(raw, [old], [[at(30100)]]).raw, 0)

    expect(withoutMarker(env)).toEqual({ HOME: '/', [NAME]: at(30100).value })
  })

  it('keeps a value of the same name that Chorus never handed out, when it has nothing now', () => {
    const raw = saved(terminal({ HOME: '/', [NAME]: 'https://staging.example' }))

    const revived = reviveTerminalEnv(raw, [at(30100)], [[]])

    expect(revived.raw).toBe(raw)
    expect(revived.cleaned).toBe(true)
  })

  it('gives Chorus’s value precedence over one the terminal had of its own, as a launch does', () => {
    const raw = saved(terminal({ HOME: '/', PORT: '4000' }))

    const env = envAt(reviveTerminalEnv(raw, [], [[PORT]]).raw, 0)

    expect(withoutMarker(env)).toEqual({ HOME: '/', PORT: PORT.value })
    expect(markerOf(env)).toEqual({ v: 1, applied: { PORT: PORT.value }, before: { PORT: '4000' } })
  })

  it('gives a terminal back its own value once its folder has none', () => {
    const raw = saved(
      terminal(marked({ HOME: '/', PORT: PORT.value }, { PORT: PORT.value }, { PORT: '4000' }))
    )

    expect(envAt(reviveTerminalEnv(raw, [], [[]]).raw, 0)).toEqual({ HOME: '/', PORT: '4000' })
  })

  it('takes back only what its own record names, whatever was handed out elsewhere', () => {
    const own = marked(
      { HOME: '/', PORT: PORT.value, [NAME]: at(30100).value },
      { [NAME]: at(30100).value },
      {}
    )
    const raw = saved(terminal(own))

    expect(envAt(reviveTerminalEnv(raw, [PORT, at(30100)], [[]]).raw, 0)).toEqual({
      HOME: '/',
      PORT: PORT.value,
    })
  })

  it('returns the saved text itself when taking back and reapplying gives the same values', () => {
    const raw = saved(terminal(marked({ HOME: '/', PORT: PORT.value }, { PORT: PORT.value }, {})))

    expect(reviveTerminalEnv(raw, [], [[PORT]]).raw).toBe(raw)
  })

  it('still recognises a URL an earlier build handed out more than thirty-two changes ago', () => {
    let issued: readonly WorkbenchTerminalEnv[] = []
    for (let port = 30100; port < 30140; port += 1) issued = issueTerminalEnv(issued, at(port))
    const stored = parseIssuedTerminalEnv(JSON.stringify({ version: 1, pairs: issued }))
    const raw = saved(terminal({ HOME: '/', [NAME]: at(30100).value }))

    const env = envAt(reviveTerminalEnv(raw, stored, [[at(30139)]]).raw, 0)

    expect(stored).toHaveLength(40)
    expect(withoutMarker(env)).toEqual({ HOME: '/', [NAME]: at(30139).value })
  })

  it('cleans what it can read and says the state was incomplete', () => {
    const raw = saved(terminal({ [NAME]: at(30100).value }), terminal(undefined), 'not a terminal')

    const revived = reviveTerminalEnv(raw, [at(30100)], [[], [], []])

    expect(revived.cleaned).toBe(false)
    expect(read(revived.raw)).toEqual({
      version: 1,
      state: [terminal({}), terminal(undefined), 'not a terminal'],
    })
  })

  it('leaves anything it does not recognise exactly as it found it', () => {
    const shapes = [
      '{not json',
      JSON.stringify({ version: 2, state: [terminal({})] }),
      JSON.stringify({ version: 1, state: {} }),
      JSON.stringify([terminal({})]),
      JSON.stringify(saved(terminal({}))),
    ]
    for (const raw of shapes) {
      expect(reviveTerminalEnv(raw, [at(30100)], [[CAPTURE]])).toEqual({ raw, cleaned: false })
    }
  })

  it('counts a workspace with no saved terminals as fully cleaned, so the old record goes', () => {
    expect(reviveTerminalEnv(undefined, [at(30100)], [])).toEqual({ raw: undefined, cleaned: true })
  })

  it('never writes an unset value into a revived process, which would export it as text', () => {
    const raw = saved(
      terminal(marked({ HOME: '/', PORT: PORT.value }, { PORT: PORT.value }, { PORT: null }))
    )

    expect(envAt(reviveTerminalEnv(raw, [], [[]]).raw, 0)).toEqual({ HOME: '/' })
  })

  it('leaves a terminal alone whose record it cannot read, rather than cleaning it the old way', () => {
    const unreadable = { HOME: '/', [NAME]: at(30100).value, [TERMINAL_ENV_MARKER]: '%7Bnot' }
    const raw = saved(terminal(unreadable))

    const revived = reviveTerminalEnv(raw, [at(30100)], [[PORT]])

    expect(revived.raw).toBe(raw)
    expect(revived.cleaned).toBe(true)
  })

  it('gives back a value the terminal took from its settings once its folder has none', () => {
    const launched = withTerminalVariables({}, [PORT], { PORT: '4000' }) ?? {}
    const raw = saved(terminal({ HOME: '/', ...launched }))

    expect(envAt(reviveTerminalEnv(raw, [], [[]]).raw, 0)).toEqual({ HOME: '/', PORT: '4000' })
  })
})

describe('the folders terminals the editor revives were in', () => {
  it('reads each terminal’s last cwd, and null where it has none', () => {
    const raw = saved(terminal({}, '/repo/mobile'), terminal({}, ''), terminal({}, 7), 'not one')

    expect(savedTerminalCwds(raw)).toEqual(['/repo/mobile', null, null, null])
  })

  it('reads nothing from a state it does not recognise', () => {
    for (const raw of [undefined, '{not json', JSON.stringify({ version: 2, state: [] })]) {
      expect(savedTerminalCwds(raw)).toBeNull()
    }
    expect(savedTerminalCwds(JSON.stringify({ version: 1, state: {} }))).toBeNull()
  })
})

describe('a new terminal’s folder and variables', () => {
  it('takes the path of a folder given as a string or a URI, and none when it is missing', () => {
    expect(cwdPath('/repo/mobile')).toBe('/repo/mobile')
    expect(cwdPath({ path: '/repo/mobile' })).toBe('/repo/mobile')
    expect(cwdPath(undefined)).toBeNull()
    expect(cwdPath('')).toBeNull()
  })

  it('gives Chorus’s values precedence over the ones the launch already names', () => {
    const env = withTerminalVariables({ PORT: '4000', FROM_PROFILE: '1' }, [CAPTURE, PORT])

    expect(withoutMarker(env)).toEqual({
      PORT: PORT.value,
      FROM_PROFILE: '1',
      [CAPTURE.name]: CAPTURE.value,
    })
    expect(markerOf(env)).toEqual({
      v: 1,
      applied: { [CAPTURE.name]: CAPTURE.value, PORT: PORT.value },
      before: { PORT: '4000' },
    })
  })

  it('leaves a launch alone when it has nothing to apply and no record of applying', () => {
    expect(withTerminalVariables(undefined, [])).toBeUndefined()
    expect(withTerminalVariables({ FROM_PROFILE: '1' }, [])).toBeUndefined()
    const unreadable = { [TERMINAL_ENV_MARKER]: '{not json', PORT: '1' }
    expect(withTerminalVariables(unreadable, [])).toBeUndefined()
  })

  it('takes back what it applied before on a relaunch, so a changed port is new', () => {
    const first = withTerminalVariables({ FROM_PROFILE: '1' }, [CAPTURE, PORT])

    const changed = withTerminalVariables(first, [{ name: 'PORT', value: '32002' }])

    expect(withoutMarker(changed)).toEqual({ FROM_PROFILE: '1', PORT: '32002' })
  })

  it('gives back the value it replaced once the port is cleared, an explicit null included', () => {
    const fromProfile = withTerminalVariables({ PORT: '4000' }, [PORT])
    expect(withTerminalVariables(fromProfile, [])).toEqual({ PORT: '4000' })

    const unset = withTerminalVariables({ PORT: null }, [PORT])
    expect(withTerminalVariables(unset, [])).toEqual({ PORT: null })

    const absent = withTerminalVariables({ FROM_PROFILE: '1' }, [PORT])
    expect(withTerminalVariables(absent, [])).toEqual({ FROM_PROFILE: '1' })
  })

  it('keeps a value someone else put in place of the one it applied', () => {
    const first = { ...withTerminalVariables({}, [PORT]), PORT: '5000' }

    expect(withoutMarker(withTerminalVariables(first, []))).toEqual({ PORT: '5000' })
  })

  it('reads its record from the environment itself, so a copy of it is understood too', () => {
    const first = withTerminalVariables({}, [PORT])

    expect(withTerminalVariables({ ...first }, [])).toEqual({})
  })

  it('records a value the launch takes from its settings as the one it replaced', () => {
    const env = withTerminalVariables({}, [PORT], { PORT: '4000', OTHER: '1' })

    expect(markerOf(env)).toEqual({ v: 1, applied: { PORT: PORT.value }, before: { PORT: '4000' } })
    expect(withTerminalVariables(env, [])).toEqual({ PORT: '4000' })
    expect(withTerminalVariables({}, [PORT], { PORT: null })).toEqual({
      PORT: PORT.value,
      [TERMINAL_ENV_MARKER]: encodeURIComponent(
        JSON.stringify({ v: 1, applied: { PORT: PORT.value }, before: {} })
      ),
    })
  })

  it('keeps its record clear of anything VS Code would substitute', () => {
    const env = withTerminalVariables({ PORT: '${workspaceFolder}/"quoted"' }, [PORT])
    const record = env?.[TERMINAL_ENV_MARKER] ?? ''

    expect(record).not.toMatch(/[${}"]/)
    expect(markerOf(env)).toEqual({
      v: 1,
      applied: { PORT: PORT.value },
      before: { PORT: '${workspaceFolder}/"quoted"' },
    })
  })
})

describe('the folder a terminal with no cwd of its own starts in', () => {
  it('follows terminal.integrated.cwd as the server does, absolute or under the project', () => {
    expect(configuredCwd('/srv/app', '/repo')).toBe('/srv/app')
    expect(configuredCwd('mobile', '/repo/')).toBe('/repo/mobile')
    expect(configuredCwd(' mobile ', '/repo')).toBe('/repo/ mobile ')
  })

  it('falls back to the project folder for an unset, empty or variable setting', () => {
    for (const value of [undefined, '', 7, '${workspaceFolder}/mobile']) {
      expect(configuredCwd(value, '/repo')).toBeNull()
    }
    expect(configuredCwd('mobile', undefined)).toBeNull()
  })
})

describe('asking main for a terminal’s variables', () => {
  const answering = (
    terminalEnv: (cwds: readonly (string | null)[], deadline: number) => Promise<unknown>
  ): ((cwds: readonly (string | null)[], deadline: number) => Promise<unknown>) => {
    const asked = vi.fn(terminalEnv)
    vi.stubGlobal('window', { chorusWorkbench: { terminalEnv: asked } })
    return asked
  }

  it('asks with the terminal’s folder', async () => {
    vi.resetModules()
    const terminalEnv = await import('./terminal-env.js')
    const asked = answering(() => Promise.resolve([[CAPTURE, PORT]]))

    expect(await terminalEnv.launchVariables('/repo/mobile')).toEqual([CAPTURE, PORT])
    expect(asked).toHaveBeenCalledExactlyOnceWith(['/repo/mobile'], expect.any(Number))
  })

  it('hands out nothing, and the revival nothing to apply, when main cannot answer', async () => {
    vi.resetModules()
    const terminalEnv = await import('./terminal-env.js')
    answering(() => Promise.reject(new Error('no engine')))

    expect(await terminalEnv.launchVariables(null)).toEqual([])
    expect(await terminalEnv.terminalEnvAt(['/repo'])).toBeNull()
    await expect(terminalEnv.prepareTerminalEnv()).resolves.toBeUndefined()
  })

  it('opens the editor by asking about no terminal, which starts the project’s listener', async () => {
    vi.resetModules()
    const terminalEnv = await import('./terminal-env.js')
    const asked = answering(() => Promise.resolve([]))

    const before = Date.now()
    await terminalEnv.prepareTerminalEnv()

    expect(asked).toHaveBeenCalledExactlyOnceWith([], expect.any(Number))
    const deadline = vi.mocked(asked).mock.calls[0]?.[1] ?? 0
    expect(deadline).toBeGreaterThanOrEqual(before + TERMINAL_ENV_DEADLINE_MS)
    expect(deadline).toBeLessThanOrEqual(Date.now() + TERMINAL_ENV_DEADLINE_MS)
  })

  it('asks about each folder once, in batches main accepts, and answers every terminal', async () => {
    vi.resetModules()
    const terminalEnv = await import('./terminal-env.js')
    const asked = answering((cwds) =>
      Promise.resolve(cwds.map((cwd) => [{ name: 'AT', value: cwd ?? 'root' }]))
    )
    const folders = Array.from({ length: 300 }, (_, index) => `/repo/f${String(index)}`)
    const cwds = [...folders, ...folders, null, null]

    const lists = await terminalEnv.terminalEnvAt(cwds)

    expect(vi.mocked(asked).mock.calls.map(([batch]) => batch.length)).toEqual([256, 45])
    expect(lists).toHaveLength(602)
    expect(lists?.[0]).toEqual([{ name: 'AT', value: '/repo/f0' }])
    expect(lists?.[300]).toEqual([{ name: 'AT', value: '/repo/f0' }])
    expect(lists?.[601]).toEqual([{ name: 'AT', value: 'root' }])
  })

  it('gives up after its deadline rather than holding the editor', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    try {
      const terminalEnv = await import('./terminal-env.js')
      answering(() => new Promise(() => undefined))

      const asking = terminalEnv.terminalEnvAt(['/repo'])
      await vi.advanceTimersByTimeAsync(TERMINAL_ENV_DEADLINE_MS)

      expect(await asking).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the record an earlier build kept of what it handed to terminals', () => {
  const pair = { name: 'EXPO_PUBLIC_API_BASE_URL', value: 'http://127.0.0.1:30100' }
  const other = { name: 'EXPO_PUBLIC_API_BASE_URL', value: 'http://127.0.0.1:30105' }

  it('reads it back, and nothing it cannot trust', () => {
    expect(parseIssuedTerminalEnv(JSON.stringify({ version: 1, pairs: [pair, other] }))).toEqual([
      pair,
      other,
    ])
    expect(
      parseIssuedTerminalEnv(
        JSON.stringify({
          version: 1,
          pairs: [pair, pair, { name: 'MY VAR', value: 'x' }, { name: 'OK', value: 3 }, 'x'],
        })
      )
    ).toEqual([pair])
    for (const raw of [undefined, '{not json', JSON.stringify({ version: 2, pairs: [pair] })]) {
      expect(parseIssuedTerminalEnv(raw)).toEqual([])
    }
    expect(parseIssuedTerminalEnv(JSON.stringify({ version: 1, pairs: {} }))).toEqual([])
  })

  it('does not grow when the same value appears twice', () => {
    const issued = issueTerminalEnv([], pair)

    expect(issueTerminalEnv(issued, { ...pair })).toBe(issued)
    expect(issueTerminalEnv(issued, other)).toEqual([pair, other])
  })
})
