// Compare mode: the same prompt to N models in parallel, each in its own git worktree and
// session; side-by-side diffs; apply the chosen result to the base workspace.
import { randomUUID } from 'node:crypto';
import type { CompareEntry, CompareRun } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { git } from '../git/gitService';
import { createWorktree, removeWorktree } from '../git/worktrees';
import { Providers } from '../providers/profiles';
import { addAllowedRoot } from '../services/projectGuard';
import { closeSession, startSession } from '../services/sessions';
import { safetySnapshot } from '../snapshots/service';
import * as Teams from '../teams/service';
import { run } from '../util/exec';

const repos = () => new Repos(getDb());

export function listRuns(projectId: string): CompareRun[] {
  const runs = getDb()
    .prepare('SELECT * FROM compare_runs WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId) as {
    id: string;
    project_id: string;
    base_workspace_id: string;
    prompt: string;
    created_at: number;
    applied_entry: string | null;
  }[];
  return runs.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    baseWorkspaceId: r.base_workspace_id,
    prompt: r.prompt,
    createdAt: r.created_at,
    appliedEntry: r.applied_entry,
    entries: (
      getDb().prepare('SELECT * FROM compare_entries WHERE run_id = ?').all(r.id) as {
        id: string;
        run_id: string;
        workspace_id: string;
        session_id: string;
        provider_id: string | null;
        model_id: string | null;
        label: string;
      }[]
    ).map((e): CompareEntry => ({
      id: e.id,
      runId: e.run_id,
      workspaceId: e.workspace_id,
      sessionId: e.session_id,
      providerId: e.provider_id,
      modelId: e.model_id,
      label: e.label,
    })),
  }));
}

export async function startCompare(opts: {
  baseWorkspaceId: string;
  prompt: string;
  adapterId: string;
  command?: string;
  args?: string[];
  models: { providerId: string; modelId: string }[];
}): Promise<CompareRun> {
  const r = repos();
  const base = r.getWorkspace(opts.baseWorkspaceId);
  const project = base && r.getProject(base.projectId);
  if (!base || !project) throw new Error('Workspace not found');
  if (opts.models.length < 1 || opts.models.length > 6) throw new Error('Compare 1–6 models');
  const runId = randomUUID();
  const stamp = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '');
  getDb()
    .prepare('INSERT INTO compare_runs (id, project_id, base_workspace_id, prompt, created_at) VALUES (?,?,?,?,?)')
    .run(runId, project.id, base.id, opts.prompt, Date.now());
  const pv = new Providers(getDb());
  for (const [i, m] of opts.models.entries()) {
    const label = `${m.modelId}`.slice(0, 40);
    const ws = r.createWorkspace(project.id, `compare ${stamp} · ${label}`);
    const wt = await createWorktree(project.path, `compare-${stamp}-${i + 1}`);
    r.updateWorkspace(ws.id, { worktreePath: wt.path, branch: wt.branch, modelMode: 'gateway' });
    addAllowedRoot(wt.path);
    pv.setChain(ws.id, [m]); // exactly this model, no fallback, so results are comparable
    const s = r.createSession({
      workspaceId: ws.id,
      adapterId: opts.adapterId,
      namePrefix: opts.adapterId === 'custom' ? 'compare' : opts.adapterId,
      taskTitle: `Compare: ${label}`,
      cwd: wt.path,
      command: opts.command ?? null,
      args: opts.args ?? [],
    });
    getDb()
      .prepare(
        'INSERT INTO compare_entries (id, run_id, workspace_id, session_id, provider_id, model_id, label) VALUES (?,?,?,?,?,?,?)',
      )
      .run(randomUUID(), runId, ws.id, s.id, m.providerId, m.modelId, label);
    // The prompt is queued like a user message and typed in when the agent is first idle.
    Teams.sendMessage(ws.id, null, s.id, opts.prompt);
    await startSession(s.id);
  }
  emit('data:changed', { reason: 'compare' });
  return listRuns(project.id).find((x) => x.id === runId)!;
}

/** Everything the entry's session changed in its worktree (tracked + untracked) as a patch. */
export async function entryDiff(entryId: string): Promise<string> {
  const e = getDb().prepare('SELECT workspace_id FROM compare_entries WHERE id = ?').get(entryId) as
    { workspace_id: string } | undefined;
  const ws = e && repos().getWorkspace(e.workspace_id);
  if (!ws?.worktreePath) throw new Error('Comparison workspace not found');
  const g = git(ws.worktreePath);
  await g.raw(['add', '--all']); // the worktree belongs to AgentBase's comparison, staging there is safe
  return g.raw(['diff', '--cached', '--no-color', '--binary', 'HEAD']);
}

/** Apply the chosen entry's changes to the base workspace (after a safety checkpoint). */
export async function applyEntry(entryId: string): Promise<void> {
  const row = getDb().prepare('SELECT run_id FROM compare_entries WHERE id = ?').get(entryId) as
    { run_id: string } | undefined;
  if (!row) throw new Error('Entry not found');
  const runRow = getDb().prepare('SELECT base_workspace_id FROM compare_runs WHERE id = ?').get(row.run_id) as {
    base_workspace_id: string;
  };
  const r = repos();
  const base = r.getWorkspace(runRow.base_workspace_id);
  const project = base && r.getProject(base.projectId);
  if (!base || !project) throw new Error('Base workspace not found');
  const patch = await entryDiff(entryId);
  if (!patch.trim()) throw new Error('This model made no changes');
  await safetySnapshot(base.id, 'Safety: before applying a compare result');
  const root = base.worktreePath ?? project.path;
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-apply-'));
  const file = join(dir, 'result.patch');
  writeFileSync(file, patch);
  try {
    const res = await run('git', ['apply', '--3way', '--whitespace=nowarn', file], { cwd: root, timeoutMs: 120_000 });
    if (res.code !== 0)
      throw new Error(`Could not apply cleanly: ${res.stderr.trim().split('\n').slice(-3).join(' ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  getDb().prepare('UPDATE compare_runs SET applied_entry = ? WHERE id = ?').run(entryId, row.run_id);
  emit('data:changed', { reason: 'compare-applied' });
}

/** Stop sessions, remove the comparison worktrees and workspaces. Branches are kept. */
export async function discardRun(runId: string): Promise<void> {
  const runs = getDb().prepare('SELECT project_id FROM compare_runs WHERE id = ?').get(runId) as
    { project_id: string } | undefined;
  if (!runs) return;
  const project = repos().getProject(runs.project_id);
  const entries = getDb().prepare('SELECT * FROM compare_entries WHERE run_id = ?').all(runId) as {
    workspace_id: string;
    session_id: string;
  }[];
  for (const e of entries) {
    closeSession(e.session_id);
    const ws = repos().getWorkspace(e.workspace_id);
    if (ws?.worktreePath && project) {
      await safetySnapshot(ws.id, 'Safety: before discarding a comparison').catch(() => undefined);
      await removeWorktree(project.path, ws.worktreePath, true).catch(() => undefined);
    }
    repos().deleteWorkspace(e.workspace_id);
  }
  getDb().prepare('DELETE FROM compare_runs WHERE id = ?').run(runId);
  emit('data:changed', { reason: 'compare-discarded' });
}
