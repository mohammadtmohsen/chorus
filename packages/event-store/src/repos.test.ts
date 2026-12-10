import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, MIGRATIONS } from './migrations.js'
import { LOCAL_HOST, ProjectStore } from './projects.js'
import { RepoSettingsImportError, RepoSettingsStore } from './repos.js'
import { openSqlite, type SqliteHandle } from './sqlite.js'

let db: SqliteHandle

function migrateTo(version: number): void {
  for (const step of MIGRATIONS.filter((m) => m.version <= version)) {
    db.exec(step.up)
    db.exec(`PRAGMA user_version = ${String(step.version)}`)
  }
}

function addLegacy(id: string, root: string, settings: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO projects (id, name, host, root, canonical_root, canonical_key, created_at, last_opened_at, sort_order)
     VALUES (@id, @id, @host, @root, @root, @root, 1, 1, 0)`
  ).run({ id, host: LOCAL_HOST, root })
  for (const [column, value] of Object.entries(settings)) {
    db.prepare(`UPDATE projects SET ${column} = @value WHERE id = @id`).run({ value, id })
  }
}

const runCommands = JSON.stringify({
  version: 1,
  defaultId: 'dev',
  commands: [{ id: 'dev', label: 'dev', command: 'npm run dev' }],
})

beforeEach(() => {
  db = openSqlite({ path: ':memory:' })
})

describe('moving project settings to their folders', () => {
  it('copies every project’s settings and port, and the store reads them back unchanged', () => {
    migrateTo(27)
    addLegacy('one', '/code/one', {
      traffic_origin: 'http://127.0.0.1:8080',
      traffic_port: 30_100,
      traffic_access: 'loopback',
      traffic_env_var: 'API_URL',
      run_commands: runCommands,
    })
    addLegacy('two', '/code/two', {})
    migrate(db)

    const store = new ProjectStore(db, { caseSensitivePaths: true })
    expect(store.get('one')).toMatchObject({
      trafficOrigin: 'http://127.0.0.1:8080',
      trafficPort: 30_100,
      trafficAccess: 'loopback',
      trafficEnvVar: 'API_URL',
      runCommands: JSON.parse(runCommands) as unknown,
    })
    expect(store.get('two')).toMatchObject({
      trafficOrigin: null,
      trafficPort: null,
      trafficAccess: 'lan',
      trafficEnvVar: null,
      runCommands: null,
    })
    expect(db.prepare(`SELECT COUNT(*) AS rows FROM repos`).get()).toEqual({ rows: 2 })
    expect(db.prepare(`SELECT port, role FROM repo_ports`).all()).toEqual([
      { port: 30_100, role: 'traffic' },
    ])
  })

  it('runs once: later edits to the old columns are not copied again', () => {
    migrateTo(27)
    addLegacy('one', '/code/one', { traffic_env_var: 'API_URL' })
    migrate(db)
    const repos = new RepoSettingsStore(db)
    expect(repos.importFromProjects(5)).toBe(true)

    db.prepare(`UPDATE projects SET traffic_env_var = 'OTHER' WHERE id = 'one'`).run()
    expect(repos.importFromProjects(6)).toBe(false)
    expect(new ProjectStore(db, { caseSensitivePaths: true }).get('one')?.trafficEnvVar).toBe(
      'API_URL'
    )
  })

  it('refuses and rolls back when a folder row already disagrees with its project', () => {
    migrateTo(27)
    addLegacy('one', '/code/one', { traffic_env_var: 'API_URL' })
    migrate(db)
    db.prepare(
      `INSERT INTO repos (host, canonical_key, canonical_root, traffic_env_var)
       VALUES ('', '/code/one', '/code/one', 'SOMETHING_ELSE')`
    ).run()
    addLegacy('two', '/code/two', { traffic_port: 30_101 })

    expect(() => new RepoSettingsStore(db).importFromProjects(5)).toThrow(RepoSettingsImportError)
    expect(db.prepare(`SELECT COUNT(*) AS rows FROM repo_settings_import`).get()).toEqual({
      rows: 0,
    })
    expect(db.prepare(`SELECT COUNT(*) AS rows FROM repo_ports`).get()).toEqual({ rows: 0 })
    expect(db.prepare(`SELECT COUNT(*) AS rows FROM repos`).get()).toEqual({ rows: 1 })
  })

  it('refuses a folder row whose stored path differs, even with equal settings', () => {
    migrateTo(27)
    addLegacy('one', '/code/one', { traffic_env_var: 'API_URL' })
    migrate(db)
    db.prepare(
      `INSERT INTO repos (host, canonical_key, canonical_root, traffic_env_var)
       VALUES ('', '/code/one', '/elsewhere/one', 'API_URL')`
    ).run()

    expect(() => new RepoSettingsStore(db).importFromProjects(5)).toThrow(RepoSettingsImportError)
    expect(db.prepare(`SELECT COUNT(*) AS rows FROM repo_settings_import`).get()).toEqual({
      rows: 0,
    })
  })

  it('does nothing on a database that has not reached the folder tables yet', () => {
    migrateTo(27)
    expect(new RepoSettingsStore(db).importFromProjects(5)).toBe(false)
  })

  it('rebuilds the folder tables when the ledger records them but they are gone', () => {
    migrate(db)
    db.exec(`DROP TABLE repos; DROP TABLE repo_ports; DROP TABLE repo_settings_import;`)
    expect(new RepoSettingsStore(db).ready()).toBe(false)

    const result = migrate(db)
    expect(result.repaired).toContain('settings-belong-to-the-folder')
    expect(new RepoSettingsStore(db).ready()).toBe(true)
  })

  it('reports a partly missing set of folder tables instead of using it', () => {
    migrate(db)
    db.exec(`DROP TABLE repo_ports;`)

    expect(migrate(db).unrepaired).toContain('settings-belong-to-the-folder')
    expect(new RepoSettingsStore(db).ready()).toBe(false)
    expect(new RepoSettingsStore(db).importFromProjects(5)).toBe(false)
  })

  it('keeps a folder’s old port when moving it onto a taken one fails', () => {
    migrate(db)
    const repos = new RepoSettingsStore(db)
    const one = { host: LOCAL_HOST, key: '/code/one', root: '/code/one' }
    const two = { host: LOCAL_HOST, key: '/code/two', root: '/code/two' }
    repos.setPort(one, 'traffic', 30_100)
    repos.setPort(two, 'traffic', 30_101)

    expect(() => {
      repos.setPort(one, 'traffic', 30_101)
    }).toThrow()
    expect(repos.holderOf(30_100)).toEqual({ host: LOCAL_HOST, key: '/code/one', role: 'traffic' })
  })

  it('gives a port to one folder and role only', () => {
    migrate(db)
    const repos = new RepoSettingsStore(db)
    const one = { host: LOCAL_HOST, key: '/code/one', root: '/code/one' }
    const two = { host: LOCAL_HOST, key: '/code/two', root: '/code/two' }
    repos.setPort(one, 'traffic', 30_100)
    expect(() => {
      repos.setPort(two, 'dev', 30_100)
    }).toThrow()
    repos.setPort(one, 'dev', 32_000)
    repos.setPort(one, 'traffic', 30_101)
    expect([...repos.reservedPorts()].sort((a, b) => a - b)).toEqual([30_101, 32_000])
    expect(repos.holderOf(32_000)).toEqual({ host: LOCAL_HOST, key: '/code/one', role: 'dev' })
  })
})
