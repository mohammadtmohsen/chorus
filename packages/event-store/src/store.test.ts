import { beforeEach, describe, expect, it } from 'vitest'
import { redactPayload } from '@chorus/shared'
import { ChorusEventPayload, type StoredEvent } from './events.js'
import {
  currentVersion,
  migrationFootprints,
  MIGRATIONS,
  onlyCreates,
  rehearseRepairs,
} from './migrations.js'
import { openSqlite, type SqliteHandle } from './sqlite.js'
import { EventStore } from './store.js'

const CONV = 'conv-1'
const PINNED_NAME = 'a-name-you-typed-stays'

let db: SqliteHandle
let store: EventStore

function messages(): { item_ref: string; content: string; status: string; actor: string }[] {
  return db
    .prepare('SELECT item_ref, content, status, actor FROM messages ORDER BY seq')
    .all() as never
}

beforeEach(() => {
  db = openSqlite({ path: ':memory:' })
  store = EventStore.open(db).store
  store.append(
    {
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'conversation.created', projectId: 'p1', title: 'Spike' },
    },
    1000
  )
})

describe('migrations', () => {
  it('brings a fresh database to the current version', () => {
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)?.version)
  })

  it('is idempotent — reopening applies nothing', () => {
    const { migration } = EventStore.open(db)
    expect(migration.applied).toEqual([])
    expect(migration.repaired).toEqual([])
    expect(migration.from).toBe(migration.to)
  })

  it('does not snapshot a database that had no prior version', () => {
    const fresh = openSqlite({ path: ':memory:' })
    let called = false
    const { migration } = EventStore.open(fresh, () => {
      called = true
      return '/tmp/backup.db'
    })
    expect(called).toBe(false)
    expect(migration.backedUpTo).toBeNull()
    fresh.close()
  })

  const PINNED = 'a-name-you-typed-stays'

  const ledger = (): string[] =>
    (
      db.prepare('SELECT name FROM schema_migrations ORDER BY name').all() as { name: string }[]
    ).map((row) => row.name)

  const conversationColumns = (): string[] =>
    (
      db.prepare("SELECT name FROM pragma_table_info('conversations')").all() as { name: string }[]
    ).map((row) => row.name)

  it('writes the ledger for an up-to-date database that has none, running nothing', () => {
    db.exec('DROP TABLE schema_migrations')
    let called = false
    const { migration } = EventStore.open(db, () => {
      called = true
      return null
    })
    expect(migration.applied).toEqual([])
    expect(migration.alreadyPresent).toEqual([])
    expect(called).toBe(false)
    expect(ledger()).toEqual(MIGRATIONS.map((m) => m.name).sort())
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)?.version)
  })

  it('runs a migration the ledger lacks even when user_version is already past its number', () => {
    const ahead = Math.max(...MIGRATIONS.map((m) => m.version)) + 5
    db.exec(`DELETE FROM schema_migrations WHERE name = '${PINNED}'`)
    db.exec('ALTER TABLE conversations DROP COLUMN suggested_title')
    db.exec('ALTER TABLE conversations DROP COLUMN title_pinned')
    db.exec(`PRAGMA user_version = ${String(ahead)}`)
    let backedUpFrom: number | null = null
    const { migration } = EventStore.open(db, (from) => {
      backedUpFrom = from
      return null
    })
    expect(migration.applied).toEqual([PINNED])
    expect(conversationColumns()).toEqual(
      expect.arrayContaining(['title_pinned', 'suggested_title'])
    )
    expect(ledger()).toContain(PINNED)
    expect(backedUpFrom).toBe(ahead)
    expect(currentVersion(db)).toBe(ahead)
  })

  it('records a migration whose columns already exist instead of failing startup', () => {
    db.exec(`DELETE FROM schema_migrations WHERE name = '${PINNED}'`)
    const { migration } = EventStore.open(db)
    expect(migration.applied).toEqual([])
    expect(migration.alreadyPresent).toEqual([PINNED])
    expect(ledger()).toContain(PINNED)
    expect(conversationColumns().filter((name) => name === 'title_pinned')).toHaveLength(1)
  })

  it('runs a migration the baseline recorded but never made, as a branch at the same number leaves it', () => {
    db.exec('DROP TABLE schema_migrations')
    db.exec('ALTER TABLE conversations DROP COLUMN suggested_title')
    db.exec('ALTER TABLE conversations DROP COLUMN title_pinned')
    let backedUpFrom: number | null = null
    const { migration, store: reopened } = EventStore.open(db, (from) => {
      backedUpFrom = from
      return null
    })
    expect(migration.repaired).toEqual([PINNED])
    expect(migration.applied).toEqual([PINNED])
    expect(conversationColumns()).toEqual(
      expect.arrayContaining(['title_pinned', 'suggested_title'])
    )
    expect(ledger()).toEqual(MIGRATIONS.map((m) => m.name).sort())
    expect(backedUpFrom).toBe(MIGRATIONS.at(-1)?.version)
    expect(() => reopened.conversationTitle(CONV)).not.toThrow()
  })

  it('runs a migration again when the ledger records it but what it made is gone', () => {
    db.exec('ALTER TABLE conversations DROP COLUMN suggested_title')
    db.exec('ALTER TABLE conversations DROP COLUMN title_pinned')
    const { migration } = EventStore.open(db)
    expect(migration.repaired).toEqual([PINNED])
    expect(conversationColumns()).toEqual(
      expect.arrayContaining(['title_pinned', 'suggested_title'])
    )
    expect(EventStore.open(db).migration.applied).toEqual([])
  })

  it('leaves a partly made migration alone and reports it, on every open, without a backup', () => {
    db.exec('ALTER TABLE conversations DROP COLUMN suggested_title')
    let backups = 0
    for (const _attempt of [1, 2]) {
      const { migration } = EventStore.open(db, () => {
        backups += 1
        return null
      })
      expect(migration.repaired).toEqual([])
      expect(migration.applied).toEqual([])
      expect(migration.alreadyPresent).toEqual([])
      expect(migration.unrepaired).toEqual([PINNED])
    }
    expect(backups).toBe(0)
    expect(conversationColumns()).toContain('title_pinned')
    expect(conversationColumns()).not.toContain('suggested_title')
  })

  it('reports a repair that cannot run, such as a view holding its table name, without a backup', () => {
    db.exec('DROP TABLE app_note')
    db.exec('CREATE VIEW app_note AS SELECT 1 AS id')
    let backups = 0
    for (const _attempt of [1, 2]) {
      const { migration } = EventStore.open(db, () => {
        backups += 1
        return null
      })
      expect(migration.repaired).toEqual([])
      expect(migration.applied).toEqual([])
      expect(migration.unrepaired).toContain('app-keeps-a-note')
    }
    expect(backups).toBe(0)
  })

  it('repairs a migration whose prerequisite runs earlier in the same startup', () => {
    db.exec("DELETE FROM schema_migrations WHERE name = 'app-keeps-a-note'")
    db.exec('DROP TABLE app_note')
    db.exec('ALTER TABLE projects DROP COLUMN note_width')
    db.exec('ALTER TABLE projects DROP COLUMN note_height')
    const { migration } = EventStore.open(db)
    expect(migration.applied).toEqual(['app-keeps-a-note', 'a-note-is-a-size-too'])
    expect(migration.repaired).toEqual(['a-note-is-a-size-too'])
    expect(migration.unrepaired).toEqual([])
    const columnsOf = (table: string): string[] =>
      (
        db.prepare('SELECT name FROM pragma_table_info(@table)').all({ table }) as {
          name: string
        }[]
      ).map((row) => row.name)
    expect(columnsOf('app_note')).toContain('height')
    expect(columnsOf('projects')).toEqual(expect.arrayContaining(['note_width', 'note_height']))
  })

  it('never replays a migration that drops a table, even when what it made is missing', () => {
    db.prepare(
      `INSERT INTO projects
         (id, name, root, canonical_root, canonical_key, created_at, last_opened_at)
       VALUES ('kept-project', 'Kept', '/code/kept', '/code/kept', '/code/kept', 1, 1)`
    ).run()
    const projectColumns = (): string[] =>
      (
        db.prepare("SELECT name FROM pragma_table_info('projects')").all() as { name: string }[]
      ).map((row) => row.name)
    const columnsBefore = projectColumns()
    db.exec('DROP INDEX projects_last_opened')
    let backups = 0
    const { migration } = EventStore.open(db, () => {
      backups += 1
      return null
    })
    expect(migration.repaired).toEqual([])
    expect(migration.applied).toEqual([])
    expect(migration.unrepaired).toContain('project-as-domain')
    expect(backups).toBe(0)
    expect(db.prepare('SELECT id FROM projects').all()).toEqual([{ id: 'kept-project' }])
    expect(projectColumns()).toEqual(columnsBefore)
  })

  it('still stops startup on any other failure, leaving the ledger as it was', () => {
    db.exec(`DELETE FROM schema_migrations WHERE name = '${PINNED}'`)
    db.exec('DROP TABLE conversations')
    const before = currentVersion(db)
    expect(() => EventStore.open(db)).toThrow(/no such table: conversations/)
    expect(ledger()).not.toContain(PINNED)
    expect(currentVersion(db)).toBe(before)
  })
})

