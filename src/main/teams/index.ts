// Wires Agent Teams into the gateway (tool API), session launch (MCP server + instructions)
// and status tracking (deliver when idle).
import { join, sep } from 'node:path';
import { INTERNAL_MCP_NAME } from '@shared/config';
import { gateway } from '../gateway';
import { addLaunchContributor, isSessionRunning, sendToSession, sessionEvents } from '../services/sessions';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import * as T from './service';

export function bridgeScriptPath(): string {
  // electron-vite emits the bridge next to the main bundle; when packaged it is asar-unpacked.
  return join(__dirname, 'agentbase-mcp.js').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
}

gateway.setExtraRoute(async (auth, path, body) => {
  const tool = path.replace(/^\/agentbase\/team\//, '');
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
  switch (tool) {
    case 'list_sessions': {
      const sessions = new Repos(getDb()).listSessions(auth.workspaceId);
      return {
        status: 200,
        body: {
          result: sessions.map((s) => ({
            name: s.name,
            you: s.id === auth.sessionId,
            lead: s.isLead,
            status: s.status,
            task: s.taskTitle,
          })),
        },
      };
    }
    case 'send_message':
      T.sendMessage(auth.workspaceId, auth.sessionId, str('to'), str('text'));
      return {
        status: 200,
        body: { result: `Message queued for ${str('to')}. It is delivered when that session is idle.` },
      };
    case 'read_messages': {
      const repos = new Repos(getDb());
      const msgs = T.readMessages(auth.sessionId).map((m) => ({
        from: m.from ? (repos.getSession(m.from)?.name ?? 'teammate') : 'user',
        text: m.body,
        task_id: m.taskId,
        at: new Date(m.createdAt).toISOString(),
      }));
      return { status: 200, body: { result: msgs.length ? msgs : 'No unread messages.' } };
    }
    case 'assign_task': {
      const t = T.assignTask(auth.workspaceId, auth.sessionId, str('to') || null, str('title'), str('details'));
      return {
        status: 200,
        body: { result: `Created task ${t.id}${t.assignee ? ` and sent it to ${str('to')}` : ''}.` },
      };
    }
    case 'report_result': {
      const t = T.reportResult(auth.sessionId, str('task_id'), str('summary'));
      return { status: 200, body: { result: `Task ${t.id} marked done.` } };
    }
    default:
      return { status: 404, body: { error: { message: `Unknown tool ${tool}` } } };
  }
});

T.configureDelivery(
  (sessionId, text) => sendToSession(sessionId, text),
  (sessionId) => isSessionRunning(sessionId) && new Repos(getDb()).getSession(sessionId)?.status === 'idle',
);

sessionEvents.on('status', (id, status) => {
  if (status === 'idle') setTimeout(() => T.tryDeliver(id), 300);
});

addLaunchContributor((ctx) => {
  const token =
    ctx.gateway?.token ??
    gateway.tokenFor(ctx.session.id) ??
    gateway.issueToken({ sessionId: ctx.session.id, workspaceId: ctx.workspace.id });
  const url = `http://127.0.0.1:${gateway.port}/agentbase/team`;
  ctx.env.AGENTBASE_TEAM_URL = url;
  ctx.env.AGENTBASE_TEAM_TOKEN = token;
  ctx.mcpServers.push({
    name: INTERNAL_MCP_NAME,
    type: 'local',
    command: [process.execPath, bridgeScriptPath()],
    // The token is referenced, not written into the config file.
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      AGENTBASE_TEAM_URL: url,
      AGENTBASE_TEAM_TOKEN: '{env:AGENTBASE_TEAM_TOKEN}',
    },
    enabled: true,
  });
  ctx.instructions.push(T.writeInstructionsFile(ctx.sessionDir, ctx.session));
});
