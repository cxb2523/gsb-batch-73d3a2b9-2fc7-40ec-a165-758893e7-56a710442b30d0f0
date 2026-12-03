// User-facing actions: thin wrappers over IPC with confirmations and error toasts.
import type { Project, Session, Workspace } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useData } from './data';
import { attempt, confirmDialog, openMenu, promptDialog, toast } from './dialogs';
import { useUi } from './ui';

let lastMenuEvent: { x: number; y: number } = { x: 200, y: 200 };
window.addEventListener('contextmenu', (e) => (lastMenuEvent = { x: e.clientX, y: e.clientY }), true);

export const actions = {
  async addProject(path?: string) {
    const folder = path ?? (await invoke('dialog:pickFolder'));
    if (!folder) return;
    const p = await attempt(() => invoke('projects:add', { path: folder }));
    if (!p) return;
    await useData.getState().refresh();
    const ws = useData.getState().workspaces.find((w) => w.projectId === p.id);
    if (ws) useUi.getState().selectWorkspace(p.id, ws.id);
    toast(`Added project ${p.name}`, 'success');
  },

  async createWorkspace(projectId: string) {
    const count = useData.getState().workspaces.filter((w) => w.projectId === projectId).length;
    const name = await promptDialog({
      title: 'New workspace',
      initial: `Workspace ${String(count + 1).padStart(2, '0')}`,
    });
    if (!name?.trim()) return;
    const w = await attempt(() => invoke('workspaces:create', { projectId, name: name.trim() }));
    if (w) {
      await useData.getState().refresh();
      useUi.getState().selectWorkspace(projectId, w.id);
    }
  },

  projectMenu(p: Project) {
    openMenu(lastMenuEvent.x, lastMenuEvent.y, [
      { label: 'New workspace', onClick: () => void actions.createWorkspace(p.id) },
      { label: 'Rename…', onClick: () => void actions.renameProject(p) },
      { label: 'Open folder', onClick: () => void invoke('projects:reveal', { id: p.id }) },
      { label: 'Quality gate…', onClick: () => useUi.getState().setQualityProjectId(p.id) },
      {
        label: p.blockFreeCloud ? 'Allow free cloud providers' : 'Block free cloud providers',
        onClick: () => void attempt(() => invoke('projects:update', { id: p.id, blockFreeCloud: !p.blockFreeCloud })),
      },
      { label: 'Remove from AgentBase…', danger: true, onClick: () => void actions.removeProject(p) },
    ]);
  },

  async renameProject(p: Project) {
    const name = await promptDialog({ title: 'Rename project', initial: p.name });
    if (name?.trim()) await attempt(() => invoke('projects:update', { id: p.id, name: name.trim() }));
  },

  async removeProject(p: Project) {
    const ok = await confirmDialog({
      title: `Remove ${p.name} from AgentBase?`,
      body: (
        <>
          Running sessions in this project are stopped and AgentBase forgets its workspaces.{' '}
          <b>Files on disk are not touched.</b>
        </>
      ),
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) await attempt(() => invoke('projects:remove', { id: p.id }));
  },

  workspaceMenu(w: Workspace) {
    openMenu(lastMenuEvent.x, lastMenuEvent.y, [
      { label: 'Rename…', onClick: () => void actions.renameWorkspace(w) },
      w.worktreePath
        ? { label: 'Remove worktree…', onClick: () => void actions.removeWorktree(w) }
        : { label: 'Use a git worktree (isolated branch)…', onClick: () => void actions.createWorktree(w) },
      {
        label: w.claimsEnabled ? 'Disable file claims (soft locks)' : 'Enable file claims (soft locks)',
        onClick: () => void attempt(() => invoke('workspaces:update', { id: w.id, claimsEnabled: !w.claimsEnabled })),
      },
      { label: 'Delete workspace…', danger: true, onClick: () => void actions.deleteWorkspace(w) },
    ]);
  },

  async createWorktree(w: Workspace) {
    const ok = await confirmDialog({
      title: 'Create a git worktree for this workspace?',
      body: (
        <>
          Sessions in <b>{w.name}</b> will work in a separate checkout on a new branch (<code>agentbase/…</code>) next
          to the project folder, so parallel agents do not collide. Running sessions must be stopped first.
        </>
      ),
      confirmLabel: 'Create worktree',
    });
    if (!ok) return;
    const ws = await attempt(() => invoke('worktree:create', { workspaceId: w.id }));
    if (ws) toast(`Worktree ready at ${ws.worktreePath} (branch ${ws.branch})`, 'success', 8000);
  },

  async removeWorktree(w: Workspace) {
    const p = await attempt(() => invoke('worktree:removePreview', { workspaceId: w.id }));
    if (!p) return;
    const { confirmPreview } = await import('@/components/ConfirmPreview');
    if (await confirmPreview(p, 'Remove worktree'))
      await attempt(() => invoke('worktree:remove', { workspaceId: w.id, token: p.token }), 'Worktree removed');
  },

  async renameWorkspace(w: Workspace) {
    const name = await promptDialog({ title: 'Rename workspace', initial: w.name });
    if (name?.trim()) await attempt(() => invoke('workspaces:update', { id: w.id, name: name.trim() }));
  },

  async deleteWorkspace(w: Workspace) {
    const n = useData.getState().sessions.filter((s) => s.workspaceId === w.id).length;
    const ok = await confirmDialog({
      title: `Delete workspace "${w.name}"?`,
      body: `${n} session${n === 1 ? '' : 's'} will be stopped and removed from AgentBase. Project files are not touched.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await attempt(() => invoke('workspaces:delete', { id: w.id }));
  },

  async renameSession(s: Session) {
    const name = await promptDialog({ title: 'Rename session', initial: s.name });
    if (name?.trim()) await attempt(() => invoke('sessions:update', { id: s.id, name: name.trim() }));
  },

  async setTask(s: Session) {
    const t = await promptDialog({ title: 'Task title', initial: s.taskTitle });
    if (t !== null) await attempt(() => invoke('sessions:update', { id: s.id, taskTitle: t.trim() }));
  },

  async restartSession(s: Session) {
    await attempt(() => invoke('sessions:restart', { id: s.id }));
  },

  async startSession(s: Session, resume = false) {
    await attempt(() => invoke('sessions:start', { id: s.id, resume }));
  },

  async stopSession(s: Session) {
    const ok = await confirmDialog({
      title: `Stop ${s.name}?`,
      body: 'The agent process is terminated. Its scrollback stays visible and you can restart it.',
      confirmLabel: 'Stop',
      danger: true,
    });
    if (ok) await attempt(() => invoke('sessions:stop', { id: s.id }));
  },

  async closeSession(s: Session) {
    const running = !['exited', 'error'].includes(s.status);
    const ok = await confirmDialog({
      title: `Close ${s.name}?`,
      body: running ? 'The session is still running. It will be stopped and removed.' : 'The session card is removed.',
      confirmLabel: 'Close',
      danger: running,
    });
    if (ok) await attempt(() => invoke('sessions:close', { id: s.id }));
  },

  async reply(s: Session, text: string) {
    useUi.getState().setLastPrompt(s.id, text);
    // Text first, then Enter as a separate write: TUIs treat a pasted "\r" differently from a key press.
    await attempt(async () => {
      await invoke('pty:write', { id: s.id, data: text });
      await new Promise((r) => setTimeout(r, 30));
      await invoke('pty:write', { id: s.id, data: '\r' });
    });
  },

  showInfo(s: Session, display: string, configPath: string | null) {
    void confirmDialog({
      title: `${s.name}: launch details`,
      body: (
        <div className="space-y-2">
          <div>Command:</div>
          <pre className="selectable overflow-x-auto rounded bg-bg p-2 font-mono text-[12px] text-fg">{display}</pre>
          {configPath && (
            <>
              <div>Generated agent config (contains no provider API keys):</div>
              <pre className="selectable overflow-x-auto rounded bg-bg p-2 font-mono text-[11px] text-fg">
                {configPath}
              </pre>
            </>
          )}
        </div>
      ),
      confirmLabel: 'OK',
    });
  },

  async reorder(workspaceId: string, ids: string[]) {
    useData.setState((st) => ({
      sessions: st.sessions.map((s) => (ids.includes(s.id) ? { ...s, ordinal: ids.indexOf(s.id) } : s)),
    }));
    await attempt(() => invoke('sessions:reorder', { workspaceId, ids }));
  },

  async setColumns(w: Workspace, columns: number) {
    useData.setState((st) => ({
      workspaces: st.workspaces.map((x) => (x.id === w.id ? { ...x, layout: { ...x.layout, columns } } : x)),
    }));
    await attempt(() => invoke('workspaces:update', { id: w.id, layout: { ...w.layout, columns } }));
  },

  async setFocus(w: Workspace, focusSessionId: string | null) {
    useData.setState((st) => ({
      workspaces: st.workspaces.map((x) => (x.id === w.id ? { ...x, layout: { ...x.layout, focusSessionId } } : x)),
    }));
    await attempt(() => invoke('workspaces:update', { id: w.id, layout: { ...w.layout, focusSessionId } }));
  },
};
