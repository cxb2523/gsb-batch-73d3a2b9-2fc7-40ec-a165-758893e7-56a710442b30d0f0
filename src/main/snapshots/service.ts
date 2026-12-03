// Checkpoint service: automatic snapshots before agent turns, manual checkpoints, safety
// snapshots before anything destructive, and previewed + confirmed restores.
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Checkpoint, ConfirmPreview } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { consumeConfirm, issueConfirm } from '../services/confirm';
import { ShadowRepo } from './shadow';

const log = logger('checkpoints');
const REF = 'refs/hive/checkpoints';
const queues = new Map<string, Promise<unknown>>();
const lastTurnSnapshot = new Map<string, number>();

let baseDirOverride: string | null = null;
export function setShadowBase(dir: string): void {
  baseDirOverride = dir;
}
function shadowBase(): string {
  return baseDirOverride ?? join(app.getPath('userData'), 'checkpoints');
}

/** Serialize all checkpoint work per folder (the shadow index is shared). */
function serial<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(root) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  queues.set(root, next);
  return next;
}

function workspaceInfo(workspaceId: string): { root: string; workspaceId: string } {
  const r = new Repos(getDb());
  const w = r.getWorkspace(workspaceId);
  const p = w && r.getProject(w.projectId);
  if (!w || !p) throw new Error('Workspace not found');
  return { root: w.worktreePath ?? p.path, workspaceId };
}

interface Row {
  id: string;
  workspace_id: string;
  session_id: string | null;
  root: string;
  sha: string;
  parent_sha: string | null;
  label: string;
  kind: Checkpoint['kind'];
  files: number;
  insertions: number;
  deletions: number;
  created_at: number;
}

const toCheckpoint = (r: Row): Checkpoint => ({
  id: r.id,
  workspaceId: r.workspace_id,
  sessionId: r.session_id,
  sha: r.sha,
  label: r.label,
  kind: r.kind,
  files: r.files,
  insertions: r.insertions,
  deletions: r.deletions,
  createdAt: r.created_at,
});

function getRow(id: string): Row {
  const r = getDb().prepare('SELECT * FROM checkpoints WHERE id = ?').get(id) as Row | undefined;
  if (!r) throw new Error('Checkpoint not found');
  return r;
}

export function listCheckpoints(q: { workspaceId?: string; sessionId?: string }): Checkpoint[] {
  const rows = q.sessionId
    ? getDb()
        .prepare(
          `SELECT * FROM checkpoints WHERE session_id = ? OR (session_id IS NULL AND workspace_id = (SELECT workspace_id FROM sessions WHERE id = ?))
           ORDER BY created_at DESC LIMIT 500`,
        )
        .all(q.sessionId, q.sessionId)
    : getDb()
        .prepare('SELECT * FROM checkpoints WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 500')
        .all(q.workspaceId ?? '');
  return (rows as Row[]).map(toCheckpoint);
}

export function createCheckpoint(opts: {
  workspaceId: string;
  sessionId?: string | null;
  kind: Checkpoint['kind'];
  label: string;
}): Promise<Checkpoint | null> {
  const { root } = workspaceInfo(opts.workspaceId);
  return serial(root, async () => {
    const repo = new ShadowRepo(shadowBase(), root);
    const info = await repo.snapshotInfo(opts.label, REF);
    // Nothing changed since the last checkpoint: don't add timeline noise. Manual checkpoints always
    // record; safety ones record unless this exact state is already in the timeline.
    if (!info.changed && opts.kind === 'turn') return null;
    if (!info.changed && opts.kind === 'safety') {
      const latest = getDb()
        .prepare('SELECT sha FROM checkpoints WHERE root = ? ORDER BY created_at DESC LIMIT 1')
        .get(root) as { sha: string } | undefined;
      if (latest?.sha === info.sha) return null;
    }
    const stat = await repo.stat(info.parent, info.sha);
    const row: Row = {
      id: randomUUID(),
      workspace_id: opts.workspaceId,
      session_id: opts.sessionId ?? null,
      root,
      sha: info.sha,
      parent_sha: info.parent,
      label: opts.label,
      kind: opts.kind,
      files: info.changed ? stat.files : 0,
      insertions: info.changed ? stat.insertions : 0,
      deletions: info.changed ? stat.deletions : 0,
      created_at: Date.now(),
    };
    getDb()
      .prepare(
        `INSERT INTO checkpoints (id, workspace_id, session_id, root, sha, parent_sha, label, kind, files, insertions, deletions, created_at)
         VALUES (@id, @workspace_id, @session_id, @root, @sha, @parent_sha, @label, @kind, @files, @insertions, @deletions, @created_at)`,
      )
      .run(row);
    const cp = toCheckpoint(row);
    emit('checkpoint:created', cp);
    return cp;
  });
}

