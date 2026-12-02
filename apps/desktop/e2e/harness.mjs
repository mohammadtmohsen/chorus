import { fileURLToPath } from 'node:url'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Driving the real app.
 *
 * These tests exist because the bugs that mattered were not the kind unit tests
 * find: a blank window, sessions multiplying across restarts, a drag axis taken
 * from the wrong box, a rail 15px from its own dots. Every one needed the actual
 * Electron app, actual agents, and an actual quit and relaunch.
 *
 * They talk to it over the Chrome DevTools protocol rather than through a test
 * framework, so what runs is exactly the app you ship — no test build, no mocked
 * main process, no injected renderer.
 *
 * Each spec gets its own `userData`, so a run cannot inherit yesterday's open
 * sessions or leave anything behind in yours.
 */

/*
 * `fileURLToPath`, not `.pathname`: a file URL's pathname keeps its leading
 * slash, which on Windows yields `/D:/...` and joins into an unopenable
 * `\D:\...`. See the note in `packaged-windows.mjs`.
 */
const APP = fileURLToPath(new URL('..', import.meta.url))

/**
 * How long to wait for the child to announce its debugger.
 *
 * Generous, because this is a cold Electron start on a machine that may already
 * be running several.
 */
const DEBUGGER_TIMEOUT_MS = 30_000

async function stopEngine(dataDirectory, executable) {
  rmSync(join(dataDirectory, 'engine-install.json'), { force: true })
  const ownsProcess = (command) => {
    const prefix = `${executable} ${join(dataDirectory, 'engine-runtime')}/`
    if (!command.startsWith(prefix)) return false
    const build = command.slice(prefix.length).split('/')[0]
    const expected =
      `${executable} ${join(dataDirectory, 'engine-runtime', build, 'engine.cjs')} ` +
      `--data ${dataDirectory} --build ${build}`
    return (
      /^[a-f0-9]{64}$/.test(build) &&
      (command === expected || command === `${expected} --probe-lock`)
    )
  }
  const signaled = new Set()
  const generations = new Map()
  const alive = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
      return false
    }
  }
  const deadline = Date.now() + 30_000
  let emptySince = null
  while (Date.now() < deadline) {
    try {
      const descriptor = JSON.parse(readFileSync(join(dataDirectory, 'engine.json'), 'utf8'))
      if (
        typeof descriptor.generation !== 'string' ||
        !Number.isSafeInteger(descriptor.pid) ||
        descriptor.pid < 1
      )
        throw new Error(`Invalid engine descriptor for ${dataDirectory}`)
      generations.set(descriptor.generation, descriptor.pid)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const processes = execFileSync('/bin/ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
    })
      .split('\n')
      .map((line) => /^\s*(\d+)\s+(.+)$/.exec(line))
      .filter((match) => match !== null && ownsProcess(match[2]))
    if (processes.length === 0 && ![...generations.values(), ...signaled].some(alive)) {
      emptySince ??= Date.now()
      if (Date.now() - emptySince >= 1000) return
    } else {
      emptySince = null
      for (const match of processes) {
        const pid = Number(match[1])
        if (signaled.has(pid)) continue
        try {
          const command = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
            encoding: 'utf8',
          }).trim()
          if (command !== match[2]) continue
          process.kill(pid, 'SIGTERM')
          signaled.add(pid)
        } catch (error) {
          if (error.code !== 'ESRCH' && error.status !== 1) throw error
        }
      }
    }
    await wait(100)
  }
  throw new Error(`Engine did not exit for ${dataDirectory}: ${[...generations.keys()].join(', ')}`)
}

/**
 * @param options.executable A built `.app` binary to drive instead of `out/`.
 *   What the specs assert is the same either way; what differs is whether the
 *   code came from `electron-vite` or from the bundle a user actually installs.
 * @param options.env Extra environment for the child, merged over the harness's
 *   own. `CHORUS_WORKBENCH_E2E_ROOTS` is why this exists: the workbench chooser
 *   is a native dialog CDP cannot click, and seeding it is the only way a gate
 *   can open a project at all. Every gate that needed it used to spawn Electron
 *   itself, which is three copies of the port-reading logic this function exists
 *   to own.
 */
