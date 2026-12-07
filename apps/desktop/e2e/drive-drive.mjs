import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBuilt, launch, wait } from './harness.mjs'

const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  if (!ok) failures.push(label)
}
const step = (text) => {
  console.log(`\n── ${text}`)
}

const only = new Set((process.env.DRIVE_E2E_ONLY ?? 'ui,agents').split(','))

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const buildPdf = () => {
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    null,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  const text = 'BT /F1 18 Tf 20 100 Td (Drive e2e PDF) Tj ET'
  objects[3] = `<</Length ${String(text.length)}>>\nstream\n${text}\nendstream`
  let body = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<</Size ${String(objects.length + 1)}/Root 1 0 R>>\nstartxref\n${String(xref)}\n%%EOF\n`
  return Buffer.from(body, 'latin1').toString('base64')
}

const currentLinkHandler = () => {
  const found = spawnSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("CoreServices"); ObjC.castRefToObject($.LSCopyDefaultHandlerForURLScheme($("chorus"))).js',
    ],
    { encoding: 'utf8' }
  )
  return found.status === 0 ? found.stdout.trim() : ''
}

const capturedHandler = currentLinkHandler()
const originalHandler =
  capturedHandler === '' || capturedHandler === 'com.github.Electron'
    ? 'dev.chorus.desktop'
    : capturedHandler

const restoreLinkHandler = () => {
  const restored = spawnSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `ObjC.import("CoreServices"); $.LSSetDefaultHandlerForURLScheme($("chorus"), $(${JSON.stringify(originalHandler)}))`,
    ],
    { encoding: 'utf8' }
  )
  return restored.status === 0 && restored.stdout.trim() === '0'
}

const targets = async (app) => {
  const response = await fetch(`http://127.0.0.1:${String(app.debugPort)}/json/list`)
  return response.json()
}

const eventually = async (what, probe, timeout = 60_000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await probe()
    if (last !== undefined && last !== null && last !== false) return last
    await wait(250)
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`)
}

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
  const network = new Map()
  socket.addEventListener('message', (message) => {
    const event = JSON.parse(message.data)
    const entry = network.get(event.params?.requestId)
    if (event.method === 'Network.requestWillBeSent')
      network.set(event.params.requestId, { url: event.params.request.url, outcome: 'pending' })
    if (event.method === 'Network.responseReceived' && entry !== undefined)
      entry.outcome = `status ${String(event.params.response.status)}`
    if (event.method === 'Network.loadingFailed' && entry !== undefined)
      entry.outcome =
        event.params.blockedReason === 'csp' ? 'blocked by csp' : `failed ${event.params.errorText}`
  })
  const requests = () => [...network.values()]
  let id = 0
  const send = (method, params = {}) =>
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
        reject(new Error(`timed out: ${method}`))
      }, 120_000)
    })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`
      )
    }
    return result.result?.value
  }
  const call = (method, args) =>
    evaluate(
      `window.chorusDrive.call(${JSON.stringify(method)}, ${JSON.stringify(args)}).then((r) => r)`
    )
  const value = async (method, args) => {
    const result = await call(method, args)
    if (result?.ok !== true) throw new Error(`${method} failed: ${JSON.stringify(result)}`)
    return result.value
  }
  const until = (expression, label, timeout = 60_000) =>
    eventually(
      label,
      () => evaluate(`(() => { try { return ${expression} } catch { return false } })()`),
      timeout
    )
  const open = (path) =>
    evaluate(`(() => {
      window.history.pushState(null, '', ${JSON.stringify(path)})
      window.dispatchEvent(new PopStateEvent('popstate'))
      return true
    })()`)
  return { send, evaluate, call, value, until, open, requests, close: () => socket.close() }
}

const openDriveView = async (app) => {
  const pressed = await app.evaluate(`(() => {
    const button = document.querySelector('[data-rail-drive]')
    if (button === null) return false
    if (button.getAttribute('aria-pressed') !== 'true') button.click()
    return true
  })()`)
  if (!pressed) throw new Error('the rail has no Drive button')
  await app.until(`document.querySelector('.drive-stage') !== null`, {
    timeout: 20_000,
    label: 'the Drive stage mounted',
  })
  const target = await eventually(
    'the Drive view target',
    async () =>
      (await targets(app)).find(
        (candidate) => candidate.type === 'page' && candidate.url.startsWith('chorus-drive://app/')
      ),
    30_000
  )
  const drive = await attach(target)
  await drive.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await ready(drive)
  return drive
}

