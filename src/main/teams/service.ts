// Agent Teams: messages and tasks between sessions of a workspace, stored in SQLite and
// delivered into a target's terminal only when it is idle. Every action is visible to the user.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session, TeamMessage, TeamTask } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { readSettings } from '../services/settings';
import { checkSend, nextDepth } from './policy';

const log = logger('teams');
const repos = () => new Repos(getDb());
const lastUserInput = new Map<string, number>();

interface MsgRow {
  id: string;
  workspace_id: string;
  from_session: string | null;
  to_session: string;
  body: string;
  depth: number;
  task_id: string | null;
  created_at: number;
  delivered_at: number | null;
  read_at: number | null;
}
const toMsg = (r: MsgRow): TeamMessage => ({
  id: r.id,
  workspaceId: r.workspace_id,
  from: r.from_session,
  to: r.to_session,
  body: r.body,
  depth: r.depth,
  taskId: r.task_id,
  createdAt: r.created_at,
  deliveredAt: r.delivered_at,
  readAt: r.read_at,
});

interface TaskRow {
  id: string;
  workspace_id: string;
  title: string;
  details: string;
  assignee_session: string | null;
  creator_session: string | null;
  status: TeamTask['status'];
  result: string | null;
  created_at: number;
  updated_at: number;
}
const toTask = (r: TaskRow): TeamTask => ({
  id: r.id,
  workspaceId: r.workspace_id,
  title: r.title,
  details: r.details,
  assignee: r.assignee_session,
  creator: r.creator_session,
  status: r.status,
  result: r.result,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function noteUserInput(sessionId: string): void {
  lastUserInput.set(sessionId, Date.now());
}

export function listMessages(workspaceId: string, limit = 2000): TeamMessage[] {
  return (
    getDb()
      .prepare('SELECT * FROM team_messages WHERE workspace_id = ? ORDER BY created_at ASC LIMIT ?')
      .all(workspaceId, limit) as MsgRow[]
  ).map(toMsg);
}

export function listTasks(workspaceId: string): TeamTask[] {
  return (
    getDb().prepare('SELECT * FROM team_tasks WHERE workspace_id = ? ORDER BY created_at').all(workspaceId) as TaskRow[]
  ).map(toTask);
}

function resolveTarget(workspaceId: string, to: string): Session {
  const sessions = repos().listSessions(workspaceId);
  const t = sessions.find((s) => s.id === to) ?? sessions.find((s) => s.name.toLowerCase() === to.trim().toLowerCase());
  if (!t) throw new Error(`No session named "${to}" in this workspace. Use list_sessions to see the team.`);
  return t;
}

export function sendMessage(
  workspaceId: string,
  from: string | null,
  to: string,
  body: string,
  taskId: string | null = null,
): TeamMessage {
  if (!body.trim()) throw new Error('Message is empty');
  if (body.length > 20_000) throw new Error('Message too long (20k characters max)');
  const target = resolveTarget(workspaceId, to);
  const s = readSettings(getDb());
  const since = from ? (lastUserInput.get(from) ?? 0) : 0;
  const recent = listMessages(workspaceId).filter((m) => m.createdAt > Date.now() - 24 * 3600_000);
  const toLike = (m: TeamMessage) => ({ from: m.from, to: m.to, depth: m.depth, createdAt: m.createdAt });
  const depth = nextDepth(from, recent.filter((m) => m.createdAt > since).map(toLike));
  const problem = checkSend(from, target.id, depth, recent.map(toLike), {
    maxDepth: s.teamMaxDepth,
    pairPerMinute: s.teamPairRatePerMin,
    now: Date.now(),
  });
  if (problem) {
    log.warn('message blocked', { from, to: target.id, problem });
    emit('team:event', { workspaceId, kind: 'blocked', text: problem });
    throw new Error(problem);
  }
  const msg: TeamMessage = {
    id: randomUUID(),
    workspaceId,
    from,
    to: target.id,
    body: body.trim(),
    depth,
    taskId,
    createdAt: Date.now(),
    deliveredAt: null,
    readAt: null,
  };
  getDb()
    .prepare(
      'INSERT INTO team_messages (id, workspace_id, from_session, to_session, body, depth, task_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(msg.id, workspaceId, from, msg.to, msg.body, depth, taskId, msg.createdAt);
  emit('team:event', { workspaceId, kind: 'message', text: '' });
  tryDeliver(target.id);
  return msg;
}

export function readMessages(sessionId: string): TeamMessage[] {
  const rows = (
    getDb()
      .prepare('SELECT * FROM team_messages WHERE to_session = ? AND read_at IS NULL ORDER BY created_at')
      .all(sessionId) as MsgRow[]
  ).map(toMsg);
  if (rows.length) {
    getDb()
      .prepare(
        'UPDATE team_messages SET read_at = ?, delivered_at = COALESCE(delivered_at, ?) WHERE to_session = ? AND read_at IS NULL',
      )
      .run(Date.now(), Date.now(), sessionId);
    emit('team:event', { workspaceId: rows[0]!.workspaceId, kind: 'read', text: '' });
  }
  return rows;
}

export function assignTask(
  workspaceId: string,
  creator: string | null,
  to: string | null,
  title: string,
  details: string,
): TeamTask {
  const assignee = to ? resolveTarget(workspaceId, to).id : null;
  const now = Date.now();
  const task: TeamTask = {
    id: randomUUID().slice(0, 8),
    workspaceId,
    title,
    details,
    assignee,
    creator,
    status: 'todo',
    result: null,
    createdAt: now,
    updatedAt: now,
  };
  getDb()
    .prepare(
      'INSERT INTO team_tasks (id, workspace_id, title, details, assignee_session, creator_session, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    )
    .run(task.id, workspaceId, title, details, assignee, creator, 'todo', now, now);
  if (assignee) {
    sendMessage(
      workspaceId,
      creator,
      assignee,
      `New task [${task.id}] ${title}\n\n${details}\n\nWhen finished, call report_result with task_id "${task.id}".`,
      task.id,
    );
  }
  emit('team:event', { workspaceId, kind: 'task', text: '' });
  return task;
}

export function updateTask(
  id: string,
  patch: { status?: TeamTask['status']; assignee?: string | null; result?: string },
): TeamTask {
  const row = getDb().prepare('SELECT * FROM team_tasks WHERE id = ?').get(id) as TaskRow | undefined;
  if (!row) throw new Error(`Unknown task ${id}`);
  getDb()
    .prepare('UPDATE team_tasks SET status = ?, assignee_session = ?, result = ?, updated_at = ? WHERE id = ?')
    .run(
      patch.status ?? row.status,
      patch.assignee === undefined ? row.assignee_session : patch.assignee,
      patch.result ?? row.result,
      Date.now(),
      id,
    );
  emit('team:event', { workspaceId: row.workspace_id, kind: 'task', text: '' });
  return toTask(getDb().prepare('SELECT * FROM team_tasks WHERE id = ?').get(id) as TaskRow);
}

export function reportResult(sessionId: string, taskId: string, summary: string): TeamTask {
  const t = updateTask(taskId, { status: 'done', result: summary });
  const from = repos().getSession(sessionId);
  if (t.creator && t.creator !== sessionId) {
    try {
      sendMessage(
        t.workspaceId,
        sessionId,
        t.creator,
        `Task [${t.id}] "${t.title}" is done (${from?.name ?? 'teammate'}):\n\n${summary}`,
        t.id,
      );
    } catch (err) {
      log.warn('could not notify task creator', { err: (err as Error).message });
    }
  }
  return t;
}

// ---------------------------------------------------------------- delivery

type Writer = (sessionId: string, text: string) => Promise<void>;
let writer: Writer | null = null;
let isIdle: (sessionId: string) => boolean = () => false;

export function configureDelivery(w: Writer, idle: (sessionId: string) => boolean): void {
  writer = w;
  isIdle = idle;
}

const delivering = new Set<string>();

/** Deliver the oldest undelivered message to an idle, non-paused session by typing it in. */
export function tryDeliver(sessionId: string): void {
  if (!writer || delivering.has(sessionId) || !isIdle(sessionId)) return;
  const s = repos().getSession(sessionId);
  if (!s || s.teamPaused) return;
  const row = getDb()
    .prepare('SELECT * FROM team_messages WHERE to_session = ? AND delivered_at IS NULL ORDER BY created_at LIMIT 1')
    .get(sessionId) as MsgRow | undefined;
  if (!row) return;
  const fromName = row.from_session ? (repos().getSession(row.from_session)?.name ?? 'a teammate') : 'the user';
  const text = `[AgentBase team message from ${fromName}] ${row.body.replace(/\r?\n/g, ' ⏎ ')}`;
  delivering.add(sessionId);
  getDb().prepare('UPDATE team_messages SET delivered_at = ? WHERE id = ?').run(Date.now(), row.id);
  void writer(sessionId, text)
    .catch((err) => {
      log.warn('delivery failed', { sessionId, err: (err as Error).message });
      getDb().prepare('UPDATE team_messages SET delivered_at = NULL WHERE id = ?').run(row.id);
    })
    .finally(() => {
      delivering.delete(sessionId);
      emit('team:event', { workspaceId: row.workspace_id, kind: 'delivered', text: '' });
    });
}

export function setTeamPaused(sessionId: string, paused: boolean): void {
  repos().updateSession(sessionId, { teamPaused: paused });
  if (!paused) tryDeliver(sessionId);
}

export function setLead(sessionId: string, mission: string | null): void {
  const r = repos();
  const s = r.getSession(sessionId);
  if (!s) throw new Error('Session not found');
  for (const other of r.listSessions(s.workspaceId))
    if (other.isLead && other.id !== sessionId) r.updateSession(other.id, { isLead: false });
  r.updateSession(sessionId, { isLead: true, mission: mission ?? '' });
}

// ---------------------------------------------------------------- instructions

export function teamInstructions(s: Session, teammates: Session[]): string {
  const roster = teammates
    .map((t) => `- ${t.name}${t.isLead ? ' (lead)' : ''}${t.taskTitle ? `: ${t.taskTitle}` : ''}`)
    .join('\n');
  const lead = s.isLead
    ? `\n## You are the team lead\n\nMission:\n\n${s.mission || '(no mission text set; ask the user)'}\n\nBreak the mission into tasks and delegate them with \`assign_task\` to teammates (by session name). Keep tasks small and independent so teammates do not edit the same files. Track progress with \`read_messages\` and integrate the results. You stay responsible for the final outcome.\n`
    : '';
  return `# AgentBase agent team

You are **${s.name}**, one of several agent sessions working in the same project, coordinated by AgentBase.
The user can read every message and task. Messages from teammates arrive in your terminal prefixed with
"[AgentBase team message from …]".

Tools (MCP server "agentbase"):
- \`list_sessions()\`: see your teammates, their status and tasks.
- \`send_message(to, text)\`: message a teammate by session name. Keep it short and actionable.
- \`read_messages()\`: read unread messages addressed to you.
- \`assign_task(to, title, details)\`: create a task for a teammate (or leave \`to\` empty for the board).
- \`report_result(task_id, summary)\`: mark a task you were given as done with a short summary.

Rules: do not start long back-and-forth conversations (AgentBase stops message chains that get too deep);
avoid editing files another session is working on; ask the user when unsure.

Team:
${roster || '(only you so far)'}
${lead}`;
}

export function writeInstructionsFile(dir: string, s: Session): string {
  const teammates = repos().listSessions(s.workspaceId);
  const file = join(dir, 'agentbase-team.md');
  writeFileSync(file, teamInstructions(s, teammates), 'utf8');
  return file;
}
