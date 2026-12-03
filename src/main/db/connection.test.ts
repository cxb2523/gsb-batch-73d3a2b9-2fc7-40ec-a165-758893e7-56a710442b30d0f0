import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from './connection';
import { migrations } from './migrations';

describe('migrations', () => {
  it('applies all migrations once and is idempotent', () => {
    const db = openDatabase(':memory:');
    const versions = (
      db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]
    ).map((r) => r.version);
    expect(versions).toEqual(migrations.map((m) => m.version).sort((a, b) => a - b));
    expect(migrate(db, migrations)).toEqual([]);
  });

  it('rolls back a failing migration', () => {
    const db = openDatabase(':memory:', []);
    expect(() =>
      migrate(db, [{ version: 1, name: 'bad', sql: 'CREATE TABLE ok (id INTEGER); CREATE TABLE broken (' }]),
    ).toThrow();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ok'").all();
    expect(tables).toHaveLength(0);
  });

  it('rejects duplicate versions', () => {
    const db = openDatabase(':memory:', []);
    expect(() =>
      migrate(db, [
        { version: 1, name: 'a', sql: '' },
        { version: 1, name: 'b', sql: '' },
      ]),
    ).toThrow(/Duplicate/);
  });

  it('cascades deletes from projects to sessions', () => {
    const db = openDatabase(':memory:');
    const t = Date.now();
    db.prepare('INSERT INTO projects (id,name,path,created_at) VALUES (?,?,?,?)').run('p', 'p', '/p', t);
    db.prepare('INSERT INTO workspaces (id,project_id,name,created_at) VALUES (?,?,?,?)').run('w', 'p', 'w', t);
    db.prepare(
      'INSERT INTO sessions (id,workspace_id,adapter_id,name,cwd,created_at,last_active_at) VALUES (?,?,?,?,?,?,?)',
    ).run('s', 'w', 'opencode', 's', '/p', t, t);
    db.prepare('DELETE FROM projects WHERE id = ?').run('p');
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });
});
