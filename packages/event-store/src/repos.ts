import type { Database } from './port.js'

export interface RepoFolder {
  readonly host: string
  readonly key: string
  readonly root: string
}

export type RepoPortRole = 'traffic' | 'dev'

export interface WorktreeSetup {
  readonly seededAt: number | null
  readonly filesCopiedAt: number | null
  readonly installStartedAt: number | null
  readonly installExit: number | null
}

export type WorktreeStep = 'seeded_at' | 'files_copied_at' | 'install_started_at'

export interface RepoTrafficSettings {
  readonly origin: string | null
  readonly access: 'loopback' | 'lan'
  readonly envVar: string | null
}

export class FolderSettingsConflictError extends Error {
  constructor(readonly canonicalRoot: string) {
    super(`${canonicalRoot} already has its own settings, so this project's cannot move there`)
    this.name = 'FolderSettingsConflictError'
  }
}

export class RepoSettingsImportError extends Error {
  constructor(readonly projectIds: readonly string[]) {
    super(
      `Moving project settings to their folders left ${String(projectIds.length)} project(s) unequal: ${projectIds.join(', ')}`
    )
    this.name = 'RepoSettingsImportError'
  }
}

export class RepoSettingsStore {
  constructor(private readonly db: Database) {}

  ready(): boolean {
    const found = this.db
      .prepare(
        `SELECT COUNT(*) AS tables FROM sqlite_master
          WHERE type = 'table' AND name IN ('repos', 'repo_ports', 'repo_settings_import')`
      )
      .get() as { tables: number }
    return found.tables === 3
  }

  importFromProjects(now: number): boolean {
    if (!this.ready()) return false
    const run = this.db.transaction((): boolean => {
      const done = this.db
        .prepare(`SELECT completed_at FROM repo_settings_import WHERE id = 1`)
        .get() as { completed_at: number } | undefined
      if (done !== undefined) return false
      this.db.exec(`
        INSERT OR IGNORE INTO repos
          (host, canonical_key, canonical_root, traffic_origin, traffic_access, traffic_env_var, run_commands)
        SELECT host, canonical_key, canonical_root, traffic_origin, traffic_access, traffic_env_var, run_commands
          FROM projects;
        INSERT OR IGNORE INTO repo_ports (port, host, canonical_key, role)
        SELECT traffic_port, host, canonical_key, 'traffic'
          FROM projects
         WHERE traffic_port IS NOT NULL;
      `)
      const unequal = this.db
        .prepare(
          `SELECT p.id
             FROM projects p
             LEFT JOIN repos r ON r.host = p.host AND r.canonical_key = p.canonical_key
             LEFT JOIN repo_ports t
                    ON t.host = p.host AND t.canonical_key = p.canonical_key AND t.role = 'traffic'
            WHERE r.canonical_key IS NULL
               OR r.canonical_root IS NOT p.canonical_root
               OR r.traffic_origin IS NOT p.traffic_origin
               OR r.traffic_access IS NOT p.traffic_access
               OR r.traffic_env_var IS NOT p.traffic_env_var
               OR r.run_commands IS NOT p.run_commands
               OR t.port IS NOT p.traffic_port`
        )
        .all() as { id: string }[]
      if (unequal.length > 0) throw new RepoSettingsImportError(unequal.map((row) => row.id))
      this.db
        .prepare(`INSERT INTO repo_settings_import (id, completed_at) VALUES (1, @now)`)
        .run({ now })
      return true
    })
    return run()
  }

  setRunCommands(folder: RepoFolder, runCommands: string | null): void {
    this.db
      .prepare(
        `INSERT INTO repos (host, canonical_key, canonical_root, run_commands)
         VALUES (@host, @key, @root, @runCommands)
         ON CONFLICT (host, canonical_key)
         DO UPDATE SET canonical_root = excluded.canonical_root, run_commands = excluded.run_commands`
      )
      .run({ ...folder, runCommands })
  }

  setTraffic(folder: RepoFolder, settings: RepoTrafficSettings): void {
    this.db
      .prepare(
        `INSERT INTO repos (host, canonical_key, canonical_root, traffic_origin, traffic_access, traffic_env_var)
         VALUES (@host, @key, @root, @origin, @access, @envVar)
         ON CONFLICT (host, canonical_key)
         DO UPDATE SET canonical_root = excluded.canonical_root,
                       traffic_origin = excluded.traffic_origin,
                       traffic_access = excluded.traffic_access,
                       traffic_env_var = excluded.traffic_env_var`
      )
      .run({ ...folder, ...settings })
  }

  setPort(folder: RepoFolder, role: RepoPortRole, port: number | null): void {
    const run = this.db.transaction((): void => {
      this.db
        .prepare(
          `DELETE FROM repo_ports WHERE host = @host AND canonical_key = @key AND role = @role`
        )
        .run({ host: folder.host, key: folder.key, role })
      if (port === null) return
      this.db
        .prepare(
          `INSERT INTO repo_ports (port, host, canonical_key, role)
           VALUES (@port, @host, @key, @role)`
        )
        .run({ port, host: folder.host, key: folder.key, role })
    })
    run()
  }

  holderOf(port: number): {
    readonly host: string
    readonly key: string
    readonly role: RepoPortRole
  } | null {
    const row = this.db
      .prepare(`SELECT host, canonical_key, role FROM repo_ports WHERE port = @port`)
      .get({ port }) as { host: string; canonical_key: string; role: RepoPortRole } | undefined
    return row === undefined ? null : { host: row.host, key: row.canonical_key, role: row.role }
  }

