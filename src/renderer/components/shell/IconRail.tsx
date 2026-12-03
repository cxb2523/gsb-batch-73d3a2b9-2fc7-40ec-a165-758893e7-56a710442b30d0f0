import {
  LayoutGrid,
  Building2,
  FolderTree,
  GitBranch,
  Brain,
  Sparkles,
  Plug,
  BarChart3,
  Users,
  History,
  Settings,
  PanelLeft,
  Command,
  type LucideIcon,
} from 'lucide-react';
import { useUi, type ViewId } from '@/store/ui';
import { modKey } from '@/lib/ipc';

const GROUPS: { id: ViewId; label: string; icon: LucideIcon }[][] = [
  [
    { id: 'sessions', label: 'Sessions', icon: LayoutGrid },
    { id: 'building', label: 'Building', icon: Building2 },
    { id: 'files', label: 'File tree', icon: FolderTree },
    { id: 'git', label: 'Git', icon: GitBranch },
  ],
  [
    { id: 'memory', label: 'Memory', icon: Brain },
    { id: 'skills', label: 'Skills', icon: Sparkles },
    { id: 'mcp', label: 'MCP', icon: Plug },
    { id: 'usage', label: 'Usage', icon: BarChart3 },
    { id: 'team', label: 'Team', icon: Users },
    { id: 'history', label: 'History', icon: History },
  ],
];

export function IconRail() {
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  return (
    <nav
      aria-label="Sections"
      className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-2.5"
    >
      <RailButton label="Toggle projects sidebar" icon={PanelLeft} onClick={toggleSidebar} />
      {GROUPS.map((group, gi) => (
        <div key={gi} className="flex flex-col items-center gap-1">
          <div className="my-1.5 h-px w-6 bg-line" />
          {group.map((it) => (
            <RailButton
              key={it.id}
              label={it.label}
              icon={it.icon}
              active={view === it.id}
              onClick={() => setView(it.id)}
            />
          ))}
        </div>
      ))}
      <div className="flex-1" />
      <RailButton label={`Command palette (${modKey}+K)`} icon={Command} onClick={() => setPaletteOpen(true)} />
      <RailButton label="Settings" icon={Settings} active={view === 'settings'} onClick={() => setView('settings')} />
    </nav>
  );
}

function RailButton(p: { label: string; icon: LucideIcon; active?: boolean; onClick: () => void }) {
  const Icon = p.icon;
  return (
    <button
      onClick={p.onClick}
      aria-label={p.label}
      aria-current={p.active ? 'page' : undefined}
      title={p.label}
      className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
        p.active ? 'bg-elev text-fg' : 'text-faint hover:bg-elev/70 hover:text-fg'
      }`}
    >
      {p.active && <span className="absolute -left-[8px] h-5 w-[2px] rounded-r bg-accent" />}
      <Icon size={17} strokeWidth={1.7} />
    </button>
  );
}
