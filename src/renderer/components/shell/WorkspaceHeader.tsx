import {
  LayoutGrid,
  Building2,
  Users,
  FolderTree,
  Plug,
  Sparkles,
  GitBranch,
  BarChart3,
  History,
  type LucideIcon,
} from 'lucide-react';
import { useUi, type ViewId } from '@/store/ui';
import { useData } from '@/store/data';

const TABS: { id: ViewId; label: string; icon: LucideIcon }[] = [
  { id: 'sessions', label: 'Sessions', icon: LayoutGrid },
  { id: 'building', label: 'Building', icon: Building2 },
  { id: 'team', label: 'Agent Team', icon: Users },
  { id: 'files', label: 'File tree', icon: FolderTree },
  { id: 'mcp', label: 'MCP servers', icon: Plug },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'git', label: 'Git', icon: GitBranch },
  { id: 'usage', label: 'Usage', icon: BarChart3 },
  { id: 'history', label: 'History', icon: History },
];

export function WorkspaceHeader({ right }: { right?: React.ReactNode }) {
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const wsId = useUi((s) => s.activeWorkspaceId);
  const ws = useData((s) => s.workspaces.find((w) => w.id === wsId));
  const project = useData((s) => s.projects.find((p) => p.id === ws?.projectId));
  return (
    <div className="shrink-0">
      <div
        role="tablist"
        aria-label="Workspace views"
        className="flex items-end gap-1 border-b border-line bg-panel px-2.5 pt-2"
      >
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = view === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={active}
              onClick={() => setView(t.id)}
              className={`-mb-px flex items-center gap-2 rounded-t-lg border px-3.5 py-2 text-[13px] ${
                active
                  ? 'border-line border-b-bg bg-bg font-medium text-fg'
                  : 'border-transparent text-muted hover:text-fg'
              }`}
            >
              <Icon size={14} strokeWidth={1.8} className={active ? 'text-fg' : 'text-faint'} />
              {t.label}
            </button>
          );
        })}
      </div>
      <div className="flex h-9 items-center gap-2 px-4">
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 flex-1 items-center gap-2 font-mono text-[11px] tracking-[0.12em] uppercase"
        >
          <span className="truncate text-faint">{project?.name ?? 'No project'}</span>
          <span className="text-faint">›</span>
          <span className="truncate font-semibold text-fg">{ws?.name ?? 'No workspace'}</span>
          {ws?.branch && (
            <>
              <span className="text-faint">›</span>
              <span className="truncate normal-case tracking-normal text-faint">{ws.branch}</span>
            </>
          )}
        </nav>
        {right}
      </div>
    </div>
  );
}