describe('migration footprints', () => {
  it('records what each migration made, and which of it still exists once every migration has run', () => {
    const scratch = openSqlite({ path: ':memory:' })
    const footprints = migrationFootprints(
      [
        { version: 1, name: 'make', up: 'CREATE TABLE t (a TEXT); CREATE INDEX t_a ON t (a);' },
        { version: 2, name: 'add', up: 'ALTER TABLE t ADD COLUMN b TEXT;' },
        {
          version: 3,
          name: 'rebuild',
          up: 'CREATE TABLE t_next (a TEXT); INSERT INTO t_next SELECT a FROM t; DROP TABLE t; ALTER TABLE t_next RENAME TO t;',
        },
        { version: 4, name: 'data', up: "INSERT INTO t (a) VALUES ('x');" },
        { version: 5, name: 'index', up: 'CREATE INDEX t_by_a ON t (a);' },
      ],
      scratch
    )
    scratch.close()
    expect(footprints.get('make')).toEqual({
      made: ['table:t', 'column:t.a', 'index:t_a'],
      kept: ['table:t', 'column:t.a'],
    })
    expect(footprints.get('add')).toEqual({ made: ['column:t.b'], kept: [] })
    expect(footprints.get('rebuild')).toEqual({ made: [], kept: [] })
    expect(footprints.get('data')).toEqual({ made: [], kept: [] })
    expect(footprints.get('index')).toEqual({ made: ['index:t_by_a'], kept: ['index:t_by_a'] })
  })

  it('gives every shipped migration a footprint, and the title one exactly its two columns', () => {
    const scratch = openSqlite({ path: ':memory:' })
    const footprints = migrationFootprints(MIGRATIONS, scratch)
    scratch.close()
    expect([...footprints.keys()]).toEqual(MIGRATIONS.map((m) => m.name))
    const columns = ['column:conversations.title_pinned', 'column:conversations.suggested_title']
    expect(footprints.get(PINNED_NAME)).toEqual({ made: columns, kept: columns })
  })
})

