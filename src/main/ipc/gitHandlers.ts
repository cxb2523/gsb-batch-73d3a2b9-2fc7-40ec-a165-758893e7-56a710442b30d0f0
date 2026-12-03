import { shell } from 'electron';
import {
  listConflicts,
  pruneClean,
  resolveConflict,
  rootOfWorkspace,
  sessionFiles,
  touchedSessionIds,
} from '../claims/claims';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { listDir } from '../fs/fileTree';
import * as G from '../git/gitService';
import { createWorktree, removeWorktree, worktreeDirty } from '../git/worktrees';
import { consumeConfirm, issueConfirm } from '../services/confirm';
import { addAllowedRoot, resolveInside } from '../services/projectGuard';
import { refreshAllowedRoots } from './sessionHandlers';
import { isSessionRunning, pauseSession, resumeSession } from '../services/sessions';
import { emit, handle } from './router';
import { safetySnapshot } from '../snapshots/service';

const repos = () => new Repos(getDb());

export function registerGitHandlers(): void {
  handle('git:status', async ({ workspaceId }) => {
    const root = rootOfWorkspace(workspaceId);
    const st = await G.status(root, (p) => touchedSessionIds(root, p));
    if (st.isRepo) pruneClean(root, new Set(st.files.map((f) => f.path)));
    return st;
  });
  handle('git:diff', ({ workspaceId, path, staged }) => G.fileDiff(rootOfWorkspace(workspaceId), path, staged));
  handle('git:stage', ({ workspaceId, paths }) => G.stage(rootOfWorkspace(workspaceId), paths));
  handle('git:unstage', ({ workspaceId, paths }) => G.unstage(rootOfWorkspace(workspaceId), paths));
  handle('git:commit', ({ workspaceId, message }) => G.commit(rootOfWorkspace(workspaceId), message));
  handle('git:branches', ({ workspaceId }) => G.branches(rootOfWorkspace(workspaceId)));
  handle('git:checkout', ({ workspaceId, branch }) => G.checkout(rootOfWorkspace(workspaceId), branch));
  handle('git:createBranch', ({ workspaceId, name, checkout }) =>
    G.createBranch(rootOfWorkspace(workspaceId), name, checkout),
  );

  handle('git:discardPreview', async ({ workspaceId, paths }) => {
    const root = rootOfWorkspace(workspaceId);
    const plan = await G.discardPlan(root, paths);
    const n = plan.tracked.length + plan.untracked.length;
    return {
      token: issueConfirm('git:discard', { workspaceId, paths }),
      title: `Discard changes to ${n} file${n === 1 ? '' : 's'}?`,
      summary:
        'Tracked files go back to the last commit and untracked files are deleted. This cannot be undone with git. ' +
        'Create a checkpoint first if you might want these changes back.',
      items: [...plan.tracked.map((p) => `revert  ${p}`), ...plan.untracked.map((p) => `delete  ${p}`)],
      diff: plan.diff,
    };
  });
  handle('git:discard', async ({ workspaceId, paths, token }) => {
    consumeConfirm(token, 'git:discard', { workspaceId, paths });
    const root = rootOfWorkspace(workspaceId);
    // Never delete anything without a restorable snapshot first.
    await safetySnapshot(workspaceId, `Safety: before discarding ${paths.length} file(s)`);
    await G.discard(root, await G.discardPlan(root, paths));
  });

  handle('git:createPr', ({ workspaceId, title, body }) =>
    G.createPullRequest(rootOfWorkspace(workspaceId), title, body),
  );

  handle('worktree:create', async ({ workspaceId }) => {
    const r = repos();
    const ws = r.getWorkspace(workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) throw new Error('Workspace not found');
    if (ws.worktreePath) throw new Error('This workspace already has a worktree');
    if (r.listSessions(ws.id).some((s) => isSessionRunning(s.id)))
      throw new Error('Stop the running sessions in this workspace first.');
    const wt = await createWorktree(project.path, ws.name);
    r.updateWorkspace(ws.id, { worktreePath: wt.path, branch: wt.branch });
    for (const s of r.listSessions(ws.id)) r.updateSession(s.id, { cwd: wt.path });
    addAllowedRoot(wt.path);
    emit('data:changed', { reason: 'worktree' });
    return r.getWorkspace(ws.id)!;
  });

  handle('worktree:removePreview', async ({ workspaceId }) => {
    const ws = repos().getWorkspace(workspaceId);
    if (!ws?.worktreePath) throw new Error('This workspace has no worktree');
    const dirty = await worktreeDirty(ws.worktreePath);
    return {
      token: issueConfirm('worktree:remove', { workspaceId }),
      title: 'Remove this workspace’s worktree?',
      summary: dirty.length
        ? `The worktree has ${dirty.length} uncommitted change(s) that will be LOST. Commit them (or create a checkpoint) first. The branch "${ws.branch}" is kept.`
        : `The checkout folder is deleted. The branch "${ws.branch}" and its commits are kept.`,
      items: [ws.worktreePath, ...dirty.slice(0, 50).map((p) => `uncommitted: ${p}`)],
    };
  });
  handle('worktree:remove', async ({ workspaceId, token }) => {
    consumeConfirm(token, 'worktree:remove', { workspaceId });
    const r = repos();
    const ws = r.getWorkspace(workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws?.worktreePath || !project) throw new Error('This workspace has no worktree');
    if (r.listSessions(ws.id).some((s) => isSessionRunning(s.id)))
      throw new Error('Stop the running sessions in this workspace first.');
    const dirty = await worktreeDirty(ws.worktreePath);
    if (dirty.length) await safetySnapshot(ws.id, 'Safety: before removing the worktree');
    await removeWorktree(project.path, ws.worktreePath, dirty.length > 0);
    r.updateWorkspace(ws.id, { worktreePath: null, branch: null });
    for (const s of r.listSessions(ws.id)) r.updateSession(s.id, { cwd: project.path });
    refreshAllowedRoots();
    emit('data:changed', { reason: 'worktree' });
  });

  handle('fs:list', ({ workspaceId, rel, showIgnored }) => {
    const root = rootOfWorkspace(workspaceId);
    return listDir(root, rel, !!showIgnored, (p) => touchedSessionIds(root, p));
  });
  handle('fs:open', async ({ workspaceId, rel }) => {
    const err = await shell.openPath(resolveInside(rootOfWorkspace(workspaceId), rel));
    if (err) throw new Error(err);
  });
  handle('fs:reveal', ({ workspaceId, rel }) => {
    shell.showItemInFolder(resolveInside(rootOfWorkspace(workspaceId), rel || '.'));
  });

  handle('claims:conflicts', () => listConflicts());
  handle('claims:resolve', ({ id }) => resolveConflict(id));
  handle('claims:sessionFiles', ({ sessionId }) => sessionFiles(sessionId));
  handle('sessions:pause', ({ id }) => pauseSession(id));
  handle('sessions:resume', ({ id }) => resumeSession(id));
}
