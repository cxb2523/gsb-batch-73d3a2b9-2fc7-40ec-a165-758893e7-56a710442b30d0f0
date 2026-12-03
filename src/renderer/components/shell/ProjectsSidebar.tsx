import { useMemo, useRef, useState } from 'react';
import { Box, FolderPlus, Plus, Search } from 'lucide-react';
import type { Project, Session, Workspace } from '@shared/types';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { actions } from '@/store/actions';
import { StatusDot } from '../StatusDot';
import { AgentIcon, agentLabel } from '../AgentIcon';

function shortPath(p: string): string {
  return p
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
    .replace(/^\/(Users|home)\/[^/]+/, '~')
    .replace(/\\/g, '/');
}

export function ProjectsSidebar() {
  const { projects, workspaces, sessions } = useData();
  const query = useUi((s) => s.sidebarQuery);
  const setQuery = useUi((s) => s.setSidebarQuery);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();

  const visible = useMemo(() => {
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q) ||
        workspaces.some(
          (w) =>
            w.projectId === p.id &&
            (w.name.toLowerCase().includes(q) ||
              sessions.some((s) => s.workspaceId === w.id && `${s.name} ${s.taskTitle}`.toLowerCase().includes(q))),
        ),
    );
  }, [projects, workspaces, sessions, q]);

  return (
    <aside aria-label="Projects" className="flex w-[256px] shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center gap-1 px-4 pt-3.5 pb-2.5">
        <h2 className="flex-1 text-[15px] font-semibold tracking-tight text-fg">Projects</h2>
        <button
          className="rounded-md p-1.5 text-muted hover:bg-elev hover:text-fg"
          aria-label="Search projects and sessions"
          title="Search"
          onClick={() => {
            setSearchOpen(!searchOpen);
            setTimeout(() => searchRef.current?.focus(), 0);
          }}
        >
          <Search size={15} strokeWidth={1.8} />
        </button>
        <button
          className="rounded-md p-1.5 text-muted hover:bg-elev hover:text-fg"
          aria-label="Add project folder"
          title="Add project folder"
          onClick={() => void actions.addProject()}
        >
          <FolderPlus size={15} strokeWidth={1.8} />
        </button>
      </div>
      {(searchOpen || q) && (
        <div className="px-3 pb-2">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearchOpen(false))}
            placeholder="Filter projects & sessions"
            aria-label="Filter projects and sessions"
            className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-[12.5px] outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {visible.map((p) => (
          <ProjectNode
            key={p.id}
            project={p}
            workspaces={workspaces.filter((w) => w.projectId === p.id)}
            sessions={sessions}
          />
        ))}
        {projects.length === 0 && (
          <div className="px-3 py-6 text-center text-[12.5px] text-faint">
            No projects yet.
            <button className="mt-2 block w-full text-accent hover:underline" onClick={() => void actions.addProject()}>
              Add a folder
            </button>
          </div>
        )}
      </div>
      <div className="border-t border-line px-4 py-2.5 font-mono text-[11px] text-faint">
        {projects.length} project{projects.length === 1 ? '' : 's'}
      </div>
    </aside>
  );
}

function ProjectNode({
  project,
  workspaces,
  sessions,
}: {
  project: Project;
  workspaces: Workspace[];
  sessions: Session[];
}) {
  const isActive = useUi((s) => s.activeProjectId === project.id);
  return (
    <div className="mb-2">
      <button
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-elev/60"
        title={project.path}
        onContextMenu={(e) => {
          e.preventDefault();
          void actions.projectMenu(project);
        }}
        onClick={() => {
          const first = workspaces[0];
          if (first) useUi.getState().selectWorkspace(project.id, first.id);
        }}
      >
        <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border border-line-strong bg-elev">
          <Box size={12} strokeWidth={1.8} className="text-muted" />
        </span>
        <span className="truncate text-[13.5px] font-semibold text-fg">{project.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint">{shortPath(project.path)}</span>
      </button>
      <div className="mt-0.5">
        {workspaces.map((w) => (
          <WorkspaceNode key={w.id} workspace={w} sessions={sessions.filter((s) => s.workspaceId === w.id)} />
        ))}
        {(isActive || !workspaces.length) && (
          <button
            className="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 pl-5 text-left text-[12.5px] text-faint hover:text-fg"
            onClick={() => void actions.createWorkspace(project.id)}
          >
            <Plus size={13} /> New workspace
          </button>
        )}
      </div>
    </div>
  );
}

function WorkspaceNode({ workspace, sessions }: { workspace: Workspace; sessions: Session[] }) {
  const activeWs = useUi((s) => s.activeWorkspaceId);
  const select = useUi((s) => s.selectWorkspace);
  const focusSession = useUi((s) => s.focusSession);
  const focused = useUi((s) => s.focusedSessionId);
  const active = activeWs === workspace.id;
  const waiting = sessions.some((s) => s.status === 'waiting');
  const ordered = [...sessions].sort((a, b) => a.ordinal - b.ordinal);
  return (
    <div>
      <button
        onClick={() => select(workspace.projectId, workspace.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          void actions.workspaceMenu(workspace);
        }}
        className={`flex w-full items-center gap-2 rounded-md border-l-2 py-1.5 pr-2.5 pl-[18px] text-left text-[13px] ${
          active
            ? 'border-accent bg-elev font-medium text-fg'
            : 'border-transparent text-muted hover:bg-elev/60 hover:text-fg'
        }`}
        aria-current={active ? 'true' : undefined}
      >
        <span className="flex-1 truncate">{workspace.name}</span>
        {workspace.branch && (
          <span className="max-w-20 truncate font-mono text-[10.5px] text-faint">{workspace.branch}</span>
        )}
        <span
          className={`font-mono text-[11px] ${waiting ? 'text-warn' : 'text-faint'}`}
          title={`${sessions.length} sessions`}
        >
          {sessions.length}
        </span>
      </button>
      {active &&
        ordered.map((s) => (
          <button
            key={s.id}
            onClick={() => {
              select(workspace.projectId, workspace.id);
              focusSession(s.id);
            }}
            className={`flex w-full items-center gap-2.5 rounded-md py-1.5 pr-2.5 pl-7 text-left ${focused === s.id ? 'bg-elev/60' : 'hover:bg-elev/60'}`}
          >
            <AgentIcon adapterId={s.adapterId} size={15} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-fg">{s.name}</span>
              <span className="block truncate text-[11px] text-faint">
                {agentLabel(s.adapterId, s.command)}
                {s.taskTitle ? ` · ${s.taskTitle}` : ''}
              </span>
            </span>
            <StatusDot status={s.status} size={7} />
          </button>
        ))}
    </div>
  );
}