describe('rehearseRepairs', () => {
  const shadow = {
    version: 1,
    name: 'make-shadow',
    up: 'CREATE TABLE IF NOT EXISTS shadow (id TEXT);',
  }
  const footprint = new Map([
    [
      'make-shadow',
      { made: ['table:shadow', 'column:shadow.id'], kept: ['table:shadow', 'column:shadow.id'] },
    ],
  ])

  it('accepts a repair that makes what it makes, and leaves nothing behind', () => {
    const clean = openSqlite({ path: ':memory:' })
    expect([...rehearseRepairs(clean, [shadow], new Set(['make-shadow']), footprint)]).toEqual([
      'make-shadow',
    ])
    expect(clean.prepare("SELECT type FROM sqlite_master WHERE name = 'shadow'").all()).toEqual([])
    clean.close()
  })

  it('refuses a repair that succeeds without making anything, as IF NOT EXISTS against a view does', () => {
    const occupied = openSqlite({ path: ':memory:' })
    occupied.exec('CREATE VIEW shadow AS SELECT 1 AS id')
    expect([...rehearseRepairs(occupied, [shadow], new Set(['make-shadow']), footprint)]).toEqual(
      []
    )
    expect(occupied.prepare("SELECT type FROM sqlite_master WHERE name = 'shadow'").all()).toEqual([
      { type: 'view' },
    ])
    occupied.close()
  })
})

describe('onlyCreates', () => {
  it('accepts migrations that only create tables, indexes and columns', () => {
    expect(
      onlyCreates(`
        -- a note about the table
        CREATE TABLE IF NOT EXISTS t (a TEXT);
        /* a block note; with a semicolon */
        CREATE UNIQUE INDEX t_a ON t (a);
        ALTER TABLE t ADD COLUMN b TEXT;
      `)
    ).toBe(true)
    expect(onlyCreates(MIGRATIONS.find((m) => m.name === PINNED_NAME)?.up ?? '')).toBe(true)
    expect(onlyCreates("CREATE TABLE t (x TEXT DEFAULT 'a--b;c''d', y TEXT DEFAULT \"q;\")")).toBe(
      true
    )
  })

  it('refuses anything that drops, renames, deletes, updates or inserts', () => {
    for (const sql of [
      'DROP TABLE projects; CREATE TABLE projects (id TEXT);',
      'ALTER TABLE t RENAME TO u;',
      'ALTER TABLE t DROP COLUMN a;',
      "UPDATE t SET a = 'x';",
      "INSERT INTO t (a) VALUES ('x');",
      'DELETE FROM t;',
      '',
      "CREATE TABLE repairable (x TEXT DEFAULT '--'); DELETE FROM projects;",
      "CREATE TABLE repairable (x TEXT DEFAULT ';'); DROP TABLE projects;",
      'CREATE TABLE copied AS SELECT * FROM projects;',
      "CREATE TABLE open (x TEXT DEFAULT 'never closed);",
      'CREATE TABLE t (x TEXT); /* never closed',
    ])
      expect(onlyCreates(sql)).toBe(false)
    expect(onlyCreates(MIGRATIONS.find((m) => m.name === 'project-as-domain')?.up ?? '')).toBe(
      false
    )
  })
})

describe('append', () => {
  it('rejects a payload that does not match its schema', () => {
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'codex',
        // A delta with no text is meaningless and must not reach the log.
        payload: { type: 'agent.message.delta', itemRef: 'i1' } as never,
      })
    ).toThrow()
  })

  it('assigns strictly increasing seq', () => {
    const a = store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'one' },
    })
    const b = store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'two' },
    })
    expect(b?.seq).toBeGreaterThan(a?.seq ?? 0)
    expect(store.lastSeq()).toBe(b?.seq)
  })

  it('records the CLI version on session.started', () => {
    store.append({
      conversationId: CONV,
      actor: 'system',
      payload: {
        type: 'session.started',
        agentId: 'codex',
        sessionRef: 'thr_1',
        cwd: '/tmp/x',
        model: 'gpt-5.6-sol',
        cliVersion: '0.146.0',
      },
    })
    const row = db.prepare('SELECT cli_version, status FROM agent_sessions').get()
    expect(row).toMatchObject({ cli_version: '0.146.0', status: 'active' })
  })
})