const ready = async (drive) => {
  await drive.until(
    `typeof window.chorusDrive === 'object' && document.getElementById('root')?.childElementCount > 0`,
    'the Drive app mounted'
  )
  await drive.evaluate(`(() => {
    if (window.__driveErrors === undefined) {
      window.__driveErrors = []
      window.addEventListener('error', (event) => window.__driveErrors.push(String(event.message)))
      window.addEventListener('unhandledrejection', (event) =>
        window.__driveErrors.push(String(event.reason?.message ?? event.reason))
      )
    }
    return true
  })()`)
}

const closeDriveView = (app) =>
  app.evaluate(`(() => {
    if (document.querySelector('[data-rail-drive]')?.getAttribute('aria-pressed') !== 'true') return true
    const back =
      document.querySelector('[data-workspace-tab]') ??
      document.querySelector('[data-rail-project]')
    back?.click()
    return back !== null
  })()`)

const PROJECT_ID = 'drive-e2e-project'
const base = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-drive-e2e-')))
const userData = join(base, 'data')
const projectRoot = join(base, 'project')
mkdirSync(userData, { recursive: true })
mkdirSync(projectRoot, { recursive: true })
writeFileSync(join(projectRoot, 'README.md'), '# drive e2e fixture\n')
const workbenchCache = join(homedir(), 'code', 'chorus', '.workbench-cache')
const env = existsSync(workbenchCache) ? { CHORUS_WORKBENCH_CACHE: workbenchCache } : {}