/**
 * Called right before user input that starts an agent turn (Enter in a session). Debounced so a
 * burst of approvals does not create a checkpoint per keystroke.
 */
export async function snapshotBeforeTurn(sessionId: string, timeoutMs = 5000): Promise<void> {
  const last = lastTurnSnapshot.get(sessionId) ?? 0;
  if (Date.now() - last < 3000) return;
  lastTurnSnapshot.set(sessionId, Date.now());
  const s = new Repos(getDb()).getSession(sessionId);
  if (!s) return;
  const work = createCheckpoint({
    workspaceId: s.workspaceId,
    sessionId,
    kind: 'turn',
    label: `Before turn · ${s.name}${s.taskTitle ? ` · ${s.taskTitle}` : ''}`,
  }).catch((err) => log.warn('turn snapshot failed', { sessionId, err: (err as Error).message }));
  await Promise.race([work, new Promise((r) => setTimeout(r, timeoutMs))]);
}

/** Safety snapshot before a destructive action; throws if it cannot be taken. */
export async function safetySnapshot(workspaceId: string, label: string): Promise<void> {
  await createCheckpoint({ workspaceId, kind: 'safety', label });
}

export async function previewRestore(checkpointId: string): Promise<ConfirmPreview & { checkpointId: string }> {
  const row = getRow(checkpointId);
  return serial(row.root, async () => {
    const repo = new ShadowRepo(shadowBase(), row.root);
    const current = await repo.snapshot('preview (current state)', REF);
    const changes = await repo.changes(current, row.sha);
    const diff = await repo.diff(current, row.sha);
    const verb = { A: 'restore', M: 'revert ', D: 'delete ', R: 'rename ', T: 'retype ' } as const;
    return {
      checkpointId,
      token: issueConfirm('checkpoint:restore', { checkpointId }),
      title: changes.length
        ? `Restore ${changes.length} file${changes.length === 1 ? '' : 's'} to “${row.label}”?`
        : 'Already at this checkpoint',
      summary: changes.length
        ? `Files go back to how they were at ${new Date(row.created_at).toLocaleString()}. Files created since then are deleted. ` +
          'AgentBase takes a safety checkpoint of the current state first, so this restore can itself be undone. Ignored files (e.g. node_modules) are not affected.'
        : 'The working folder already matches this checkpoint. Nothing would change.',
      items: changes.map((c) => `${verb[c.status] ?? c.status} ${c.path}`),
      diff,
    };
  });
}

export async function restoreCheckpoint(
  checkpointId: string,
  token: string,
): Promise<{ written: number; deleted: string[] }> {
  consumeConfirm(token, 'checkpoint:restore', { checkpointId });
  const row = getRow(checkpointId);
  await safetySnapshot(row.workspace_id, `Safety: before restoring “${row.label}”`);
  return serial(row.root, async () => {
    const repo = new ShadowRepo(shadowBase(), row.root);
    if (!(await repo.exists(row.sha))) throw new Error('Checkpoint data is missing');
    const current = await repo.snapshot('restore base', REF);
    const result = await repo.restore(row.sha, current);
    log.info('restored checkpoint', { id: checkpointId, written: result.written, deleted: result.deleted.length });
    emit('checkpoint:restored', { checkpointId, workspaceId: row.workspace_id });
    return result;
  });
}

/** The checkpoint to go back to for "undo last agent turn" of a session. */
export function lastTurnCheckpoint(sessionId: string): Checkpoint {
  const r = getDb()
    .prepare("SELECT * FROM checkpoints WHERE session_id = ? AND kind = 'turn' ORDER BY created_at DESC LIMIT 1")
    .get(sessionId) as Row | undefined;
  if (!r) throw new Error('No agent turn has been checkpointed for this session yet.');
  return toCheckpoint(r);
}