  holdsSettings(host: string, key: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM repos WHERE host = @host AND canonical_key = @key
         UNION ALL
         SELECT 1 AS found FROM repo_ports WHERE host = @host AND canonical_key = @key
         LIMIT 1`
      )
      .get({ host, key })
    return row !== undefined
  }

  keysOn(host: string): string[] {
    const setup = this.setupReady()
      ? `UNION
         SELECT canonical_key FROM repo_setup WHERE host = @host`
      : ''
    const rows = this.db
      .prepare(
        `SELECT canonical_key FROM repos WHERE host = @host
         UNION
         SELECT canonical_key FROM repo_ports WHERE host = @host
         ${setup}`
      )
      .all({ host }) as { canonical_key: string }[]
    return rows.map((row) => row.canonical_key)
  }

  rootOf(host: string, key: string): string | null {
    const row = this.db
      .prepare(`SELECT canonical_root FROM repos WHERE host = @host AND canonical_key = @key`)
      .get({ host, key }) as { canonical_root: string } | undefined
    return row?.canonical_root ?? null
  }

  reservedPorts(): ReadonlySet<number> {
    const rows = this.db.prepare(`SELECT port FROM repo_ports`).all() as { port: number }[]
    return new Set(rows.map((row) => row.port))
  }

  move(host: string, fromKey: string, to: { readonly key: string; readonly root: string }): void {
    if (fromKey !== to.key && this.setupReady()) {
      this.db
        .prepare(
          `UPDATE OR IGNORE repo_setup SET canonical_key = @toKey
            WHERE host = @host AND canonical_key = @fromKey`
        )
        .run({ host, fromKey, toKey: to.key })
    }
    if (fromKey !== to.key) {
      if (!this.holdsSettings(host, fromKey)) return
      if (this.holdsSettings(host, to.key)) throw new FolderSettingsConflictError(to.root)
      this.db
        .prepare(
          `UPDATE repo_ports SET canonical_key = @toKey
            WHERE host = @host AND canonical_key = @fromKey`
        )
        .run({ host, fromKey, toKey: to.key })
    }
    this.db
      .prepare(
        `UPDATE repos SET canonical_key = @toKey, canonical_root = @root
          WHERE host = @host AND canonical_key = @fromKey`
      )
      .run({ host, fromKey, toKey: to.key, root: to.root })
  }

  copy(host: string, fromKey: string, to: { readonly key: string; readonly root: string }): void {
    if (fromKey === to.key || !this.holdsSettings(host, fromKey)) return
    if (this.holdsSettings(host, to.key)) throw new FolderSettingsConflictError(to.root)
    this.db
      .prepare(
        `INSERT INTO repos (host, canonical_key, canonical_root, traffic_origin, traffic_access,
                            traffic_env_var, run_commands)
         SELECT host, @toKey, @root, traffic_origin, traffic_access, traffic_env_var, run_commands
           FROM repos
          WHERE host = @host AND canonical_key = @fromKey`
      )
      .run({ host, fromKey, toKey: to.key, root: to.root })
  }

  setupReady(): boolean {
    const found = this.db
      .prepare(
        `SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'repo_setup'`
      )
      .get() as { tables: number }
    return found.tables === 1
  }

  setupOf(host: string, key: string): WorktreeSetup {
    const row = this.db
      .prepare(
        `SELECT seeded_at, files_copied_at, install_started_at, install_exit
           FROM repo_setup WHERE host = @host AND canonical_key = @key`
      )
      .get({ host, key }) as
      | {
          seeded_at: number | null
          files_copied_at: number | null
          install_started_at: number | null
          install_exit: number | null
        }
      | undefined
    return {
      seededAt: row?.seeded_at ?? null,
      filesCopiedAt: row?.files_copied_at ?? null,
      installStartedAt: row?.install_started_at ?? null,
      installExit: row?.install_exit ?? null,
    }
  }

  markSetup(host: string, key: string, step: WorktreeStep, now: number): void {
    this.db
      .prepare(
        `INSERT INTO repo_setup (host, canonical_key, ${step}) VALUES (@host, @key, @now)
         ON CONFLICT (host, canonical_key) DO UPDATE SET ${step} = excluded.${step}`
      )
      .run({ host, key, now })
  }

  seed(host: string, fromKey: string, to: { readonly key: string; readonly root: string }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO repos (host, canonical_key, canonical_root, traffic_origin,
                                      traffic_access, traffic_env_var, run_commands)
         SELECT host, @toKey, @root, traffic_origin, traffic_access, traffic_env_var, run_commands
           FROM repos
          WHERE host = @host AND canonical_key = @fromKey`
      )
      .run({ host, fromKey, toKey: to.key, root: to.root })
  }

  portOf(host: string, key: string, role: RepoPortRole): number | null {
    const row = this.db
      .prepare(
        `SELECT port FROM repo_ports WHERE host = @host AND canonical_key = @key AND role = @role`
      )
      .get({ host, key, role }) as { port: number } | undefined
    return row?.port ?? null
  }

  forget(host: string, key: string): void {
    if (this.setupReady()) {
      this.db
        .prepare(`DELETE FROM repo_setup WHERE host = @host AND canonical_key = @key`)
        .run({ host, key })
    }
    this.db
      .prepare(`DELETE FROM repo_ports WHERE host = @host AND canonical_key = @key`)
      .run({ host, key })
    this.db
      .prepare(`DELETE FROM repos WHERE host = @host AND canonical_key = @key`)
      .run({ host, key })
  }
}