const sql = (statement) => {
  const result = spawnSync('sqlite3', ['-json', join(userData, 'chorus.v2.db'), statement], {
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`sqlite3: ${result.stderr}`)
  return result.stdout.trim() === '' ? [] : JSON.parse(result.stdout)
}

const seedProject = () => {
  const columns = sql('pragma table_info(projects)')
  const values = {
    id: PROJECT_ID,
    name: 'drive-e2e',
    root: projectRoot,
    canonical_root: projectRoot,
    canonical_key: projectRoot.toLowerCase(),
    created_at: Date.now(),
    updated_at: Date.now(),
    last_opened_at: Date.now(),
  }
  const required = columns
    .filter((column) => column.notnull === 1 && column.dflt_value === null)
    .map((column) => column.name)
  const missing = required.filter((name) => values[name] === undefined)
  if (missing.length > 0) throw new Error(`no seed value for: ${missing.join(', ')}`)
  const names = Object.keys(values).filter((name) => columns.some((c) => c.name === name))
  const literals = names.map((name) =>
    typeof values[name] === 'number' ? String(values[name]) : `'${values[name]}'`
  )
  sql(`insert into projects (${names.join(', ')}) values (${literals.join(', ')})`)
}

const start = async () => {
  const launched = await launch({ userData, keepData: true, env })
  await launched.until(`document.querySelector('[data-rail-project="${PROJECT_ID}"]') !== null`, {
    timeout: 120_000,
    label: 'the seeded project is on the rail',
  })
  return launched
}

const page = async (app, body) =>
  JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await (async () => { ${body} })()))()`)
  )

const openRoom = async (app) => {
  await page(
    app,
    `document.querySelector('[data-rail-project="${PROJECT_ID}"]').click(); return true`
  )
  const composed = await eventually(
    'a composer',
    () => page(app, `return document.querySelector('textarea[role="combobox"]') !== null`),
    20_000
  ).catch(() => false)
  if (composed === false) {
    await page(
      app,
      `await window.chorus.beginConversation({ projectId: '${PROJECT_ID}' }); return true`
    )
  }
  const rooms = await eventually(
    'a live room',
    async () => {
      const open = await page(
        app,
        `const answer = await window.chorus.readActiveSessions()
         const list = Array.isArray(answer) ? answer : (answer.sessions ?? [])
         return list.map((room) => room.conversationId)`
      )
      return open.length > 0 ? open : false
    },
    90_000
  )
  return rooms[0]
}

const message = (app, conversationId, text) =>
  page(
    app,
    `await window.chorus.sendMessage({ conversationId: ${JSON.stringify(conversationId)}, text: ${JSON.stringify(text)} }); return true`
  )

const EDITORS = {
  word: '.ProseMirror',
  md: '.monaco-editor',
  json: '.monaco-editor',
  excel: '[class*="univer"]',
  csv: '[class*="univer"]',
  diagram: '.excalidraw',
  notebook: '[aria-label="New tab"]',
}

const NOTEBOOK_EDITOR = '.ProseMirror'

ensureBuilt()

let app
let drive
const ids = {}

try {
  step('A project exists, so the workspace shows its rail')
  app = await launch({ userData, keepData: true, env })
  await app.until(`typeof window.chorus === 'object'`, { timeout: 120_000 })
  await eventually(
    'the engine created its tables',
    () =>
      existsSync(join(userData, 'chorus.v2.db')) && sql('pragma table_info(projects)').length > 0,
    60_000
  )
  await app.stop()
  await wait(1_000)
  seedProject()
  app = await start()

  if (only.has('ui')) {
    step('Drive opens from its rail button, above Add Project')
    check(
      'AC1 the Drive button sits in the rail directly above Add Project, and no strip has a Drive tab',
      await app.evaluate(`(() => {
        const button = document.querySelector('[data-rail-drive]')
        const next = button?.closest('li')?.nextElementSibling
        return next != null && next.querySelector('[data-rail-add-project]') !== null && document.querySelector('[data-drive-tab]') === null
      })()`)
    )
    drive = await openDriveView(app)
    await drive.send('Network.enable')
    await drive.send('Page.reload')
    await wait(500)
    await ready(drive)
    check(
      'AC1 the Drive view loads at chorus-drive://app',
      (await drive.evaluate('location.href')).startsWith('chorus-drive://app/')
    )

    step('Every editable kind is created, opened and mounts its editor')
    const listing = await drive.value('listChildren', { folderId: 'root' })
    check('AC2 the drive starts empty', listing.files.length === 0 && listing.folders.length === 0)
    for (const kind of Object.keys(EDITORS)) {
      const file = await drive.value('createEditableFile', {
        folderId: null,
        name: `e2e-${kind}`,
        kind,
      })
      ids[kind] = file.id
      await drive.open(`/drive/${file.id}`)
      const extra =
        kind === 'notebook'
          ? ` && document.querySelector(${JSON.stringify(NOTEBOOK_EDITOR)}) !== null`
          : ''
      try {
        await drive.until(
          `document.querySelector(${JSON.stringify(EDITORS[kind])}) !== null && document.body.innerText.includes(${JSON.stringify(file.name)})${extra}`,
          `the ${kind} editor mounted`,
          45_000
        )
        check(`AC2 ${kind} opens in its editor`, true, file.name)
      } catch (error) {
        check(`AC2 ${kind} opens in its editor`, false, error.message)
      }
    }
    const errorsAfterOpen = await drive.evaluate('window.__driveErrors')
    check(
      'AC2 no page errors while opening every editor',
      errorsAfterOpen.length === 0,
      JSON.stringify(errorsAfterOpen).slice(0, 400)
    )

    step('Typing autosaves through the engine')
    await drive.open(`/drive/${ids.word}`)
    await drive.until(`document.querySelector('.ProseMirror') !== null`, 'the document editor')
    await drive.evaluate(
      `(() => { document.querySelector('.ProseMirror').focus(); return true })()`
    )
    await drive.send('Input.insertText', { text: 'Typed by the drive driver' })
    try {
      await eventually(
        'the document autosaved',
        async () =>
          JSON.stringify((await drive.value('getFile', { id: ids.word })).inlineContent).includes(
            'Typed by the drive driver'
          ),
        20_000
      )
      check('AC2 a document edit autosaves', true)
    } catch (error) {
      check('AC2 a document edit autosaves', false, error.message)
    }
    await app.bringToFront()
    await drive.open(`/drive/${ids.md}`)
    await drive.until(
      `(() => { const box = document.querySelector('.monaco-editor .view-lines')?.getBoundingClientRect(); return box !== undefined && box.width > 100 && box.height > 10 })()`,
      'the md editor laid out'
    )
    let focused = false
    for (let attempt = 0; attempt < 5 && !focused; attempt++) {
      const caret = await drive.evaluate(`(() => {
        const box = document.querySelector('.monaco-editor .view-lines').getBoundingClientRect()
        return { x: Math.round(box.left + 20), y: Math.round(box.top + 8) }
      })()`)
      for (const type of ['mousePressed', 'mouseReleased'])
        await drive.send('Input.dispatchMouseEvent', {
          type,
          ...caret,
          button: 'left',
          clickCount: 1,
        })
      focused = await drive
        .until(
          `document.activeElement?.closest('.monaco-editor') !== null && document.activeElement?.closest('.monaco-editor') !== undefined`,
          'Monaco took focus',
          2_000
        )
        .then(() => true)
        .catch(() => false)
    }
    check('AC2 the md editor accepts focus', focused)
    await drive.send('Input.insertText', { text: '# Typed markdown' })
    try {
      await drive.until(
        `(document.querySelector('.monaco-editor .view-lines')?.innerText ?? '').replace(/\u00a0/g, ' ').includes('# Typed markdown')`,
        'the typed text reached Monaco',
        5_000
      )
      check('AC2 typing reaches the md editor', true)
    } catch (error) {
      check('AC2 typing reaches the md editor', false, error.message)
    }
    try {
      await eventually(
        'the markdown autosaved',
        async () =>
          String((await drive.value('getFile', { id: ids.md })).inlineContent).includes(
            '# Typed markdown'
          ),
        20_000
      )
      check('AC2 a markdown edit autosaves', true)
    } catch (error) {
      check('AC2 a markdown edit autosaves', false, error.message)
    }

    step('Uploads are stored, served sandboxed and shown')
    const upload = (name, mimeType, base64) =>
      drive.evaluate(`(async () => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0))
        const staged = await window.chorusDrive.stage(bytes)
        return window.chorusDrive.call('finalizeUpload', {
          folderId: null,
          name: ${JSON.stringify(name)},
          mimeType: ${JSON.stringify(mimeType)},
          staged,
        })
      })()`)
    const pdf = await upload('e2e.pdf', 'application/pdf', buildPdf())
    const png = await upload('e2e.png', 'image/png', PNG)
    const txt = await upload(
      'e2e.txt',
      'text/plain',
      Buffer.from('hello from a text file').toString('base64')
    )
    check(
      'AC3 three uploads finalize',
      pdf.ok && png.ok && txt.ok,
      JSON.stringify([pdf, png, txt]).slice(0, 300)
    )
    ids.pdf = pdf.value?.id
    ids.png = png.value?.id
    ids.txt = txt.value?.id
    const served = await drive.evaluate(`(async () => {
      const response = await fetch('chorus-drive://app/files/${ids.png}/content')
      const bytes = (await response.arrayBuffer()).byteLength
      return {
        status: response.status,
        csp: response.headers.get('content-security-policy'),
        sniff: response.headers.get('x-content-type-options'),
        type: response.headers.get('content-type'),
        bytes,
      }
    })()`)
    check(
      'AC3/AC10 file content is served sandboxed with its type',
      served.status === 200 &&
        served.csp === 'sandbox' &&
        served.sniff === 'nosniff' &&
        served.type === 'image/png' &&
        served.bytes > 0,
      JSON.stringify(served)
    )
    const ranged = await drive.evaluate(`(async () => {
      const response = await fetch('chorus-drive://app/files/${ids.pdf}/content', { headers: { range: 'bytes=0-7' } })
      return { status: response.status, text: await response.text() }
    })()`)
    check(
      'AC3 byte ranges are honoured',
      ranged.status === 206 && ranged.text === '%PDF-1.4',
      JSON.stringify(ranged)
    )
    await drive.open(`/drive/${ids.pdf}`)
    try {
      await drive.until(
        `[...document.querySelectorAll('canvas')].some((canvas) => {
          if (canvas.width === 0 || canvas.height === 0) return false
          const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
          if (pixels === undefined) return false
          for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0 && pixels[i] < 128) return true
          return false
        })`,
        'the PDF painted dark text pixels',
        45_000
      )
      check('AC3 the PDF renders its text', true)
    } catch (error) {
      check('AC3 the PDF renders', false, error.message)
    }
    await drive.open(`/drive/${ids.png}`)
    try {
      await drive.until(
        `[...document.querySelectorAll('img')].some((img) => img.src.includes('${ids.png}') && img.complete && img.naturalWidth > 0)`,
        'the image rendered'
      )
      check('AC3 the image renders', true)
    } catch (error) {
      check('AC3 the image renders', false, error.message)
    }
    await drive.open(`/drive/${ids.txt}`)
    try {
      await drive.until(
        `document.body.innerText.includes('hello from a text file')`,
        'the text shows'
      )
      check('AC3 the text file shows', true)
    } catch (error) {
      check('AC3 the text file shows', false, error.message)
    }

    step('File operations through the engine')
    const dup1 = await drive.value('createEditableFile', {
      folderId: null,
      name: 'dup',
      kind: 'md',
    })
    const dup2 = await drive.value('createEditableFile', {
      folderId: null,
      name: 'dup',
      kind: 'md',
    })
    check(
      'AC4 names stay unique',
      dup1.name === 'dup.md' && dup2.name === 'dup (1).md',
      `${dup1.name}, ${dup2.name}`
    )
    const outer = await drive.value('createFolder', { parentId: null, name: 'Outer' })
    const inner = await drive.value('createFolder', { parentId: outer.id, name: 'Inner' })
    const cycle = await drive.call('updateFolder', { id: outer.id, patch: { parentId: inner.id } })
    check(
      'AC4 a folder cannot move into its own child',
      cycle.ok === false && cycle.code === 'cycle',
      JSON.stringify(cycle)
    )
    const renamed = await drive.value('updateFile', { id: dup2.id, patch: { name: 'renamed.md' } })
    const moved = await drive.value('moveFile', { id: dup2.id, folderId: inner.id })
    check('AC4 rename and move', renamed.name === 'renamed.md' && moved.folderId === inner.id)
    const trashed = await drive.value('deleteFolder', { id: outer.id })
    const trash = await drive.value('listTrash', {})
    check(
      'AC4 trashing a folder takes its contents',
      trashed.deletedFolders === 2 &&
        trashed.deletedFiles === 1 &&
        trash.files.some((f) => f.id === dup2.id),
      JSON.stringify(trashed)
    )
    const restored = await drive.value('restoreFolder', { id: outer.id })
    check(
      'AC4 restoring brings them back',
      restored.restoredFolders === 2 && restored.restoredFiles === 1,
      JSON.stringify(restored)
    )
    await drive.value('deleteFile', { id: dup1.id })
    const purged = await drive.value('purgeFile', { id: dup1.id })
    check(
      'AC4 purge removes a trashed file',
      purged === true && (await drive.value('getFile', { id: dup1.id })) === null
    )

    step('Search, recent and stats')
    const found = await drive.value('search', { q: 'typed by the drive driver' })
    check(
      'AC5 search finds document content',
      found.files.some((f) => f.id === ids.word),
      JSON.stringify(found).slice(0, 200)
    )
    const byName = await drive.value('search', { q: 'e2e-diagram' })
    check(
      'AC5 search finds names',
      byName.files.some((f) => f.id === ids.diagram)
    )
    const recent = await drive.value('recentFiles', { limit: 5 })
    const stats = await drive.value('getDriveStats', {})
    check(
      'AC5 recent and stats answer',
      recent.length === 5 && stats.totalFiles === 11 && stats.totalFolders === 2,
      JSON.stringify(stats)
    )

    step('Nothing leaves the machine')
    const handDrawn = await drive.value('createEditableFile', {
      folderId: null,
      name: 'e2e-text',
      kind: 'diagram',
    })
    await drive.value('updateFile', {
      id: handDrawn.id,
      patch: {
        inlineContent: {
          type: 'excalidraw',
          version: 2,
          source: 'drive-e2e',
          elements: [
            {
              id: 'text-1',
              type: 'text',
              x: 100,
              y: 100,
              width: 200,
              height: 25,
              angle: 0,
              strokeColor: '#1e1e1e',
              backgroundColor: 'transparent',
              fillStyle: 'solid',
              strokeWidth: 2,
              strokeStyle: 'solid',
              roughness: 1,
              opacity: 100,
              groupIds: [],
              frameId: null,
              index: 'a0',
              roundness: null,
              seed: 1,
              version: 1,
              versionNonce: 1,
              isDeleted: false,
              boundElements: null,
              updated: 1,
              link: null,
              locked: false,
              text: 'Hand drawn',
              fontSize: 20,
              fontFamily: 5,
              textAlign: 'left',
              verticalAlign: 'top',
              containerId: null,
              originalText: 'Hand drawn',
              autoResize: true,
              lineHeight: 1.25,
            },
          ],
          appState: { viewBackgroundColor: '#ffffff' },
          files: {},
        },
      },
    })
    await drive.open(`/drive/${handDrawn.id}`)
    try {
      await drive.until(
        `document.fonts.check('20px Excalifont') && [...document.fonts].some((face) => face.family === 'Excalifont' && face.status === 'loaded')`,
        'the hand-drawn font loaded',
        30_000
      )
      check('AC6 diagram text loads its bundled font', true)
    } catch (error) {
      check('AC6 diagram text loads its bundled font', false, error.message)
    }
    const all = drive.requests()
    const remote = all.filter((request) => !/^(chorus-drive|data|blob|devtools):/.test(request.url))
    const left = remote.filter((request) => request.outcome !== 'blocked by csp')
    const localFont = all.find(
      (request) =>
        request.url.startsWith('chorus-drive://app/excalidraw-assets/fonts/') &&
        request.outcome === 'status 200'
    )
    check('AC6 no request leaves the machine', left.length === 0, JSON.stringify(left.slice(0, 10)))
    check('AC6 the font came from the bundle', localFont !== undefined, localFont?.url)
    check(
      'AC6 startup requests were observed on one session',
      all.length > 0,
      `${String(all.length)} requests, ${String(remote.length - left.length)} remote ones blocked by CSP before sending`
    )

    step('The page is fenced in')
    const before = await drive.evaluate('location.href')
    await drive.evaluate(
      `(() => { try { location.assign('file:///etc/hosts') } catch {} return true })()`
    )
    await wait(1_000)
    const after = await drive.evaluate('location.href')
    check(
      'AC10 navigating away is refused',
      after.startsWith('chorus-drive://app/'),
      `${before} → ${after}`
    )
    const popup = await drive.evaluate(`window.open('chorus-drive://app/elsewhere') === null`)
    check('AC10 popups are refused', popup === true)
    const shellHasNoBridge = await app.evaluate(`typeof window.chorusDrive === 'undefined'`)
    check('AC10 the shell has no Drive bridge', shellHasNoBridge === true)
    const shellCall = await app.evaluate(`window.chorus.setDriveGeometry !== undefined`)
    check('AC1 the shell exposes only Drive geometry', shellCall === true)

    step('Leaving Drive through a project, and coming back through its tab')
    await closeDriveView(app)
    await app.until(`document.querySelector('.drive-stage') === null`, {
      timeout: 10_000,
      label: 'the Drive stage unmounted',
    })
    check('AC1 a project brings you back from Drive', true)
    drive.close()
    drive = await openDriveView(app)
    check(
      'AC1 Drive reopens',
      (await drive.evaluate('location.href')).startsWith('chorus-drive://app/')
    )

    step('Content survives a restart')
    drive.close()
    drive = undefined
    await app.stop()
    app = await start()
    drive = await openDriveView(app)
    const word = await drive.value('getFile', { id: ids.word })
    const md = await drive.value('getFile', { id: ids.md })
    check(
      'AC2 edits are there after a restart',
      JSON.stringify(word.inlineContent).includes('Typed by the drive driver') &&
        String(md.inlineContent).includes('# Typed markdown'),
      JSON.stringify({
        word: JSON.stringify(word.inlineContent).slice(0, 120),
        md: md.inlineContent,
      })
    )
  }

  if (only.has('agents')) {
    step('Agents write through chorus_drive, and the open view follows')
    await app.bringToFront()
    if (drive === undefined) drive = await openDriveView(app)
    const target = await drive.value('createEditableFile', {
      folderId: null,
      name: 'agent-target',
      kind: 'md',
    })
    const jsonTarget = await drive.value('createEditableFile', {
      folderId: null,
      name: 'codex-target',
      kind: 'json',
    })
    await closeDriveView(app)
    const room = await openRoom(app)
    drive.close()
    drive = await openDriveView(app)
    await drive.open(`/drive/${target.id}`)
    await drive.until(
      `document.querySelector('.monaco-editor .view-lines') !== null`,
      'the agent target is open'
    )
    const sentClaude = await message(
      app,
      room,
      `@claude Use only your chorus_drive tools for this, no shell and no file tools. Call read_file on the Drive file with id ${target.id} to get its contentRevision, then call write_file on that id with content exactly "# Written by Claude" and that contentRevision. Then reply with exactly: done`
    )
    check('AC7 a message reached Claude', sentClaude === true)
    try {
      await eventually(
        'Claude wrote the file',
        async () =>
          (await drive.value('getFile', { id: target.id })).inlineContent === '# Written by Claude',
        300_000
      )
      check('AC7 Claude wrote through chorus_drive', true)
    } catch (error) {
      check('AC7 Claude wrote through chorus_drive', false, error.message)
    }
    try {
      await drive.until(
        `(document.querySelector('.monaco-editor .view-lines')?.innerText ?? '').replace(/\u00a0/g, ' ').includes('Written by Claude')`,
        'the already-open editor shows the agent write',
        30_000
      )
      check('AC7 the already-open editor follows the agent write', true)
    } catch (error) {
      check('AC7 the already-open editor follows the agent write', false, error.message)
    }
    const versions = await drive.value('listFileVersions', { id: target.id })
    check(
      'AC8 the agent write kept the replaced content',
      versions.length >= 1 &&
        versions.every((version) => version.writtenBy === 'agent' && version.agentId !== null),
      JSON.stringify(versions).slice(0, 300)
    )
    const restoredVersion = await drive.call('restoreFileVersion', {
      id: target.id,
      contentRevision:
        versions.find((version) => version.contentRevision === 1)?.contentRevision ?? 1,
      ifMatchContentRevision: (await drive.value('getFile', { id: target.id })).contentRevision,
    })
    check(
      'AC8 restoring the kept version brings the old content back',
      restoredVersion.ok === true && restoredVersion.value.inlineContent === '',
      JSON.stringify(restoredVersion).slice(0, 300)
    )

    const sentCodex = await message(
      app,
      room,
      `@codex Use only your chorus_drive tools for this, no shell and no file tools. Call read_file on the Drive file with id ${jsonTarget.id} to get its contentRevision, then call write_file on that id with content {"by":"codex"} as a JSON object and that contentRevision. Then reply with exactly: done`
    )
    check('AC7 a message reached Codex', sentCodex === true)
    try {
      await eventually(
        'Codex wrote the file',
        async () => {
          const file = await drive.value('getFile', { id: jsonTarget.id })
          return JSON.stringify(file.inlineContent) === '{"by":"codex"}'
        },
        300_000
      )
      check('AC7 Codex wrote through chorus_drive', true)
    } catch (error) {
      check('AC7 Codex wrote through chorus_drive', false, error.message)
    }
  }
} catch (error) {
  failures.push(error.message)
  console.log(`\nSTOPPED: ${error.message}`)
  if (app !== undefined) {
    const log = join(tmpdir(), 'drive-drive.output.log')
    appendFileSync(log, app.output())
    console.log(`app output: ${log}`)
  }
} finally {
  try {
    drive?.close()
    if (app !== undefined) await app.stop().catch(() => undefined)
    if (process.env.DRIVE_E2E_KEEP !== '1') rmSync(base, { recursive: true, force: true })
    else console.log(`kept data: ${base}`)
  } catch (error) {
    failures.push(`cleanup: ${error.message}`)
  } finally {
    if (!restoreLinkHandler()) failures.push('the chorus:// handler was not restored')
    if (currentLinkHandler() !== originalHandler)
      failures.push(`the chorus:// handler is ${currentLinkHandler()}, not ${originalHandler}`)
  }
}

console.log(`\n${failures.length === 0 ? 'ALL HELD' : `${String(failures.length)} FAILED`}`)
for (const failure of failures) console.log(`  - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