describe('listConversations', () => {
  it('names a conversation the log holds', () => {
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: {
        type: 'session.started',
        agentId: 'claude',
        sessionRef: 'thread-1',
        cwd: '/repo/app',
        model: null,
        cliVersion: null,
      },
    })
    const [only] = store.listConversations()
    expect(only).toMatchObject({
      conversationId: CONV,
      title: 'Spike',
      cwd: '/repo/app',
      agents: ['claude'],
    })
  })

  it('reports no directory when no agent ever ran, and names the project instead', () => {
    /*
     * This used to assert `cwd === 'p1'`, on the reasoning that "`project_id`
     * holds the cwd a conversation was created with". It does not: `p1` is a
     * project *id*, and reading it as a directory is exactly the conflation the
     * Project-as-unit hierarchy removed. `ConversationSummary` now says so in
     * its own types — `cwd` is "the last root an agent actually ran in, or empty
     * if none ever did", and `projectId` carries "resolve this for the root, not
     * `cwd`".
     *
     * So empty is the answer, and it is a better one than a plausible-looking
     * id: a caller that treated `'p1'` as a path would have built a filesystem
     * operation out of a database key and only found out at the syscall.
     */
    const [only] = store.listConversations()
    expect(only?.cwd).toBe('')
    expect(only?.projectId).toBe('p1')
  })

  it('lists every agent that was ever in it, not only the last', () => {
    for (const agentId of ['claude', 'codex'] as const) {
      store.append({
        conversationId: CONV,
        actor: agentId,
        payload: {
          type: 'session.started',
          agentId,
          sessionRef: `thread-${agentId}`,
          cwd: '/repo/app',
          model: null,
          cliVersion: null,
        },
      })
    }
    expect([...(store.listConversations()[0]?.agents ?? [])].sort()).toEqual(['claude', 'codex'])
  })

  it('puts the most recently active first', () => {
    store.append({
      conversationId: 'conv-2',
      actor: 'user',
      payload: { type: 'conversation.created', projectId: 'p2', title: 'Later' },
    })
    store.append({
      conversationId: 'conv-2',
      actor: 'user',
      payload: { type: 'user.message', text: 'hi' },
    })
    expect(store.listConversations()[0]?.conversationId).toBe('conv-2')
  })

  it('counts what was said, which is how a row is recognised', () => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'a' },
    })
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'b' },
    })
    expect(store.listConversations().find((c) => c.conversationId === CONV)?.messages).toBe(2)
  })
})

describe('notices', () => {
  it('round-trips through the log with its detail intact', () => {
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: {
        type: 'notice.raised',
        level: 'warn',
        source: 'hook',
        text: 'lint · PreToolUse',
        detail: 'no semicolons please',
      },
    })
    const [read] = store.read(CONV, { types: ['notice.raised'] })
    expect(read?.payload).toMatchObject({
      type: 'notice.raised',
      level: 'warn',
      source: 'hook',
      detail: 'no semicolons please',
    })
  })

  it('accepts a notice with no detail, because most have none', () => {
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: {
          type: 'notice.raised',
          level: 'info',
          source: 'system',
          text: 'something',
          detail: null,
        },
      })
    ).not.toThrow()
  })

  it('rejects a source the renderer has no label for', () => {
    // The renderer maps `source` onto a translated label; an unknown one would
    // render as a raw key, so the schema is where it should fail.
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: {
          type: 'notice.raised',
          level: 'info',
          source: 'gossip',
          text: 'x',
          detail: null,
        } as never,
      })
    ).toThrow()
  })
})

describe('tool calls', () => {
  it('round-trips a nested call with its parent intact', () => {
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: {
        type: 'tool.started',
        itemRef: 't1',
        name: 'Grep',
        parentRef: 'p1',
        detail: 'TODO',
      },
    })
    const [read] = store.read(CONV, { types: ['tool.started'] })
    expect(read?.payload).toMatchObject({ name: 'Grep', parentRef: 'p1', detail: 'TODO' })
  })

  it('rejects a call with no ref, which nothing downstream could attach to', () => {
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: { type: 'tool.started', itemRef: '', name: 'Grep', parentRef: null, detail: null },
      })
    ).toThrow()
  })

  it('accepts an outcome and rejects an invented one', () => {
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: { type: 'tool.completed', itemRef: 't1', status: 'ok', summary: null },
      })
    ).not.toThrow()
    expect(() =>
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: {
          type: 'tool.completed',
          itemRef: 't1',
          status: 'probably',
          summary: null,
        } as never,
      })
    ).toThrow()
  })
})

describe('message projection', () => {
  it('stitches a run of deltas into a single message row', () => {
    for (const text of ['Hel', 'lo ', 'world']) {
      store.append({
        conversationId: CONV,
        actor: 'claude',
        payload: { type: 'agent.message.delta', itemRef: 'm1', text },
      })
    }
    const rows = messages()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ content: 'Hello world', status: 'streaming', actor: 'claude' })
  })

  it('replaces accumulated deltas with the final text rather than appending', () => {
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.delta', itemRef: 'm1', text: 'par' },
    })
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.completed', itemRef: 'm1', text: 'partial then final' },
    })
    const rows = messages()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.content).toBe('partial then final')
    expect(rows[0]?.status).toBe('complete')
  })

  it('keeps a completed message even if no deltas preceded it', () => {
    store.append({
      conversationId: CONV,
      actor: 'codex',
      payload: { type: 'agent.message.completed', itemRef: 'm9', text: 'no streaming happened' },
    })
    expect(messages()[0]).toMatchObject({ content: 'no streaming happened', status: 'complete' })
  })

  it('gives each user message its own row', () => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'first' },
    })
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'second' },
    })
    expect(messages().map((m) => m.content)).toEqual(['first', 'second'])
  })
})