export async function launch({ userData, keepData = false, executable, env: extra } = {}) {
  const electron = realpathSync(executable ?? createRequire(import.meta.url)('electron'))
  const requestedDataPath = userData ?? mkdtemp()
  mkdirSync(requestedDataPath, { recursive: true })
  const dataPath = realpathSync(requestedDataPath)
  const env = { ...process.env, ...extra, CHORUS_USER_DATA: dataPath }
  // The VS Code extension host sets this, and it makes Electron boot as Node.
  delete env.ELECTRON_RUN_AS_NODE

  /*
   * Port zero, and the child tells us which one it got.
   *
   * This used to count up from a fixed 9800 per node process, so every run began
   * at the same number — and a *stray* Electron from an earlier run that had not
   * been killed still owned it. `connect` then attached to that one and reported
   * a perfectly real DOM belonging to a different build, in a different checkout.
   *
   * It cost an hour: a button that was provably in the source and provably in
   * the bundle "did not exist" in the app, and the only tell was a CSS class
   * that had been renamed hours earlier and so could not have come from the code
   * under test.
   *
   * Asking the OS for a free port and reading the answer out of the child's own
   * stderr makes attaching to someone else's app impossible rather than
   * unlikely.
   */
  const args =
    executable === undefined ? ['.', '--remote-debugging-port=0'] : ['--remote-debugging-port=0']

  const child = spawn(electron, args, {
    cwd: APP,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  })
  let output = ''
  let launchError
  child.once('error', (error) => {
    launchError = error
  })
  child.stdout.on('data', (d) => (output += d.toString()))
  child.stderr.on('data', (d) => (output += d.toString()))

  let socket
  let stopping
  const stop = (signal = 'SIGTERM') => {
    stopping ??= (async () => {
      try {
        socket?.close()
        if (child.exitCode === null && child.signalCode === null && launchError === undefined) {
          child.kill(signal)
          const deadline = Date.now() + 30_000
          while (
            child.exitCode === null &&
            child.signalCode === null &&
            launchError === undefined
          ) {
            if (Date.now() >= deadline) throw new Error('The app did not exit')
            await wait(100)
          }
        }
      } finally {
        await stopEngine(dataPath, electron)
      }
    })()
    return stopping
  }

  /** Waits for the child to say which port it bound, rather than assuming one. */
  const announcedPort = async () => {
    const until = Date.now() + DEBUGGER_TIMEOUT_MS
    while (Date.now() < until) {
      if (launchError !== undefined) throw launchError
      const found = readPort(output)
      if (found !== null) return found
      if (child.exitCode !== null || child.signalCode !== null) break
      await wait(100)
    }
    throw new Error('the app never announced a debugging port')
  }

  /*
   * A launch failure has to carry what the app said about it.
   *
   * `connect` can only report that no window ever appeared, which is the symptom
   * of everything from a missing native module to a syntax error in main. The
   * cause was already being captured here and thrown away — with a broken
   * bundle, "the app never opened a window" was the entire diagnosis.
   */
  // Declared without a seed: the try below assigns it before anything reads it,
  // and a `0` here would only read as a port that could be meaningful.
  let debugPort
  try {
    debugPort = await announcedPort()
    socket = await connect(debugPort)
  } catch (error) {
    await stop('SIGKILL')
    if (!keepData) rmSync(dataPath, { recursive: true, force: true })
    /*
     * Both ends, because the useful line is at whichever one you did not keep.
     * A native module that will not load prints its message first and twenty
     * stack frames after it, so a tail showed only frames; a late crash is the
     * other way round.
     */
    const lines = output.trim().split('\n')
    const said =
      lines.length <= 14
        ? lines.join('\n')
        : [
            ...lines.slice(0, 8),
            `  … ${String(lines.length - 14)} more lines …`,
            ...lines.slice(-6),
          ].join('\n')
    throw new Error(
      `${error.message}${said === '' ? ' (and said nothing)' : `\n\nthe app said:\n${said}`}`,
      { cause: error }
    )
  }
  const session = makeSession(socket)
  /*
   * Off unless asked for, and that is not caution — it breaks the app.
   *
   * `Runtime.enable` on this target makes Electron's sandboxed renderer bundle
   * fail to initialise in renderers created afterwards: `Cannot destructure
   * property 'preloadScripts' of 'binding.startupData' as it is null`, and the
   * window never mounts. The first pane survives and the second does not, which
   * reads exactly like a bug in whatever that second pane was rendering.
   *
   * So it is a debugging tool rather than a default: set CHORUS_E2E_CONSOLE=1
   * when a failure needs the renderer's own words, and accept that the run is
   * then only good for reading, not for measuring.
   */
  try {
    if (process.env.CHORUS_E2E_CONSOLE === '1') await session.send('Runtime.enable')
  } catch (error) {
    await stop('SIGKILL')
    if (!keepData) rmSync(dataPath, { recursive: true, force: true })
    throw error
  }

  return {
    dataPath,
    /**
     * The main process's pid, so a caller can find its descendants.
     *
     * Exposed for the memory gate: R7 and R11 are both defined as resident
     * memory *summed across every Chorus process* — shell, each workbench
     * `WebContents`, the REH and its forked extension hosts — and a renderer
     * heap sampled through CDP cannot see any of them. Only the process tree can.
     */
    pid: child.pid,
    /**
     * The port the child chose, so a caller can list and attach to its *other*
     * targets — a workbench surface is its own page and the harness's own socket
     * only ever addresses the shell.
     */
    debugPort,
    ...session,
    output: () => output,
    async quit() {
      await stop()
      if (!keepData) rmSync(dataPath, { recursive: true, force: true })
    },
    /** Quit without clearing the data, so the next launch can restore from it. */
    async stop() {
      await stop()
    },
  }
}

