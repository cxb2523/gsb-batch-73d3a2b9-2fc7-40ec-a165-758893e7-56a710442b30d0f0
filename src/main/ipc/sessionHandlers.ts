import { BrowserWindow, dialog, shell } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { listAdapters, getAdapter } from '../adapters/registry';
import type { ClaudeCodeAdapter } from '../adapters/claude';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { addAllowedRoot, setAllowedRoots } from '../services/projectGuard';
import {
  clearResumable,
  closeSession,
  getLaunchDisplay,
  getResumable,
  overlay,
  resizeSession,
  restartSession,
  scrollbackFor,
  sessionDir,
  startSession,
  stopSession,
  writeToSession,
} from '../services/sessions';
import { emit, handle } from './router';
import { noteUserInput } from '../teams/service';

const repos = () => new Repos(getDb());
const changed = (reason: string) => emit('data:changed', { reason });

export function refreshAllowedRoots(): void {
  const r = repos();
  setAllowedRoots([
    ...r.listProjects().map((p) => p.path),
    ...r
      .listWorkspaces()
      .map((w) => w.worktreePath)
      .filter((p): p is string => !!p),
  ]);
}

export function registerSessionHandlers(): void {
  refreshAllowedRoots();

  handle('data:snapshot', () => {
    const r = repos();
    return { projects: r.listProjects(), workspaces: r.listWorkspaces(), sessions: r.listSessions().map(overlay) };
  });

  handle('dialog:pickFile', async ({ sessionId }, e) => {
    const s = repos().getSession(sessionId);
    if (!s) throw new Error('Session not found');
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      defaultPath: s.cwd,
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths.length) return null;
    const { relative } = await import('node:path');
    return res.filePaths
      .map((f) => {
        const rel = relative(s.cwd, f).replace(/\\/g, '/');
        return rel.startsWith('..') ? f : rel;
      })
      .join(' @');
  });

  handle('dialog:pickFolder', async (_req, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = { properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  handle('projects:add', ({ path }) => {
    const abs = resolve(path);
    let st;
    try {
      st = statSync(abs);
    } catch {
      throw new Error(`Folder does not exist: ${abs}`);
    }
    if (!st.isDirectory()) throw new Error(`Not a folder: ${abs}`);
    const r = repos();
    const existing = r.findProjectByPath(abs);
    if (existing) return existing;
    const p = r.createProject(basename(abs) || abs, abs);
    r.createWorkspace(p.id, 'Workspace 01');
    addAllowedRoot(abs);
    changed('project-added');
    return p;
  });

  handle('projects:update', ({ id, ...patch }) => {
    repos().updateProject(id, patch);
    changed('project-updated');
  });

  handle('projects:remove', ({ id }) => {
    const r = repos();
    const wsIds = new Set(
      r
        .listWorkspaces()
        .filter((w) => w.projectId === id)
        .map((w) => w.id),
    );
    for (const s of r.listSessions()) if (wsIds.has(s.workspaceId)) closeSession(s.id);
    r.deleteProject(id); // removes AgentBase's records only; the folder on disk is untouched
    refreshAllowedRoots();
    changed('project-removed');
  });

  handle('projects:reveal', ({ id }) => {
    const p = repos().getProject(id);
    if (p) void shell.openPath(p.path);
  });

  handle('workspaces:create', ({ projectId, name }) => {
    const r = repos();
    if (!r.getProject(projectId)) throw new Error('Project not found');
    const w = r.createWorkspace(projectId, name);
    changed('workspace-created');
    return w;
  });

  handle('workspaces:update', ({ id, ...patch }) => {
    repos().updateWorkspace(id, patch);
    changed('workspace-updated');
  });

  handle('workspaces:delete', ({ id }) => {
    const r = repos();
    for (const s of r.listSessions(id)) closeSession(s.id);
    r.deleteWorkspace(id);
    changed('workspace-deleted');
  });

  handle('sessions:create', async (req) => {
    const r = repos();
    const ws = r.getWorkspace(req.workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) throw new Error('Workspace not found');
    const adapter = getAdapter(req.adapterId);
    const s = r.createSession({
      workspaceId: ws.id,
      adapterId: adapter.id,
      namePrefix:
        adapter.id === 'custom'
          ? basename(req.command ?? 'shell').replace(/\.(exe|cmd|bat)$/i, '')
          : adapter.namePrefix,
      taskTitle: req.taskTitle,
      cwd: ws.worktreePath ?? project.path,
      command: req.command ?? null,
      args: req.args ?? [],
    });
    changed('session-created');
    if (req.start) {
      try {
        return await startSession(s.id);
      } catch (err) {
        changed('session-failed');
        throw err;
      }
    }
    r.updateSession(s.id, { status: 'exited' });
    return r.getSession(s.id)!;
  });

  handle('sessions:update', ({ id, ...patch }) => {
    repos().updateSession(id, patch);
    changed('session-updated');
  });

  handle('sessions:reorder', ({ workspaceId, ids }) => {
    repos().reorderSessions(workspaceId, ids);
    changed('session-reordered');
  });

  handle('sessions:start', ({ id, resume }) => startSession(id, { resume }));
  handle('sessions:stop', ({ id }) => stopSession(id));
  handle('sessions:restart', ({ id }) => restartSession(id));
  handle('sessions:close', ({ id }) => closeSession(id));

  handle('sessions:resumable', () => {
    const r = repos();
    return getResumable().filter((id) => r.getSession(id));
  });
  handle('sessions:resumeAll', async ({ ids, mode }) => {
    clearResumable();
    if (mode === 'dismiss') return;
    for (const id of ids) {
      try {
        await startSession(id, { resume: true });
      } catch {
        /* reported via session status */
      }
    }
  });

  handle('sessions:launchInfo', ({ id }) => {
    const cfg = join(sessionDir(id), 'opencode.json');
    return { display: getLaunchDisplay(id) ?? null, configPath: existsSync(cfg) ? cfg : null };
  });

  handle('pty:write', ({ id, data }) => {
    noteUserInput(id); // a human typed: resets the agent-to-agent message chain depth
    return writeToSession(id, data);
  });
  handle('pty:resize', ({ id, cols, rows }) => resizeSession(id, cols, rows));
  handle('pty:scrollback', ({ id }) => scrollbackFor(id));

  handle('adapters:list', async (req) => {
    const out = [];
    for (const a of listAdapters()) {
      const det = await a.detect(req?.refresh);
      out.push({
        id: a.id,
        label: a.label,
        usesGateway: a.usesGateway,
        ...det,
        ...(a.install
          ? {
              install: {
                display: [a.install.command, ...a.install.args].join(' '),
                description: a.install.description,
              },
            }
          : {}),
      });
    }
    return out;
  });

  handle('claude:authStatus', () => (getAdapter('claude') as ClaudeCodeAdapter).authStatus());

  handle('claude:auth', async ({ action, workspaceId }) => {
    const claude = getAdapter('claude') as ClaudeCodeAdapter;
    const det = await claude.detect();
    if (!det.installed || !det.path) throw new Error('Claude Code is not installed.');
    const r = repos();
    const ws = r.getWorkspace(workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) throw new Error('Workspace not found');
    // Runs Claude Code's own sign-in in a visible terminal: the browser flow and the stored
    // credentials belong to Claude Code, and AgentBase never sees them.
    const s = r.createSession({
      workspaceId,
      adapterId: 'custom',
      namePrefix: 'claude-login',
      taskTitle: action === 'login' ? 'Sign in to Claude' : 'Sign out of Claude',
      cwd: project.path,
      command: det.path,
      args: ['auth', action],
    });
    changed('session-created');
    return startSession(s.id);
  });

  handle('adapters:install', async ({ id, workspaceId }) => {
    const a = getAdapter(id);
    if (!a.install) throw new Error('This adapter has no installer');
    const r = repos();
    const ws = r.getWorkspace(workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) throw new Error('Workspace not found');
    // Runs visibly in a terminal card so the user sees exactly what happens.
    const s = r.createSession({
      workspaceId,
      adapterId: 'custom',
      namePrefix: 'install',
      taskTitle: `Install ${a.label}`,
      cwd: project.path,
      command: a.install.command,
      args: a.install.args,
    });
    changed('session-created');
    return startSession(s.id);
  });
}