describe('approvals projection', () => {
  it('records the rule that auto-decided an approval', () => {
    store.append({
      conversationId: CONV,
      actor: 'codex',
      payload: {
        type: 'approval.requested',
        approvalId: 'ap1',
        kind: 'command',
        request: { command: ['git', 'status'] },
        expiresAt: 9999,
      },
    })
    store.append({
      conversationId: CONV,
      actor: 'system',
      payload: {
        type: 'approval.decided',
        approvalId: 'ap1',
        outcome: 'allow',
        scope: 'session',
        decidedBy: 'policy',
        policyRuleId: 'allow-read-only-git',
      },
    })
    // "Human controlled" means auditable: an auto-allow must say which rule did it.
    expect(
      db.prepare('SELECT outcome, decided_by, policy_rule_id FROM approvals').get()
    ).toMatchObject({
      outcome: 'allow',
      decided_by: 'policy',
      policy_rule_id: 'allow-read-only-git',
    })
  })
})

describe('rebuildProjections', () => {
  function seed(): void {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'hi' },
    })
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.delta', itemRef: 'm1', text: 'a' },
    })
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.delta', itemRef: 'm1', text: 'b' },
    })
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.completed', itemRef: 'm1', text: 'ab' },
    })
    store.append({
      conversationId: CONV,
      actor: 'system',
      payload: {
        type: 'session.started',
        agentId: 'claude',
        sessionRef: 's1',
        cwd: '/x',
        model: null,
        cliVersion: '2.1.220',
      },
    })
  }

  it('reproduces identical state after the projections are wiped', () => {
    seed()
    const before = messages()

    db.exec('DELETE FROM messages; DELETE FROM conversations; DELETE FROM agent_sessions')
    expect(messages()).toHaveLength(0)

    const result = store.rebuildProjections()
    expect(result.events).toBe(store.lastSeq())
    expect(messages()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS c FROM agent_sessions').get()).toMatchObject({ c: 1 })
  })

  it('is the recovery path for a corrupted projection', () => {
    seed()
    // Simulate a projector bug having written nonsense.
    db.exec("UPDATE messages SET content = 'CORRUPT'")
    store.rebuildProjections()
    expect(messages().map((m) => m.content)).toEqual(['hi', 'ab'])
  })
})

describe('projectionDrift', () => {
  it('reports nothing when projections are current', () => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'hi' },
    })
    expect(store.projectionDrift()).toEqual([])
  })

  it('detects a projection left behind the log', () => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'hi' },
    })
    db.exec('UPDATE projection_state SET last_seq = 0')
    const drift = store.projectionDrift()
    expect(drift.length).toBeGreaterThan(0)
    expect(drift[0]?.logSeq).toBe(store.lastSeq())
  })
})

describe('read', () => {
  beforeEach(() => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: { type: 'user.message', text: 'a' },
    })
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'agent.message.delta', itemRef: 'm', text: 'x' },
    })
    store.append({
      conversationId: 'other',
      actor: 'user',
      payload: { type: 'user.message', text: 'elsewhere' },
    })
  })

  it('scopes to one conversation', () => {
    expect(store.read(CONV).every((e) => e.conversationId === CONV)).toBe(true)
  })

  it('filters by type', () => {
    const only = store.read(CONV, { types: ['user.message'] })
    expect(only).toHaveLength(1)
    expect(only[0]?.payload.type).toBe('user.message')
  })

  it('resumes after a sequence number', () => {
    const all = store.read(CONV)
    const first = all[0]
    expect(first).toBeDefined()
    const after = store.read(CONV, { afterSeq: first?.seq ?? 0 })
    expect(after.length).toBe(all.length - 1)
  })

  it('round-trips the payload through JSON unchanged', () => {
    const deltas = store.read(CONV, { types: ['agent.message.delta'] })
    expect(deltas[0]?.payload).toEqual({ type: 'agent.message.delta', itemRef: 'm', text: 'x' })
  })
})

describe('redaction on write', () => {
  it('never lets a secret reach the log', () => {
    // The only path into the log, so a caller cannot opt out (plan §4.4).
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: {
        type: 'agent.message.completed',
        itemRef: 'm1',
        text: 'the token is ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234',
      },
    })

    const raw = db.prepare('SELECT payload FROM events ORDER BY seq DESC LIMIT 1').get()
    expect(JSON.stringify(raw)).not.toContain('ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234')
    expect(JSON.stringify(raw)).toContain('[redacted:github-token]')
  })

  it('redacts the projection too, since it is built from the redacted event', () => {
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: {
        type: 'agent.message.completed',
        itemRef: 'm2',
        text: 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
      },
    })
    const row = db.prepare("SELECT content FROM messages WHERE item_ref = 'm2'").get()
    expect(JSON.stringify(row)).not.toContain('sk-ant-api03')
  })

  it('leaves ordinary content untouched', () => {
    store.append({
      conversationId: CONV,
      actor: 'codex',
      payload: { type: 'agent.message.completed', itemRef: 'm3', text: 'git status is clean' },
    })
    const row = db.prepare("SELECT content FROM messages WHERE item_ref = 'm3'").get()
    expect(row).toMatchObject({ content: 'git status is clean' })
  })
})