function mkdtemp() {
  const path = join(
    tmpdir(),
    `chorus-e2e-${String(Date.now())}-${String(Math.floor(Math.random() * 1e6))}`
  )
  mkdirSync(path, { recursive: true })
  return path
}

/**
 * The port the child actually bound, out of the line Chromium prints for it.
 *
 * `DevTools listening on ws://127.0.0.1:51423/devtools/browser/…` — the only
 * statement of the truth that exists, since with `--remote-debugging-port=0` the
 * number is the OS's choice and nobody else knows it.
 */
function readPort(text) {
  return /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text)?.[1] ?? null
}

async function connect(port) {
  for (let i = 0; i < 200; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`)
      const page = (await response.json()).find((t) => t.type === 'page')
      if (page !== undefined) {
        const socket = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
        return socket
      }
    } catch {
      // Not up yet.
    }
    await wait(300)
  }
  throw new Error('the app never opened a window')
}

function makeSession(socket) {
  let id = 0

  /*
   * Everything the renderer said, kept.
   *
   * Vite forwards a console message to the terminal without its stack, and an
   * exception thrown during render reaches neither — so a component that stops
   * committing looks, from out here, exactly like one that is merely slow. Two
   * debugging rounds were spent guessing at that difference. `Runtime.enable`
   * turns both into events on this socket, and `app.console()` hands them back.
   */
  const said = []
  socket.addEventListener('message', (message) => {
    const reply = JSON.parse(message.data)
    if (reply.method === 'Runtime.consoleAPICalled') {
      const text = (reply.params.args ?? [])
        .map((a) => a.value ?? a.description ?? a.unserializableValue ?? '')
        .join(' ')
      said.push(`[${reply.params.type}] ${text}`)
      return
    }
    if (reply.method === 'Runtime.exceptionThrown') {
      const d = reply.params.exceptionDetails ?? {}
      const frames = (d.stackTrace?.callFrames ?? [])
        .slice(0, 6)
        .map((f) => `    at ${f.functionName || '<anon>'} (${f.url}:${f.lineNumber})`)
        .join('\n')
      said.push(
        `[exception] ${d.exception?.description ?? d.text ?? 'unknown'}${frames === '' ? '' : `\n${frames}`}`
      )
    }
  })

  /**
   * One command down the debugger protocol, whatever it is.
   *
   * Running code in the page is only the commonest thing to ask for, not the
   * only one — anything the app cannot do to itself has to come through here.
   * The label is carried separately so a timeout still names the expression
   * that hung rather than the channel it hung on.
   */
  const send = (method, params = {}, label = method) =>
    new Promise((resolve, reject) => {
      const mine = ++id
      const onMessage = (message) => {
        const reply = JSON.parse(message.data)
        if (reply.id !== mine) return
        socket.removeEventListener('message', onMessage)
        if (reply.error !== undefined) {
          reject(new Error(`${method}: ${JSON.stringify(reply.error).slice(0, 300)}`))
          return
        }
        resolve(reply.result)
      }
      socket.addEventListener('message', onMessage)
      socket.send(JSON.stringify({ id: mine, method, params }))
      setTimeout(() => {
        reject(new Error(`timed out: ${label}`))
      }, 120_000)
    })

  const evaluate = async (expression) => {
    const result = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      expression.slice(0, 60)
    )
    if (result.exceptionDetails !== undefined) {
      throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300))
    }
    return result.result?.value
  }

  return {
    evaluate,
    send,
    /** Everything the renderer logged or threw, newest last. */
    console: () => [...said],
    /**
     * Pretends the window is another size, and puts it back with no arguments.
     *
     * The layout sheds a column and moves its rail below certain widths, and
     * those rules answer to the viewport rather than to anything the app can be
     * told. Chromium's own emulation changes the CSS viewport for real, so the
     * media queries fire exactly as they would on a smaller screen — which is
     * the difference between asserting the narrow layout and eyeballing it.
     */
    async viewport(width, height) {
      if (width === undefined) {
        await send('Emulation.clearDeviceMetricsOverride')
        return
      }
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      })
    },
    /**
     * Makes the window frontmost, and reports whether it took.
     *
     * Needed by anything that drives *focus* rather than clicks, and the reason
     * is not cosmetic. In a window Chromium does not consider focused,
     * `element.focus()` moves `document.activeElement` and fires no `focus`
     * event at all — so a handler that opens a preview on focus never runs — and
     * `setTimeout` is throttled to about a second, which is longer than most
     * dwell delays in this app. Both were reported as "never became true", which
     * names neither.
     *
     * A suite that launches this many Electron windows cannot promise any of
     * them is frontmost, so a spec that needs one has to ask.
     */
    async bringToFront() {
      /*
       * Asked again on every pass, not once and then waited on.
       *
       * A single request is enough when this window is the only one — which is
       * how it was written and how it passed, alone. In a full serial run the
       * previous spec's app is still quitting while this one launches, and the
       * window server can hand the activation to the process on its way out; the
       * request is then simply lost and no amount of polling recovers it. Six
       * seconds of re-asking covers that, and still fails rather than pretending
       * on a machine that genuinely will not focus the window.
       */
      for (let i = 0; i < 30; i++) {
        await send('Page.bringToFront')
        if ((await evaluate('document.hasFocus()')) === true) return true
        await wait(200)
      }
      return false
    },
    /**
     * Waits for something to become true in the page.
     *
     * Every check here is written this way rather than with a fixed sleep: a
     * sleep long enough to be reliable makes the suite slow, and a short one
     * makes it lie.
     */
    async until(expression, { timeout = 90_000, label = expression } = {}) {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        if ((await evaluate(expression)) === true) return
        await wait(200)
      }
      throw new Error(`never became true: ${label}`)
    },
    /**
     * A frame plus a moment, so React has rendered before anything is measured.
     *
     * With a deadline, because `requestAnimationFrame` does not fire in a window
     * the compositor considers occluded — and a suite that launches this many
     * Electron windows cannot promise any of them is frontmost. Waiting on a
     * frame that will never come turned into a two-minute timeout and a failure
     * in whichever spec happened to be running behind another window.
     */
    settle: () =>
      evaluate(`new Promise((resolve) => {
        const done = () => { resolve(true) }
        /*
         * Generous, because this path only runs when no frame is coming: the
         * window is occluded and nothing is painting, so there is no cheap
         * signal that layout has caught up. Resolving too early measures a
         * scroll that has not finished — which showed up as a pinned header
         * reported 9px from where it settles.
         */
        const deadline = setTimeout(done, 700)
        requestAnimationFrame(() => {
          clearTimeout(deadline)
          setTimeout(done, 40)
        })
      })`),
  }
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The build these tests are about to drive, actually being the current one.
 *
 * This used to assert only that `out/` existed, which is a different and much
 * weaker claim. `pnpm e2e` composes the build in ahead of the run so the suite
 * was never wrong — but anything calling this directly got a silent pass on a
 * stale bundle, and once did: a verification script reported two fixes still
 * broken while driving a build compiled before either existed, which nearly
 * sent someone debugging working code. A test that quietly exercises
 * yesterday's source is worse than no test, because it is believed.
 *
 * So the check is now about freshness, and it repairs rather than complains.
 * Rebuilding costs a few seconds and only happens when something actually
 * changed; being told to go and run a command is the same wait plus a
 * round trip.
 */
/**
 * The three things `electron-vite build` emits, checked separately.
 *
 * Together rather than as one `out/` tree, because they can fall out of step: a
 * build that wrote main and preload and did not write renderer left the newest
 * mtime under `out/` looking current while the bundle the window actually loads
 * was two hours old. The suite then drove that old renderer and passed, which is
 * the worst possible outcome — a spec reporting on code that is not under review.
 *
 * The self-perpetuating part is what makes it dangerous rather than merely
 * wrong: those fresh `out/main` mtimes made the *next* run skip building too, so
 * the staleness survived until someone built by hand. Ticket C-014.
 */
const ENVIRONMENTS = ['main', 'preload', 'renderer']

/**
 * Which React runtime `out/` was last built against.
 *
 * Recorded in a file rather than inferred, because the staleness check below
 * compares timestamps and a development build is *newer* than the source — so
 * without this a `build:dev` run would leave every later spec driving a
 * development bundle while believing it was production. The mode is not
 * something a timestamp can answer.
 */
const MODE_STAMP = join(APP, 'out', '.renderer-mode')

function builtMode() {
  try {
    return readFileSync(MODE_STAMP, 'utf8').trim()
  } catch {
    // No stamp means it predates this file, which means production.
    return 'production'
  }
}

/**
 * Build, and say which React the renderer should be built against.
 *
 * `development` is the one that double-invokes effects under `StrictMode`, and
 * it is the only way an automated run can see the second invocation at all —
 * see the note in `electron.vite.config.ts` for the bug that made this
 * necessary.
 */
export function ensureBuilt(mode = 'production') {
  execFileSync(
    'pnpm',
    ['exec', 'turbo', 'run', 'build', '--filter=@chorus/engine', '--filter=@chorus/drive'],
    {
      cwd: join(APP, '../..'),
      stdio: 'inherit',
    }
  )
  /*
   * The oldest environment decides, not the newest file anywhere under `out/`.
   * One stale output is a stale app however fresh the other two are.
   */
  const stamps = ENVIRONMENTS.map((name) => newest([join(APP, 'out', name)]))
  const built = stamps.includes(undefined) ? undefined : Math.min(...stamps)
  const source = newest([join(APP, 'src'), join(APP, '../../packages')], BUILT)

  // A fresh build in the *wrong* React is still the wrong app to test.
  const switching = builtMode() !== mode
  if (built !== undefined && source !== undefined && built >= source && !switching) return

  /*
   * Switching React runtimes wipes `out/` first, and this is not tidiness.
   *
   * Neither build cleans up after the other, so the two leave their chunks side
   * by side — and Monaco's worker is exactly the asset that goes wrong when they
   * mix. Measured: after a development build followed by a production one,
   * `changes-panel.mjs` failed four assertions three runs running — "the worker
   * computed a diff — +0 −0", a 5,000-line file laying out one line — and every
   * one came back green once `out/` was removed and rebuilt. It reads exactly
   * like a code regression, which is what makes it worth a line of code rather
   * than a line of documentation.
   */
  if (switching) rmSync(join(APP, 'out'), { recursive: true, force: true })

  execFileSync(
    'pnpm',
    ['--filter', '@chorus/desktop', 'run', mode === 'development' ? 'build:dev' : 'build'],
    {
      cwd: APP,
      stdio: 'inherit',
    }
  )
  writeFileSync(MODE_STAMP, mode)

  /*
   * Trust the build no further than its own output. `execFileSync` throwing is
   * not the only way to end up with a stale bundle, and this check is cheap
   * next to twenty-six Electron launches against the wrong code.
   */
  const after = ENVIRONMENTS.map((name) => newest([join(APP, 'out', name)]))
  const rebuilt = after.includes(undefined) ? undefined : Math.min(...after)
  if (rebuilt === undefined || (source !== undefined && rebuilt < source)) {
    const stale = ENVIRONMENTS.filter(
      (name, i) => after[i] === undefined || (source !== undefined && after[i] < source)
    )
    throw new Error(
      `the build left ${stale.join(' and ')} older than src — refusing to test a stale app (C-014)`
    )
  }
}

/**
 * Directories under a source root that hold output rather than source.
 *
 * A package's own `dist` is newer than the desktop bundle every time something
 * is compiled, so counting it would call the build stale on every run.
 */
const BUILT = new Set(['node_modules', 'dist', 'out', '.turbo'])

/** The most recent mtime under any of `roots`, or undefined if none exist. */
function newest(roots, skip = new Set()) {
  let latest
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue
      // Relative to the root, so a skip name cannot match part of the path
      // leading *to* the root — `out` is a source of truth when it is the root.
      // Split on both separators: this runs on Windows too, where the skip
      // check would otherwise never match and a stale build would be treated as
      // fresh — the one thing this function exists to decide.
      const inside = entry.parentPath.slice(root.length).split(/[\\/]/)
      if (inside.some((part) => skip.has(part))) continue
      const { mtimeMs } = statSync(join(entry.parentPath, entry.name))
      if (latest === undefined || mtimeMs > latest) latest = mtimeMs
    }
  }
  return latest
}
