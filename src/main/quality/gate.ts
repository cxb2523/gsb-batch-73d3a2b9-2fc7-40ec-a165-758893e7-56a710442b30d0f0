// Quality gate: per-project commands (tests / lint / typecheck) that run automatically when a
// session goes idle after it changed files. Commands are the user's own configuration, run as
// argument arrays without a shell, never anything taken from model output.
import { randomUUID } from 'node:crypto';
import type { QualityRun, QualityStep, QualityStepResult } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { readSettings } from '../services/settings';
import { run } from '../util/exec';

const log = logger('quality');
const running = new Set<string>();
const MAX_OUTPUT = 20_000;

interface Row {
  id: string;
  session_id: string;
  workspace_id: string;
  started_at: number;
  finished_at: number | null;
  passed: number | null;
  results_json: string;
}
const toRun = (r: Row): QualityRun => ({
  id: r.id,
  sessionId: r.session_id,
  workspaceId: r.workspace_id,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  passed: r.passed === null ? null : !!r.passed,
  results: JSON.parse(r.results_json) as QualityStepResult[],
});

export function latestRun(sessionId: string): QualityRun | null {
  const r = getDb()
    .prepare('SELECT * FROM quality_runs WHERE session_id = ? ORDER BY started_at DESC LIMIT 1')
    .get(sessionId) as Row | undefined;
  return r ? toRun(r) : null;
}

export function latestRuns(workspaceId: string): QualityRun[] {
  return (
    getDb()
      .prepare(
        `SELECT q.* FROM quality_runs q JOIN (SELECT session_id, MAX(started_at) AS m FROM quality_runs WHERE workspace_id = ? GROUP BY session_id) x
         ON q.session_id = x.session_id AND q.started_at = x.m`,
      )
      .all(workspaceId) as Row[]
  ).map(toRun);
}

/** Tail of combined output, so a failing step stays readable and bounded. */
export function tail(s: string, max = MAX_OUTPUT): string {
  return s.length > max ? `…(${s.length - max} characters omitted)\n${s.slice(-max)}` : s;
}

/** Did the session change any file since its last gate run? */
export function changedSinceLastRun(sessionId: string): boolean {
  const last = latestRun(sessionId);
  const since = last?.startedAt ?? 0;
  const r = getDb().prepare('SELECT MAX(last_ts) AS t FROM file_touches WHERE session_id = ?').get(sessionId) as {
    t: number | null;
  };
  return !!r.t && r.t > since;
}

export async function runGate(sessionId: string, reason: 'idle' | 'manual'): Promise<QualityRun | null> {
  const repos = new Repos(getDb());
  const s = repos.getSession(sessionId);
  const ws = s && repos.getWorkspace(s.workspaceId);
  const project = ws && repos.getProject(ws.projectId);
  if (!s || !ws || !project) return null;
  const steps = repos.getQualityGate(project.id) as QualityStep[];
  if (!steps.length) {
    if (reason === 'manual')
      throw new Error('No quality gate configured for this project (project menu → Quality gate…).');
    return null;
  }
  if (running.has(sessionId)) return null;
  running.add(sessionId);
  const id = randomUUID();
  const started = Date.now();
  getDb()
    .prepare('INSERT INTO quality_runs (id, session_id, workspace_id, started_at) VALUES (?,?,?,?)')
    .run(id, sessionId, ws.id, started);
  emit('quality:result', toRun(getDb().prepare('SELECT * FROM quality_runs WHERE id = ?').get(id) as Row));
  const results: QualityStepResult[] = [];
  let passed = true;
  try {
    for (const step of steps) {
      const t0 = Date.now();
      const r = await run(step.command, step.args, { cwd: ws.worktreePath ?? project.path, timeoutMs: 10 * 60_000 });
      results.push({
        name: step.name,
        code: r.code,
        durationMs: Date.now() - t0,
        output: tail(`${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`),
      });
      if (r.code !== 0) {
        passed = false;
        break; // later steps usually depend on earlier ones
      }
    }
  } catch (err) {
    passed = false;
    results.push({ name: 'gate', code: -1, durationMs: 0, output: (err as Error).message });
  } finally {
    running.delete(sessionId);
  }
  getDb()
    .prepare('UPDATE quality_runs SET finished_at = ?, passed = ?, results_json = ? WHERE id = ?')
    .run(Date.now(), passed ? 1 : 0, JSON.stringify(results), id);
  const out = toRun(getDb().prepare('SELECT * FROM quality_runs WHERE id = ?').get(id) as Row);
  log.info('quality gate finished', { sessionId, passed, steps: results.map((r) => `${r.name}:${r.code}`) });
  emit('quality:result', out);
  return out;
}

/** Called when a session becomes idle. */
export function onSessionIdle(sessionId: string): void {
  if (!readSettings(getDb()).qualityGateOnIdle) return;
  if (!changedSinceLastRun(sessionId)) return;
  void runGate(sessionId, 'idle').catch((err) => log.warn('gate failed to run', { err: (err as Error).message }));
}

/** A concise failure report the user can choose to send to the agent. */
export function failureReport(r: QualityRun): string {
  const failed = r.results.find((x) => x.code !== 0);
  if (!failed) return '';
  const lines = failed.output
    .split('\n')
    .filter((l) => l.trim())
    .slice(-40)
    .join('\n');
  return `The quality gate step "${failed.name}" failed (exit code ${failed.code}). Please fix the problems below, then stop when the step passes:\n\n${lines}`;
}