describe('reconcileOrphanedSessions', () => {
  const startSession = (ref: string): void => {
    store.append({
      conversationId: CONV,
      actor: 'system',
      payload: {
        type: 'session.started',
        agentId: 'codex',
        sessionRef: ref,
        cwd: '/x',
        model: null,
        cliVersion: '0.1.0',
      },
    })
  }

  it('closes a session the log still believes is running', () => {
    // A crash leaves session.started with no matching session.ended, so the
    // next boot would claim an agent is alive that died with the process.
    startSession('s1')
    expect(store.reconcileOrphanedSessions()).toEqual({ closed: 1 })

    expect(db.prepare('SELECT status FROM agent_sessions').get()).toMatchObject({
      status: 'crashed',
    })
  })

  it('records the reconciliation as an event, not a silent projection edit', () => {
    // The log is the record; editing a projection behind its back would make
    // the two disagree, and a rebuild would undo it.
    startSession('s1')
    store.reconcileOrphanedSessions()

    const ended = store.read(CONV, { types: ['session.ended'] })
    expect(ended).toHaveLength(1)
    expect(ended[0]?.payload).toMatchObject({ sessionRef: 's1', reason: 'crashed' })
  })

  it('survives a rebuild, because it is in the log', () => {
    startSession('s1')
    store.reconcileOrphanedSessions()
    store.rebuildProjections()
    expect(db.prepare('SELECT status FROM agent_sessions').get()).toMatchObject({
      status: 'crashed',
    })
  })

  it('leaves a cleanly ended session alone', () => {
    startSession('s1')
    store.append({
      conversationId: CONV,
      actor: 'system',
      payload: { type: 'session.ended', agentId: 'codex', sessionRef: 's1', reason: 'closed' },
    })
    expect(store.reconcileOrphanedSessions()).toEqual({ closed: 0 })
  })

  it('is a no-op on a clean boot', () => {
    expect(store.reconcileOrphanedSessions()).toEqual({ closed: 0 })
  })

  it('closes several at once', () => {
    startSession('s1')
    startSession('s2')
    expect(store.reconcileOrphanedSessions()).toEqual({ closed: 2 })
  })
})

describe('after close', () => {
  it('refuses writes instead of throwing at a dead handle', () => {
    /*
     * Agents keep talking while the app shuts down, and their event pumps have
     * nobody to catch a throw — a late `turn.completed` reaching a closed
     * database surfaced as "The database connection is not open" as an
     * unhandled rejection, which is a crash report for an app that was quitting
     * anyway. Refusing is the honest answer, and the count says how much.
     */
    const closing = EventStore.open(openSqlite({ path: ':memory:' })).store
    closing.close()

    expect(
      closing.append({
        conversationId: CONV,
        actor: 'user',
        payload: { type: 'user.message', text: 'late' },
      })
    ).toBeNull()
    expect(
      closing.appendMany([
        { conversationId: CONV, actor: 'user', payload: { type: 'user.message', text: 'later' } },
      ])
    ).toEqual([])
    expect(closing.droppedWrites()).toBe(2)
  })

  it('counts nothing while it is open', () => {
    expect(store.droppedWrites()).toBe(0)
  })
})

/**
 * Every stored payload is reparsed through the *current* schema on read, and
 * `schema_ver` is recorded but never branched on — there is no upcasting step.
 *
 * So a field added to an existing event has to tolerate its own absence, or
 * every conversation written before it shipped stops opening. That is a silent,
 * total failure, and this is the cheapest place to catch it.
 */
describe('payload schema: fields added later', () => {
  it('reads a tool.completed written before patches existed', () => {
    const parsed = ChorusEventPayload.parse({
      type: 'tool.completed',
      itemRef: 't1',
      status: 'ok',
      summary: null,
    })

    expect(parsed).toMatchObject({ type: 'tool.completed', itemRef: 't1' })
  })

  it('round-trips a tool.completed that carries a patch', () => {
    const patch = 'diff --git a/a.ts b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n'
    const parsed = ChorusEventPayload.parse({
      type: 'tool.completed',
      itemRef: 't1',
      status: 'ok',
      summary: null,
      patch,
      omittedLines: 12,
    })

    expect(parsed).toMatchObject({ patch, omittedLines: 12 })
  })

  it('redacts a secret an agent edited into a file, before it reaches disk', () => {
    /*
     * The reason the patch is a string named `patch` rather than structured
     * hunks: `redactPayload` keys on field name. Under `lines` this would be
     * written down verbatim.
     */
    const { payload, redacted } = redactPayload({
      type: 'tool.completed',
      itemRef: 't1',
      status: 'ok',
      summary: null,
      patch: 'diff --git a/.env b/.env\n@@ -1,1 +1,1 @@\n+KEY=sk-ant-api03-SECRETVALUEHERE\n',
    })

    expect(redacted.length).toBeGreaterThan(0)
    expect((payload as { patch: string }).patch).not.toContain('SECRETVALUEHERE')
  })
})

