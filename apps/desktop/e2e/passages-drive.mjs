import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBuilt, launch, wait } from './harness.mjs'

const start = Date.now()
const tag = randomUUID().slice(0, 8)
const marker = 'LANTERNQUARTZ'
const failures = []
let app
let evidence
let db
let fixtureIds = []

function check(label, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} — ${detail}`)
  if (!ok) {
    failures.push(label)
    throw new Error(label)
  }
}

function seed() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-passages-')))
  const data = join(base, 'data')
  mkdirSync(data)
  const source = join(homedir(), 'Library/Application Support/@chorus/desktop-dev/chorus.v2.db')
  const files = [source, `${source}-wal`]
  const stamp = (path) => {
    const stat = statSync(path, { throwIfNoEntry: false })
    return stat === undefined ? null : `${stat.ino}/${stat.size}/${stat.mtimeMs}`
  }
  const before = files.map(stamp)
  if (before[0] === null) throw new Error('The dev database is missing')
  copyFileSync(source, join(data, 'chorus.v2.db'))
  if (before[1] !== null) copyFileSync(files[1], join(data, 'chorus.v2.db-wal'))
  if (files.some((file, i) => stamp(file) !== before[i])) {
    throw new Error('The dev database changed during the snapshot')
  }
  const fixtures = ['Origin', 'Archive'].map((role, index) => {
    const name = `Passage ${role} ${tag}`
    const id = randomUUID()
    const folder = join(base, name)
    mkdirSync(folder)
    const now = Date.now()
    execFileSync('sqlite3', [
      join(data, 'chorus.v2.db'),
      `INSERT INTO projects (id, name, root, canonical_root, canonical_key,
        created_at, last_opened_at, sort_order, agent_ids)
       VALUES (${lit(id)}, ${lit(name)}, ${lit(folder)}, ${lit(folder)},
        ${lit(folder.toLowerCase())}, ${now}, ${now}, ${index}, '["claude","codex"]')`,
    ])
    return { id }
  })
  const [origin, archive] = fixtures
  writeFileSync(
    join(data, 'open-projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ projectId: origin.id, conversations: [] }],
      workspace: null,
    })
  )
  return { base, data, origin, archive }
}

const lit = (s) => `'${String(s).replaceAll("'", "''")}'`
const pane = (id) => `[data-conversation="${id}"]`
const tab = (id) => `[data-tab-id="${id}"]`
const row = (id, event) => `${pane(id)} .entry[data-event-id="${event}"]`
const page = (fn, ...args) => app.evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`)
const present = (s) => page((sel) => globalThis.document.querySelector(sel) !== null, s)
const textOf = (s) => page((sel) => globalThis.document.querySelector(sel)?.textContent.trim(), s)

function query(sql) {
  const text = execFileSync('sqlite3', ['-readonly', '-json', '-cmd', '.timeout 3000', db, sql], {
    encoding: 'utf8',
  }).trim()
  return text ? JSON.parse(text) : []
}
const cursor = () => query('SELECT coalesce(max(seq),0) AS seq FROM events')[0].seq

async function until(label, read, timeout = 60_000, interval = 350) {
  const deadline = Date.now() + timeout
  do {
    const result = await read()
    if (result) return result
    await wait(interval)
  } while (Date.now() < deadline)
  throw new Error(`Timed out after ${timeout / 1000}s waiting for ${label}`)
}
const see = (s) => until(s, () => present(s))

function click(selector, exactText = null) {
  return until(exactText ?? selector, () =>
    page(
      (s, text) => {
        const el = [...globalThis.document.querySelectorAll(s)].find(
          (item) =>
            !item.matches(':disabled') &&
            item.getClientRects().length > 0 &&
            (text === null || item.textContent.trim() === text)
        )
        if (!el) return false
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        el.click()
        return true
      },
      selector,
      exactText
    )
  )
}

async function fill(selector, value) {
  await see(selector)
  await page((s) => {
    const field = globalThis.document.querySelector(s)
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    field.focus()
    field.select()
  }, selector)
  await app.send('Input.insertText', { text: value })
  await until('the typed text', () =>
    page((s, v) => globalThis.document.querySelector(s)?.value === v, selector, value)
  )
}

async function press(name) {
  const key = { key: name, code: name, windowsVirtualKeyCode: name === 'Enter' ? 13 : 40 }
  await app.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
  await app.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}

async function openHistory(id, expectedOpen) {
  await click('button[aria-label="Past conversations"]')
  const choice = `[data-history-conversation="${id}"]`
  await see(choice)
  const open = await page(
    (s) => globalThis.document.querySelector(s).dataset.open === 'true',
    choice
  )
  check(
    'History shows the expected chat state',
    open === expectedOpen,
    `${id} ${open ? 'open' : 'closed'}`
  )
  await click(choice)
  await see(`${pane(id)} textarea`)
  await until('history to close', async () => !(await present(choice)))
}

const chatTitle = (id) => query(`SELECT title FROM conversations WHERE id=${lit(id)}`)[0].title
const ready = (id) => see(`${pane(id)} form.composer button[aria-busy="false"]`)

async function newChat(project) {
  const tile = `[data-rail-project="${project.id}"]`
  await see(tile)
  if (
    !(await page(
      (s) => globalThis.document.querySelector(s).getAttribute('aria-current') === 'true',
      tile
    ))
  ) {
    await click(tile)
  }
  const add = `[role="tabpanel"][id$="-${project.id}"] .conversation-dock-add`
  await see(add)
  const since = cursor()
  await click(add)
  const id = await until('the new chat in the chosen project', async () => {
    const created = query(`SELECT c.id FROM conversations c JOIN events e ON e.conversation_id=c.id
      WHERE c.project_id=${lit(project.id)} AND e.type='conversation.created'
      AND e.seq>${since} ORDER BY e.seq DESC`)
    for (const item of created) if (await present(`${pane(item.id)} textarea`)) return item.id
    return null
  })
  await ready(id)
  return id
}

const closed = (id) =>
  page(
    async (wanted) =>
      (await globalThis.window.chorus.listConversations()).conversations.find(
        (c) => c.conversationId === wanted
      )?.open === false,
    id
  )

async function sendLine(id, text) {
  const form = `${pane(id)} form.composer`
  await click(`${form} button[aria-pressed]`, 'Chat')
  await fill(`${form} textarea`, text)
  const since = cursor()
  await click(`${form} button[type="submit"]`)
  return until(
    'the typed user message',
    () =>
      query(`SELECT id,seq,payload FROM events WHERE conversation_id=${lit(id)}
      AND type='user.message' AND seq>${since} ORDER BY seq LIMIT 1`)[0]
  )
}

function replyTo(id, message) {
  return until(
    'the completed Claude reply',
    () => {
      const result = query(`SELECT id,json_extract(payload,'$.text') AS text FROM events
      WHERE conversation_id=${lit(id)} AND type='agent.message.completed' AND actor='claude'
      AND seq>${message.seq} AND trim(json_extract(payload,'$.text'))<>'' ORDER BY seq DESC LIMIT 1`)[0]
      if (result) return result
      const failure = query(`SELECT json_extract(payload,'$.phase') AS phase FROM events
      WHERE conversation_id=${lit(id)} AND type='reply.status' AND json_extract(payload,'$.sourceId')=${lit(message.id)}
      AND json_extract(payload,'$.phase') IN ('cancelled','error') LIMIT 1`)[0]
      if (failure) throw new Error(`Claude turn ${message.id} ended with ${failure.phase}`)
      return null
    },
    180_000,
    800
  )
}

async function selectMarker(selector) {
  return until('the marker in B’s rendered reply', () =>
    page(
      (s, text) => {
        const entry = globalThis.document.querySelector(s)
        if (!entry) return null
        const walker = globalThis.document.createTreeWalker(entry, globalThis.NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          const at = node.textContent.indexOf(text)
          if (at < 0 || node.parentElement.closest('button')) continue
          entry.scrollIntoView({ block: 'center', inline: 'nearest' })
          const range = globalThis.document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + text.length)
          const selection = globalThis.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          entry.dispatchEvent(new globalThis.MouseEvent('mouseup', { bubbles: true }))
          return selection.toString()
        }
        return null
      },
      selector,
      marker
    )
  )
}

async function screenshotQuote(selector) {
  const clip = await page((s) => {
    const el = globalThis.document.querySelector(s)
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    const x = Math.max(0, Math.ceil(r.left))
    const y = Math.max(0, Math.ceil(r.top))
    const width = Math.min(globalThis.innerWidth, Math.floor(r.right)) - x
    const height = Math.min(globalThis.innerHeight, Math.floor(r.bottom)) - y
    return width > 0 && height > 0
      ? { x: x + globalThis.scrollX, y: y + globalThis.scrollY, width, height, scale: 1 }
      : null
  }, selector)
  if (!clip) return
  const png = await app.send('Page.captureScreenshot', { format: 'png', clip })
  const path = join(evidence, 'sent-passage.png')
  writeFileSync(path, Buffer.from(png.data, 'base64'))
  console.log(`SCREENSHOT  ${path}`)
}

async function run() {
  ensureBuilt('development')
  const { base, data, origin, archive } = seed()
  fixtureIds = [origin.id, archive.id]
  evidence = base
  db = join(data, 'chorus.v2.db')
  app = await launch({ userData: data })
  await app.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await app.until(`typeof globalThis.window.chorus?.getAppInfo === 'function'`, { timeout: 90_000 })
  const capability = await page(
    async () => (await globalThis.window.chorus.getAppInfo()).capabilities.passages
  )
  check('The engine advertises passages', capability === true, `passages=${capability}`)

  const a = await newChat(origin)
  const c = await newChat(origin)
  const d = await newChat(archive)
  const originName = `Passage Origin ${tag}`
  const cTitle = chatTitle(c)
  const end = `${tab(c)} .conversation-dock-tab-close`
  if (!(await present(end))) {
    await newChat(archive)
    await openHistory(c, true)
  }
  await click(end)
  await until('the archive destination to close', async () => {
    const confirm = '[role="dialog"][aria-label="End this conversation?"] .confirm-go'
    if (await present(confirm)) await click(confirm)
    return closed(c)
  })
  const closedAt = cursor()
  check(
    'The closed destination starts closed, in the same project',
    true,
    `C=${c}, project=${origin.id}, other project's open chat D=${d}`
  )
  await openHistory(a, true)

  const first = await sendLine(
    a,
    '@claude Reply only "MAPLEVAULT ready." Use no tools and change no files.'
  )
  const source = await replyTo(a, first)
  const aRow = row(a, source.id)
  await see(`${aRow} [data-entry-action="forward"]`)
  const controls = await page(
    (s) =>
      [...globalThis.document.querySelectorAll(`${s} .entry-action`)].map((el) =>
        el.textContent.trim()
      ),
    aRow
  )
  check(
    'A shows a real reply and the passage action',
    source.text.includes('MAPLEVAULT') && controls.includes('Send to…'),
    `A=${a}, reply=${source.id}, "${source.text.slice(0, 90)}"`
  )
  const aTitle = chatTitle(a)
  const beforeForward = cursor()
  await click(`${aRow} [data-entry-action="forward"]`)
  const b = await until(
    'a forward from A’s exact reply',
    () =>
      query(`SELECT conversation_id AS id FROM events WHERE type='conversation.created' AND seq>${beforeForward}
      AND json_extract(payload,'$.continuedFrom')=${lit(a)}
      AND json_extract(payload,'$.forward.sourceEventIds[0]')=${lit(source.id)} LIMIT 1`)[0]?.id
  )
  await ready(b)
  const request = await sendLine(
    b,
    `@claude Give a one-line finding starting with **${marker}**. Keep the marker in Markdown bold. ` +
      'Include an at sign immediately followed by the word codex in the middle of that sentence as a plain label. ' +
      'Do not call another agent, use tools, or change files.'
  )
  const finding = await replyTo(b, request)
  const bRow = row(b, finding.id)
  await see(`${bRow} [data-entry-action="forward"]`)
  check(
    'Forward created B from A and B replied',
    finding.text.includes(marker),
    `B=${b}, reply=${finding.id}, "${finding.text.slice(0, 115)}"`
  )

  const bTitle = chatTitle(b)
  const documentStart = await page(() => globalThis.performance.timeOrigin)
  await click(`${bRow} .entry-action`, `Back to ${aTitle}`)
  const chip = `${pane(a)} .passage-chip`
  await see(`${chip} input:checked`)
  const pending = (id) =>
    query(`SELECT id,source_event_ids AS anchors,text,verified FROM conversation_passage
    WHERE conversation_id=${lit(id)} AND source_conversation_id=${lit(b)} AND state='pending'`)
  const whole = pending(a)
  check(
    'Back shows one ticked chip in A without a reload',
    (await textOf(`${chip} label`)) === `From ${bTitle}` &&
      (await page(() => globalThis.performance.timeOrigin)) === documentStart &&
      whole.length === 1 &&
      whole[0].text === finding.text &&
      whole[0].verified === 1 &&
      JSON.parse(whole[0].anchors)[0] === finding.id,
    `A=${a}, chip=${whole[0]?.id}, From ${bTitle}`
  )

  await openHistory(b, true)
  const selected = await selectMarker(bRow)
  await click(`${pane(b)} .quote-offer-action`, 'Send to…')
  const picker = '.passage-picker[role="dialog"]'
  const input = `${picker} input[role="combobox"]`
  await see(input)
  const groups = await until('open and history results', () =>
    page((s) => {
      const labels = [...globalThis.document.querySelectorAll(`${s} [role="group"]`)].map((g) =>
        g.getAttribute('aria-label')
      )
      return labels.some((label) => !label.startsWith('Open · ')) ? labels : null
    }, picker)
  )
  const firstArchive = groups.findIndex((name) => !name.startsWith('Open · '))
  const aIsLocal = await page(
    (s, id) =>
      [...globalThis.document.querySelectorAll(`${s} [role="option"]`)].some(
        (el) =>
          el.id.endsWith(id) &&
          el.closest('[role="group"]').getAttribute('aria-label').startsWith('Open · ')
      ),
    picker,
    a
  )
  check(
    'Send to opens a picker with open chats first',
    selected === marker &&
      aIsLocal &&
      firstArchive > 0 &&
      groups.slice(firstArchive).every((g) => !g.startsWith('Open · ')),
    `excerpt="${selected}", ${firstArchive} open groups before ${groups.length - firstArchive} history groups`
  )
  const otherListed = await page(
    (s, id) =>
      [...globalThis.document.querySelectorAll(`${s} [role="option"]`)].some((el) =>
        el.id.endsWith(id)
      ),
    picker,
    d
  )
  check(
    'The picker lists only this project’s chats',
    !otherListed && groups.every((g) => g.includes(originName)),
    `groups=${JSON.stringify(groups)}, other project's chat listed=${otherListed}`
  )
  await fill(input, cTitle)
  const options = await until('C in the search results', () =>
    page(
      (s, title, id) => {
        const rows = [...globalThis.document.querySelectorAll(`${s} [role="option"]`)]
        const index = rows.findIndex(
          (el) =>
            el.textContent === title &&
            el.id.endsWith(id) &&
            !el.closest('[role="group"]').getAttribute('aria-label').startsWith('Open · ')
        )
        return index < 0 ? null : rows.map((el) => el.id)
      },
      picker,
      cTitle,
      c
    )
  )
  const target = options.findIndex((id) => id.endsWith(c))
  const active = () =>
    page((s) => globalThis.document.querySelector(s).getAttribute('aria-activedescendant'), input)
  await until('a highlighted search result', () => active())
  for (let index = options.indexOf(await active()); index < target; index++) {
    await press('ArrowDown')
    await until(
      'the next option to be highlighted',
      async () => (await active()) === options[index + 1]
    )
  }
  await until('C to be highlighted', async () => (await active()) === options[target])
  await press('Enter')
  await until('the saved notice in B', async () =>
    (await textOf(`${pane(b)} .passage-notice`))?.includes(`Saved to ${cTitle}`)
  )
  const saved = pending(c)
  const starts = query(`SELECT count(*) AS n FROM events WHERE conversation_id=${lit(c)}
    AND type='session.started' AND seq>${closedAt}`)[0].n
  check(
    'Enter saves B’s excerpt to C without reopening C',
    saved.length === 1 &&
      saved[0].text === marker &&
      saved[0].verified === 1 &&
      JSON.parse(saved[0].anchors)[0] === finding.id &&
      starts === 0 &&
      (await closed(c)),
    `C=${c}, "${saved[0]?.text}", session starts=${starts}, Saved to ${cTitle}`
  )

  await openHistory(a, true)
  await see(`${chip} input:checked`)
  const question =
    '@claude Read the attached finding. Reply with only its uppercase marker word. Use no tools and change no files.'
  const sent = await sendLine(a, question)
  const payload = JSON.parse(sent.payload)
  const quote = `${row(a, sent.id)} .entry-passage`
  await see(quote)
  const attached = payload.passages?.[0]
  const rendered = await page((selector) => {
    const body = globalThis.document.querySelector(selector)
    return {
      text: body.textContent.trim(),
      bold: [...body.querySelectorAll('strong')].map((word) => word.textContent.trim()),
      listItems: body.querySelectorAll('li').length,
    }
  }, `${quote} > blockquote`)
  check(
    'A renders and records the quote under the typed message',
    payload.text === question &&
      payload.passages?.length === 1 &&
      attached.sourceConversationId === b &&
      attached.sourceTitle === bTitle &&
      attached.verified === true &&
      attached.text === finding.text &&
      (await textOf(`${quote} figcaption`)) === `From ${bTitle}` &&
      rendered.text.includes(marker),
    `user.message=${sent.id}, passages=${payload.passages?.length}, source=${b}`
  )
  const markerIsBold = rendered.bold.some((word) => word.includes(marker))
  const literalStars = rendered.text.includes('**')
  const sourceHasList = /^\s*[-*+]\s+\S/m.test(finding.text)
  check(
    'The passage quote renders Markdown without visible emphasis markers',
    finding.text.includes('**') &&
      markerIsBold &&
      !literalStars &&
      (!sourceHasList || rendered.listItems > 0),
    `bold marker=${markerIsBold}, list items=${rendered.listItems}, visible **=${literalStars}`
  )
  await until('the consumed chip to disappear', async () => !(await present(chip)))
  const used = query(
    `SELECT state,used_event_id AS event FROM conversation_passage WHERE id=${lit(whole[0].id)}`
  )[0]
  check(
    'The chip disappeared and belongs to this message',
    used.state === 'used' && used.event === sent.id,
    `chip=${whole[0].id}, state=${used.state}`
  )
  await screenshotQuote(quote)
  const answer = await replyTo(a, sent)
  const targets =
    query(`SELECT DISTINCT actor FROM events WHERE conversation_id=${lit(a)} AND type='reply.status'
    AND json_extract(payload,'$.sourceId')=${lit(sent.id)} ORDER BY actor`).map((r) => r.actor)
  check(
    'A’s addressed agent answered with B’s marker',
    targets.length === 1 && targets[0] === 'claude' && answer.text.includes(marker),
    `targets=${targets.join(',')}, reply=${answer.id}, "${answer.text.slice(0, 100)}"`
  )
  if (finding.text.includes('@codex')) {
    check(
      'The mention in the passage added no target',
      !targets.includes('codex'),
      `passage contains @codex, actual=${targets.join(',')}`
    )
  } else {
    console.log('UNVERIFIED  Mention inside a passage — B omitted the literal label')
  }
  await openHistory(c, false)
  const cChip = `${pane(c)} .passage-chip`
  await see(`${cChip} input:checked`)
  check(
    'Opening C reveals its waiting chip',
    (await textOf(`${cChip} label`)) === `From ${bTitle}`,
    `C=${c}, chip=${saved[0].id}, From ${bTitle}, same-project=true`
  )
  await click(`${cChip} .passage-dismiss`)
  await until('dismissal to remove the chip', async () => !(await present(cChip)))
  const state = query(`SELECT state FROM conversation_passage WHERE id=${lit(saved[0].id)}`)[0]
    .state
  check(
    'Dismissing C’s chip removes it',
    state === 'dismissed',
    `chip=${saved[0].id}, state=${state}`
  )
}

try {
  await run()
} catch (error) {
  if (app && fixtureIds.length) {
    try {
      const rooms = query(`SELECT c.id,
        (SELECT json_group_array(type) FROM (SELECT type FROM events WHERE conversation_id=c.id ORDER BY seq DESC LIMIT 5)) AS lastEvents
        FROM conversations c WHERE project_id IN (${fixtureIds.map(lit).join(',')})`)
      console.log('EVIDENCE  Test chats at failure:', JSON.stringify(rooms))
    } catch (diagnosticError) {
      console.log('EVIDENCE  Snapshot unavailable:', diagnosticError.message)
    }
  }
  if (!failures.includes(error.message)) {
    failures.push(error.message)
    console.error(`FAIL  The passage drive completed — ${error.message}`)
  }
} finally {
  if (app) {
    try {
      await app.quit()
      check('The isolated app and engine closed', true, `pid=${app.pid}`)
    } catch (error) {
      failures.push(error.message)
      console.error(`FAIL  The isolated app and engine closed — ${error.message}`)
    }
  }
}
console.log(`Elapsed ${((Date.now() - start) / 1000).toFixed(1)}s · ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
