// File claims: watch workspace roots while sessions run, attribute changes to sessions, record
// touches and raise conflict warnings when two sessions edit the same file.
import { randomUUID } from 'node:crypto';
import { relative, sep } from 'node:path';
import type { FSWatcher } from 'chokidar';
import type { Conflict } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { ptys } from '../pty/ptyManager';
import { isIgnored } from '../fs/fileTree';
import { attribute, conflictFor, type Touch } from './attribution';
import { statusTracker } from '../status/tracker';

const log = logger('claims');
const WINDOW_MS = 30 * 60_000;
const lastActivity = new Map<string, number>();
const watchers = new Map<string, FSWatcher>();

export function rootOfSession(sessionId: string): string | null {
  const r = new Repos(getDb());
  const s = r.getSession(sessionId);
  const w = s && r.getWorkspace(s.workspaceId);
  const p = w && r.getProject(w.projectId);
  return w && p ? (w.worktreePath ?? p.path) : null;
}

export function rootOfWorkspace(workspaceId: string): string {
  const r = new Repos(getDb());
  const w = r.getWorkspace(workspaceId);
  const p = w && r.getProject(w.projectId);
  if (!w || !p) throw new Error('Workspace not found');
  return w.worktreePath ?? p.path;
}

function sessionsInRoot(root: string) {
  const r = new Repos(getDb());
  return r.listSessions().filter((s) => rootOfSession(s.id) === root);
}

export function touchesFor(root: string, path: string): Touch[] {
  return (
    getDb()
      .prepare('SELECT session_id, first_ts, last_ts, certain FROM file_touches WHERE root = ? AND path = ?')
      .all(root, path) as { session_id: string; first_ts: number; last_ts: number; certain: number }[]
  ).map((r) => ({ sessionId: r.session_id, firstTs: r.first_ts, lastTs: r.last_ts, certain: !!r.certain }));
}

export function touchedSessionIds(root: string, path: string): string[] {
  return touchesFor(root, path).map((t) => t.sessionId);
}

export function sessionFiles(sessionId: string): { path: string; lastTs: number }[] {
  return getDb()
    .prepare('SELECT path, last_ts AS lastTs FROM file_touches WHERE session_id = ? ORDER BY last_ts DESC')
    .all(sessionId) as { path: string; lastTs: number }[];
}

function recordTouch(root: string, path: string, sessionId: string, ts: number, certain: boolean): void {
  getDb()
    .prepare(
      `INSERT INTO file_touches (root, path, session_id, first_ts, last_ts, count, certain) VALUES (?,?,?,?,?,1,?)
       ON CONFLICT(root, path, session_id) DO UPDATE SET last_ts = excluded.last_ts, count = count + 1,
         certain = MAX(certain, excluded.certain)`,
    )
    .run(root, path, sessionId, ts, ts, certain ? 1 : 0);
}

export function listConflicts(openOnly = true): Conflict[] {
  return (
    getDb()
      .prepare(
        `SELECT * FROM conflicts ${openOnly ? 'WHERE resolved_at IS NULL' : ''} ORDER BY detected_at DESC LIMIT 200`,
      )
      .all() as {
      id: string;
      root: string;
      path: string;
      session_ids_json: string;
      kind: 'overlap' | 'claim';
      detected_at: number;
      resolved_at: number | null;
    }[]
  ).map((r) => ({
    id: r.id,
    root: r.root,
    path: r.path,
    sessionIds: JSON.parse(r.session_ids_json) as string[],
    kind: r.kind,
    detectedAt: r.detected_at,
    resolvedAt: r.resolved_at,
  }));
}

export function resolveConflict(id: string): void {
  getDb().prepare('UPDATE conflicts SET resolved_at = ? WHERE id = ?').run(Date.now(), id);
  emit('claims:changed', { root: '' });
}

/** Forget touches of files that are clean again (committed or reverted). */
export function pruneClean(root: string, dirtyPaths: Set<string>): void {
  const rows = getDb().prepare('SELECT DISTINCT path FROM file_touches WHERE root = ?').all(root) as { path: string }[];
  const del = getDb().prepare('DELETE FROM file_touches WHERE root = ? AND path = ?');
  const resolve = getDb().prepare(
    'UPDATE conflicts SET resolved_at = ? WHERE root = ? AND path = ? AND resolved_at IS NULL',
  );
  for (const r of rows) {
    if (!dirtyPaths.has(r.path)) {
      del.run(root, r.path);
      resolve.run(Date.now(), root, r.path);
    }
  }
}

