import SqliteDatabase from 'better-sqlite3'

export const openDatabase = (path: string): SqliteDatabase.Database => {
  const db = new SqliteDatabase(path)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS folders (
          id TEXT PRIMARY KEY,
          parent_id TEXT,
          parent_key TEXT NOT NULL,
          name TEXT NOT NULL,
          name_lower TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          sort_order INTEGER,
          deleted_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS folders_unique_name ON folders(parent_key, name_lower);
        CREATE INDEX IF NOT EXISTS folders_parent ON folders(parent_key);
        CREATE INDEX IF NOT EXISTS folders_deleted ON folders(deleted_at);
        CREATE TABLE IF NOT EXISTS files (
          id TEXT PRIMARY KEY,
          folder_id TEXT,
          folder_key TEXT NOT NULL,
          name TEXT NOT NULL,
          name_lower TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          blob_sha256 TEXT,
          inline_content TEXT,
          preview TEXT,
          search_text TEXT NOT NULL,
          revision INTEGER NOT NULL,
          content_revision INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          sort_order INTEGER,
          deleted_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS files_unique_name ON files(folder_key, name_lower);
        CREATE INDEX IF NOT EXISTS files_folder ON files(folder_key);
        CREATE INDEX IF NOT EXISTS files_updated ON files(updated_at);
        CREATE INDEX IF NOT EXISTS files_deleted ON files(deleted_at);
        CREATE INDEX IF NOT EXISTS files_blob ON files(blob_sha256);
        CREATE TABLE IF NOT EXISTS file_versions (
          version_id INTEGER PRIMARY KEY AUTOINCREMENT,
          file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          content_revision INTEGER NOT NULL,
          inline_content TEXT,
          blob_sha256 TEXT,
          size_bytes INTEGER NOT NULL,
          written_by TEXT NOT NULL,
          agent_id TEXT,
          conversation_id TEXT,
          saved_at TEXT NOT NULL,
          UNIQUE(file_id, content_revision)
        );
        CREATE INDEX IF NOT EXISTS file_versions_blob ON file_versions(blob_sha256);
        CREATE TABLE IF NOT EXISTS notebook_assets (
          notebook_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL,
          blob_sha256 TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          content_type TEXT NOT NULL,
          pending_delete INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(notebook_id, asset_id)
        );
        CREATE INDEX IF NOT EXISTS notebook_assets_blob ON notebook_assets(blob_sha256);
      `)
      const version = db
        .prepare<[string], { value: string }>('SELECT value FROM meta WHERE key = ?')
        .get('schema_version')
      if (version && version.value !== '1' && version.value !== '2')
        throw new Error('unsupported drive schema version')
      const columns = db.prepare<[], { name: string }>('PRAGMA table_info(notebook_assets)').all()
      if (!columns.some((column) => column.name === 'pending_delete')) {
        db.exec('ALTER TABLE notebook_assets ADD COLUMN pending_delete INTEGER NOT NULL DEFAULT 0')
      }
      db.prepare(
        `INSERT INTO meta(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run('schema_version', '2')
    }).immediate()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
