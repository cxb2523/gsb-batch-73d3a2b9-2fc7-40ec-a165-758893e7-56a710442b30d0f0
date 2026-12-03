// Transcript search (SQLite FTS5) and replay. Output is ANSI-stripped and indexed in chunks
// as it arrives; transcripts written before indexing existed are back-filled at startup.
import { existsSync, statSync } from 'node:fs';
import type { HistoryHit } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { logger } from '../log/logger';
import { onTranscript, readTranscript, transcriptPath } from '../pty/transcript';
import { stripAnsi } from '../status/detector';

const log = logger('history');
const pending = new Map<string, { text: string; ts: number }>();
let timer: NodeJS.Timeout | null = null;
const FLUSH_MS = 2000;
const CHUNK = 4000;

function meta(sessionId: string): { name: string; workspaceId: string; projectId: string } | null {
  const r = new Repos(getDb());
  const s = r.getSession(sessionId);
  const w = s && r.getWorkspace(s.workspaceId);
  return s && w ? { name: s.name, workspaceId: w.id, projectId: w.projectId } : null;
}

function insert(sessionId: string, text: string, ts: number): void {
  const m = meta(sessionId);
  if (!m || !text.trim()) return;
  getDb()
    .prepare(
      'INSERT INTO transcript_fts (text, session_id, session_name, workspace_id, project_id, ts) VALUES (?,?,?,?,?,?)',
    )
    .run(text, sessionId, m.name, m.workspaceId, m.projectId, ts);
}

function flush(): void {
  timer = null;
  const tx = getDb().transaction(() => {
    for (const [id, p] of pending) insert(id, p.text, p.ts);
  });
  try {
    tx();
  } catch (err) {
    log.warn('index flush failed', { err: (err as Error).message });
  }
  pending.clear();
}

/** Normalise terminal output into searchable text (handles carriage-return redraws). */
export function toPlain(data: string): string {
  // Resolve "\r" redraws (spinners, progress) before stripping, which removes control chars.
  return data
    .split('\n')
    .map((line) => {
      const parts = line.split('\r').map(stripAnsi);
      const lastNonEmpty = [...parts].reverse().find((p) => p.trim());
      return lastNonEmpty ?? '';
    })
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

const live = new Set<string>();

export function initHistory(): void {
  // Back-fill older transcripts first (bounded), before live indexing claims sessions.
  setImmediate(() => {
    try {
      backfill(20);
    } catch (err) {
      log.warn('backfill failed', { err: (err as Error).message });
    }
  });
  onTranscript((sessionId, t, data) => {
    if (!live.has(sessionId)) {
      live.add(sessionId);
      getDb()
        .prepare('INSERT OR IGNORE INTO transcript_index_state (session_id, indexed_bytes) VALUES (?, -1)')
        .run(sessionId);
    }
    const p = pending.get(sessionId) ?? { text: '', ts: t };
    p.text += toPlain(data);
    pending.set(sessionId, p);
    if (p.text.length >= CHUNK) {
      insert(sessionId, p.text, p.ts);
      pending.delete(sessionId);
    }
    if (!timer) timer = setTimeout(flush, FLUSH_MS);
  });
}

export function backfill(maxSessions: number): number {
  let done = 0;
  for (const s of new Repos(getDb()).listSessions()) {
    if (done >= maxSessions) break;
    const p = transcriptPath(s.id);
    if (!existsSync(p)) continue;
    const st = getDb().prepare('SELECT indexed_bytes FROM transcript_index_state WHERE session_id = ?').get(s.id) as
      { indexed_bytes: number } | undefined;
    const size = statSync(p).size;
    if (st) continue; // live indexing took over for this session
    let buf = '';
    let ts = 0;
    getDb().transaction(() => {
      for (const r of readTranscript(s.id, 8 * 1024 * 1024)) {
        if (!ts) ts = r.t;
        buf += toPlain(r.d);
        if (buf.length >= CHUNK) {
          insert(s.id, buf, ts);
          buf = '';
          ts = 0;
        }
      }
      if (buf) insert(s.id, buf, ts || Date.now());
      getDb()
        .prepare('INSERT OR REPLACE INTO transcript_index_state (session_id, indexed_bytes) VALUES (?,?)')
        .run(s.id, size);
    })();
    done++;
  }
  return done;
}

/** Turn free text into a safe FTS5 query: every term quoted, implicit AND, prefix on the last. */
export function ftsQuery(input: string): string | null {
  const terms = input
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
  if (!terms.length) return null;
  return terms.map((t, i) => `"${t}"${i === terms.length - 1 && t.length >= 2 ? '*' : ''}`).join(' ');
}

export function search(q: {
  query: string;
  projectId?: string;
  sessionId?: string;
  from?: number;
  to?: number;
  limit?: number;
}): HistoryHit[] {
  flush();
  const match = ftsQuery(q.query);
  if (!match) return [];
  const where = ['transcript_fts MATCH ?'];
  const args: unknown[] = [match];
  if (q.projectId) {
    where.push('project_id = ?');
    args.push(q.projectId);
  }
  if (q.sessionId) {
    where.push('session_id = ?');
    args.push(q.sessionId);
  }
  if (q.from) {
    where.push('CAST(ts AS INTEGER) >= ?');
    args.push(q.from);
  }
  if (q.to) {
    where.push('CAST(ts AS INTEGER) <= ?');
    args.push(q.to);
  }
  args.push(Math.min(q.limit ?? 100, 500));
  const rows = getDb()
    .prepare(
      `SELECT session_id, session_name, workspace_id, project_id, ts, snippet(transcript_fts, 0, '«', '»', '…', 16) AS snippet
       FROM transcript_fts WHERE ${where.join(' AND ')} ORDER BY rank LIMIT ?`,
    )
    .all(...args) as {
    session_id: string;
    session_name: string;
    workspace_id: string;
    project_id: string;
    ts: number;
    snippet: string;
  }[];
  return rows.map((r) => ({
    sessionId: r.session_id,
    sessionName: r.session_name,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    ts: Number(r.ts),
    snippet: r.snippet,
  }));
}

export function replay(sessionId: string): { t: number; d: string }[] {
  return readTranscript(sessionId);
}
