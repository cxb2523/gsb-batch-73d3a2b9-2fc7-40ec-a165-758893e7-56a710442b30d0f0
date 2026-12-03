import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { startSession } from '../services/sessions';
import { getAdapter } from '../adapters/registry';
import * as T from '../teams/service';
import { emit, handle } from './router';

export function registerTeamHandlers(): void {
  handle('team:messages', ({ workspaceId }) => T.listMessages(workspaceId));
  handle('team:tasks', ({ workspaceId }) => T.listTasks(workspaceId));
  // Messages injected by the user ("as user"): depth 0, never rate-limited.
  handle('team:send', ({ workspaceId, to, text }) => T.sendMessage(workspaceId, null, to, text));
  handle('team:assign', ({ workspaceId, to, title, details }) => T.assignTask(workspaceId, null, to, title, details));
  handle('team:updateTask', ({ id, ...patch }) => T.updateTask(id, patch));
  handle('team:setLead', ({ sessionId, mission }) => {
    T.setLead(sessionId, mission);
    emit('data:changed', { reason: 'lead' });
  });
  handle('team:pause', ({ sessionId, paused }) => {
    T.setTeamPaused(sessionId, paused);
    emit('data:changed', { reason: 'team-pause' });
  });

  handle('team:spawnForTask', async ({ taskId, adapterId }) => {
    const r = new Repos(getDb());
    const task = getDb().prepare('SELECT workspace_id, title FROM team_tasks WHERE id = ?').get(taskId) as
      { workspace_id: string; title: string } | undefined;
    if (!task) throw new Error('Task not found');
    const ws = r.getWorkspace(task.workspace_id);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) throw new Error('Workspace not found');
    const adapter = getAdapter(adapterId);
    const s = r.createSession({
      workspaceId: ws.id,
      adapterId: adapter.id,
      namePrefix: adapter.namePrefix,
      taskTitle: task.title,
      cwd: ws.worktreePath ?? project.path,
      command: null,
      args: [],
    });
    T.updateTask(taskId, { assignee: s.id, status: 'in_progress' });
    const details = (getDb().prepare('SELECT details FROM team_tasks WHERE id = ?').get(taskId) as { details: string })
      .details;
    // Queued now, delivered when the new session first goes idle.
    getDb()
      .prepare(
        'INSERT INTO team_messages (id, workspace_id, from_session, to_session, body, depth, task_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(
        randomUUID(),
        ws.id,
        null,
        s.id,
        `Your task [${taskId}] ${task.title}\n\n${details}\n\nWhen finished, call report_result with task_id "${taskId}".`,
        0,
        taskId,
        Date.now(),
      );
    emit('data:changed', { reason: 'session-created' });
    return startSession(s.id);
  });
}