describe('count', () => {
  const say = (text: string): void => {
    store.append({ conversationId: CONV, actor: 'user', payload: { type: 'user.message', text } })
  }

  it('counts what read returns, with afterSeq exclusive', () => {
    for (const text of ['one', 'two', 'three', 'four', 'five']) say(text)
    const last = store.lastSeq()
    for (const afterSeq of [undefined, 0, 1, 3, last - 1, last, last + 10]) {
      const options = afterSeq === undefined ? {} : { afterSeq }
      expect(store.count(CONV, options)).toBe(store.read(CONV, options).length)
    }
    expect(store.count(CONV, { afterSeq: last - 1 })).toBe(1)
    expect(store.count(CONV, { afterSeq: last })).toBe(0)
  })

  it('narrows to the types asked for, and treats an empty list as no filter', () => {
    say('hello')
    say('again')
    const cases = [
      [[], 3],
      [['user.message'], 2],
      [['conversation.created'], 1],
      [['user.message', 'conversation.created'], 3],
      [['no.such.type'], 0],
    ] as const
    for (const [types, expected] of cases) {
      expect(store.count(CONV, { types })).toBe(expected)
      expect(store.count(CONV, { types })).toBe(store.read(CONV, { types }).length)
    }
    expect(store.count(CONV, { afterSeq: 1, types: ['user.message'] })).toBe(2)
    expect(store.count(CONV, { afterSeq: 2, types: ['conversation.created'] })).toBe(0)
  })

  it('counts only the conversation asked for, and nothing for one that does not exist', () => {
    store.append({
      conversationId: 'conv-2',
      actor: 'user',
      payload: { type: 'conversation.created', projectId: 'p1', title: 'Other' },
    })
    store.append({
      conversationId: 'conv-2',
      actor: 'user',
      payload: { type: 'user.message', text: 'elsewhere' },
    })
    expect(store.count(CONV)).toBe(1)
    expect(store.count('conv-2')).toBe(2)
    expect(store.count('missing')).toBe(0)
    expect(store.count('missing', { afterSeq: 0, types: ['user.message'] })).toBe(0)
  })

  it('counts a row that read refuses to parse', () => {
    db.prepare(
      `INSERT INTO events (id, conversation_id, actor, type, payload, created_at, schema_ver)
       VALUES ('broken', @conversationId, 'user', 'user.message', '{not json', 2000, 1)`
    ).run({ conversationId: CONV })
    expect(() => store.read(CONV)).toThrow()
    expect(store.count(CONV)).toBe(2)
    expect(store.count(CONV, { types: ['user.message'] })).toBe(1)
  })
})

describe('pendingDecisionIds', () => {
  const fromState = (): { pendingApprovalIds: string[]; pendingQuestionIds: string[] } => {
    const state = store.transcriptState(CONV)
    return {
      pendingApprovalIds: state.approvals.map((approval) => approval.approvalId),
      pendingQuestionIds: state.questions.map((question) => question.userInputId),
    }
  }

  const requestApproval = (approvalId: string, at: number, expiresAt = 9_999): void => {
    store.append(
      {
        conversationId: CONV,
        actor: 'claude',
        payload: {
          type: 'approval.requested',
          approvalId,
          kind: 'command',
          request: {},
          expiresAt,
        },
      },
      at
    )
  }

  const askQuestion = (userInputId: string, at: number, expiresAt = 9_999): void => {
    store.append(
      {
        conversationId: CONV,
        actor: 'codex',
        payload: { type: 'userinput.requested', userInputId, request: {}, expiresAt },
      },
      at
    )
  }

  const decide = (approvalId: string, outcome: 'allow' | 'cancel'): void => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: {
        type: 'approval.decided',
        approvalId,
        outcome,
        scope: outcome === 'allow' ? 'once' : null,
        decidedBy: 'user',
        policyRuleId: null,
      },
    })
  }

  const answer = (userInputId: string, outcome: 'answered' | 'cancel'): void => {
    store.append({
      conversationId: CONV,
      actor: 'user',
      payload: {
        type: 'userinput.answered',
        userInputId,
        outcome,
        answers: [],
        answeredBy: 'user',
      },
    })
  }

  it('lists what is still waiting in creation order, as the full state does', () => {
    requestApproval('a-late', 3000)
    requestApproval('a-early', 2000)
    askQuestion('q-late', 3500)
    askQuestion('q-early', 2500)
    expect(store.pendingDecisionIds(CONV)).toEqual({
      pendingApprovalIds: ['a-early', 'a-late'],
      pendingQuestionIds: ['q-early', 'q-late'],
    })
    expect(store.pendingDecisionIds(CONV)).toEqual(fromState())
  })

  it('keeps a request that expired without being resolved', () => {
    requestApproval('a1', 2000, 1)
    askQuestion('q1', 2000, 1)
    expect(store.pendingDecisionIds(CONV)).toEqual({
      pendingApprovalIds: ['a1'],
      pendingQuestionIds: ['q1'],
    })
    expect(store.pendingDecisionIds(CONV)).toEqual(fromState())
  })

  it('drops requests once decided, cancelled, withdrawn or answered', () => {
    requestApproval('a-allowed', 2000)
    requestApproval('a-cancelled', 2001)
    requestApproval('a-withdrawn', 2002)
    requestApproval('a-open', 2003)
    askQuestion('q-answered', 2004)
    askQuestion('q-cancelled', 2005)
    askQuestion('q-open', 2006)
    decide('a-allowed', 'allow')
    decide('a-cancelled', 'cancel')
    store.append({
      conversationId: CONV,
      actor: 'claude',
      payload: { type: 'approval.withdrawn', approvalId: 'a-withdrawn' },
    })
    answer('q-answered', 'answered')
    answer('q-cancelled', 'cancel')
    expect(store.pendingDecisionIds(CONV)).toEqual({
      pendingApprovalIds: ['a-open'],
      pendingQuestionIds: ['q-open'],
    })
    expect(store.pendingDecisionIds(CONV)).toEqual(fromState())
  })

  it('answers only for its own conversation, and empty for one that does not exist', () => {
    store.append({
      conversationId: 'conv-2',
      actor: 'claude',
      payload: {
        type: 'approval.requested',
        approvalId: 'elsewhere',
        kind: 'command',
        request: {},
        expiresAt: 9_999,
      },
    })
    requestApproval('mine', 2000)
    expect(store.pendingDecisionIds(CONV)).toEqual({
      pendingApprovalIds: ['mine'],
      pendingQuestionIds: [],
    })
    expect(store.pendingDecisionIds('missing')).toEqual({
      pendingApprovalIds: [],
      pendingQuestionIds: [],
    })
  })
})

