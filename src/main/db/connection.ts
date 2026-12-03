import Database from 'better-sqlite3';
import { migrations as defaultMigrations, type Migration } from './migrations';

export type DB = Database.Database;

let db: DB | null = null;

export function openDatabase(file: string, list: Migration[] = defaultMigrations): DB {
  const conn = new Database(file);
  conn.pragma('journal_mode = WAL');
  conn.pragma('foreign_keys = ON');
  conn.pragma('busy_timeout = 5000');
  migrate(conn, list);
  return conn;
}

/** Apply pending migrations in order, each in its own transaction. Returns applied versions. */
export function migrate(conn: DB, list: Migration[]): number[] {
  conn.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)',
  );
  const applied = new Set(
    (conn.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  const sorted = [...list].sort((a, b) => a.version - b.version);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.version === sorted[i - 1]!.version) {
      throw new Error(`Duplicate migration version ${sorted[i]!.version}`);
    }
  }
  const done: number[] = [];
  for (const m of sorted) {
    if (applied.has(m.version)) continue;
    conn.transaction(() => {
      conn.exec(m.sql);
      conn
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(m.version, m.name, Date.now());
    })();
    done.push(m.version);
  }
  return done;
}

export function setDb(conn: DB): void {
  db = conn;
}

export function getDb(): DB {
  if (!db) throw new Error('Database not initialised');
  return db;
}