export function onFileChanged(root: string, rel: string, ts = Date.now()): void {
  const sessions = sessionsInRoot(root).map((s) => ({
    id: s.id,
    status: s.status,
    lastActivity: lastActivity.get(s.id) ?? 0,
  }));
  const { ids, certain } = attribute(ts, sessions, {
    path: rel,
    recentText: (id) => recentTextFor(id, ts - 3000),
  });
  if (!ids.length) return;
  const workspaceClaims = new Repos(getDb())
    .listWorkspaces()
    .some((w) => w.claimsEnabled && rootOfWorkspace(w.id) === root);
  for (const id of ids) {
    const previous = touchesFor(root, rel);
    recordTouch(root, rel, id, ts, certain);
    const c = conflictFor(id, certain, ts, previous, { claimsEnabled: workspaceClaims, windowMs: WINDOW_MS });
    if (!c) continue;
    const sessionIds = [...new Set([...c.others, id])];
    const open = listConflicts().find((x) => x.root === root && x.path === rel);
    if (open && sessionIds.every((s) => open.sessionIds.includes(s))) continue;
    const conflict: Conflict = {
      id: randomUUID(),
      root,
      path: rel,
      sessionIds,
      kind: c.kind,
      detectedAt: ts,
      resolvedAt: null,
    };
    getDb()
      .prepare('INSERT INTO conflicts (id, root, path, session_ids_json, kind, detected_at) VALUES (?,?,?,?,?,?)')
      .run(conflict.id, root, rel, JSON.stringify(sessionIds), c.kind, ts);
    log.warn('file conflict', { path: rel, sessions: sessionIds, kind: c.kind });
    emit('conflict:detected', conflict);
  }
  emit('claims:changed', { root });
}

async function watch(root: string): Promise<void> {
  if (watchers.has(root)) return;
  const { watch: chokidarWatch } = await import('chokidar');
  const w = chokidarWatch(root, {
    ignoreInitial: true,
    ignored: (p: string) => {
      const rel = relative(root, p).split(sep).join('/');
      if (!rel) return false;
      if (rel === '.git' || rel.startsWith('.git/') || rel.includes('node_modules')) return true;
      try {
        return isIgnored(root, rel);
      } catch {
        return false;
      }
    },
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
  });
  const handler = (p: string) => {
    const rel = relative(root, p).split(sep).join('/');
    if (rel && !rel.startsWith('..')) onFileChanged(root, rel);
  };
  w.on('add', handler).on('change', handler).on('unlink', handler);
  w.on('error', (err) => log.warn('watcher error', { root, err: String(err) }));
  watchers.set(root, w);
  log.info('watching', { root });
}

async function unwatchIfIdle(root: string): Promise<void> {
  if (sessionsInRoot(root).some((s) => ptys.isRunning(s.id))) return;
  const w = watchers.get(root);
  watchers.delete(root);
  await w?.close();
}

export function initClaims(): void {
  ptys.on('data', (id) => lastActivity.set(id, Date.now()));
  ptys.on('exit', (id) => {
    const root = rootOfSession(id);
    if (root) setTimeout(() => void unwatchIfIdle(root), 10_000);
  });
}

export function onSessionStarted(sessionId: string): void {
  lastActivity.set(sessionId, Date.now());
  const root = rootOfSession(sessionId);
  if (root) void watch(root).catch((err) => log.warn('watch failed', { root, err: String(err) }));
}

export async function stopAllWatchers(): Promise<void> {
  await Promise.all([...watchers.values()].map((w) => w.close()));
  watchers.clear();
}

export function noteActivity(sessionId: string): void {
  lastActivity.set(sessionId, Date.now());
}

// Chat sessions have no terminal output: their tool calls ("edit src/app.ts") stand in for it.
const chatText = new Map<string, { t: number; text: string }[]>();

export function noteChatText(sessionId: string, text: string): void {
  const now = Date.now();
  lastActivity.set(sessionId, now);
  const list = (chatText.get(sessionId) ?? []).filter((x) => now - x.t < 15_000);
  list.push({ t: now, text });
  chatText.set(sessionId, list.slice(-50));
}

function recentTextFor(sessionId: string, since: number): string {
  const chat = (chatText.get(sessionId) ?? []).filter((x) => x.t >= since).map((x) => x.text);
  return [statusTracker.recentText(sessionId, since), ...chat].join('\n');
}