describe('notification order', () => {
  const say = (text: string) => ({
    conversationId: CONV,
    actor: 'user' as const,
    payload: { type: 'user.message' as const, text },
  })
  const texts = (events: readonly StoredEvent[]): string[] =>
    events.flatMap((event) => (event.payload.type === 'user.message' ? [event.payload.text] : []))
  const saw = (events: readonly StoredEvent[], text: string): boolean =>
    texts(events).includes(text)
  const flat = (batches: readonly (readonly number[])[]): number[] => batches.flat()
  const increasing = (seqs: readonly number[]): boolean =>
    seqs.every((seq, index) => index === 0 || seq > (seqs[index - 1] ?? 0))

  it('delivers a batch to every listener before one a listener appended while handling it', () => {
    const order: string[] = []
    const later: number[][] = []
    const last: number[][] = []
    store.subscribe((events) => {
      order.push(...texts(events).map((text) => `first:${text}`))
      if (saw(events, 'turn ended')) store.append(say('task closed'))
    })
    store.subscribe((events) => {
      order.push(...texts(events).map((text) => `later:${text}`))
      later.push(events.map((event) => event.seq))
    })
    store.subscribe((events) => {
      last.push(events.map((event) => event.seq))
    })

    const outer = store.append(say('turn ended'))

    expect(order).toEqual([
      'first:turn ended',
      'later:turn ended',
      'first:task closed',
      'later:task closed',
    ])
    expect(later).toEqual([[outer?.seq], [(outer?.seq ?? 0) + 1]])
    expect(last).toEqual(later)
    expect(increasing(flat(later))).toBe(true)
  })

  it('returns the nested event to its writer at once, before its own listeners run', () => {
    let nested: number | undefined
    let deliveredOnReturn: number[] = []
    const delivered: number[] = []
    store.subscribe((events) => {
      if (saw(events, 'turn ended')) {
        nested = store.append(say('task closed'))?.seq
        deliveredOnReturn = [...delivered]
      }
    })
    store.subscribe((events) => {
      delivered.push(...events.map((event) => event.seq))
    })
    store.append(say('turn ended'))
    expect(nested).toBeDefined()
    expect(deliveredOnReturn).not.toContain(nested)
    expect(delivered.at(-1)).toBe(nested)
  })

  it('keeps an appendMany batch whole, and delivers a nested append after it', () => {
    const later: string[][] = []
    store.subscribe((events) => {
      if (saw(events, 'two')) store.append(say('three'))
    })
    store.subscribe((events) => {
      later.push(texts(events))
    })
    store.appendMany([say('one'), say('two')])
    expect(later).toEqual([['one', 'two'], ['three']])
  })

  it('delivers a nested appendMany as one batch, after the batch that caused it', () => {
    const later: string[][] = []
    const seqs: number[][] = []
    store.subscribe((events) => {
      if (saw(events, 'turn ended')) store.appendMany([say('revised'), say('task closed')])
    })
    store.subscribe((events) => {
      later.push(texts(events))
      seqs.push(events.map((event) => event.seq))
    })
    store.append(say('turn ended'))
    expect(later).toEqual([['turn ended'], ['revised', 'task closed']])
    expect(increasing(flat(seqs))).toBe(true)
  })

  it('keeps order through a chain of nested appends', () => {
    const later: string[] = []
    store.subscribe((events) => {
      if (saw(events, 'a')) store.append(say('b'))
      if (saw(events, 'b')) store.append(say('c'))
    })
    store.subscribe((events) => {
      later.push(...texts(events))
    })
    store.append(say('a'))
    expect(later).toEqual(['a', 'b', 'c'])
  })

  it('isolates a throwing listener, and still notifies on the next append', () => {
    const later: string[][] = []
    store.subscribe((events) => {
      if (saw(events, 'turn ended')) store.append(say('task closed'))
      throw new Error('a bad subscriber')
    })
    store.subscribe((events) => {
      later.push(texts(events))
    })
    expect(store.append(say('turn ended'))).not.toBeNull()
    expect(later).toEqual([['turn ended'], ['task closed']])
    store.append(say('after'))
    expect(later).toEqual([['turn ended'], ['task closed'], ['after']])
  })

  it('notifies nobody for an empty appendMany', () => {
    const later: number[][] = []
    store.subscribe((events) => {
      later.push(events.map((event) => event.seq))
    })
    expect(store.appendMany([])).toEqual([])
    expect(later).toEqual([])
  })
})
