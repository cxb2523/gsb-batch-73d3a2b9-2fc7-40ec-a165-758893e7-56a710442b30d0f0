import { useEffect, type ReactNode } from 'react';
import { TitleBar } from '@/components/shell/TitleBar';
import { IconRail } from '@/components/shell/IconRail';
import { ProjectsSidebar } from '@/components/shell/ProjectsSidebar';
import { Overlays } from '@/components/Overlays';
import { StartupNotices } from '@/components/StartupNotices';
import { SessionsView } from '@/views/SessionsView';
import { PlaceholderView } from '@/views/PlaceholderView';
import { SettingsView } from '@/views/SettingsView';
import { GitView } from '@/views/GitView';
import { FilesView } from '@/views/FilesView';
import { MemoryView } from '@/views/MemoryView';
import { McpView } from '@/views/McpView';
import { SkillsView } from '@/views/SkillsView';
import { TeamView } from '@/views/TeamView';
import { BuildingView } from '@/views/office/BuildingView';
import { UsageView } from '@/views/UsageView';
import { HistoryView } from '@/views/HistoryView';
import { CommandPalette } from '@/components/CommandPalette';
import { useConflicts } from '@/store/conflicts';
import '@/components/session/cardMenuItems';
import { QualityGateDialog } from '@/components/QualityGateDialog';
import { useProviders } from '@/store/providers';
import { useData } from '@/store/data';
import { useUi, type ViewId } from '@/store/ui';
import { useSettings } from '@/store/settings';
import { actions } from '@/store/actions';
import { useGlobalShortcuts } from '@/lib/shortcuts';
import { hasBridge, on } from '@/lib/ipc';
import { revealSession } from '@/lib/shortcuts';

/** Views registered by feature modules; anything missing renders a placeholder. */
export const viewRegistry: Partial<Record<ViewId, () => ReactNode>> = {
  sessions: () => <SessionsView />,
  settings: () => <SettingsView />,
  git: () => <GitView />,
  files: () => <FilesView />,
  memory: () => <MemoryView />,
  mcp: () => <McpView />,
  skills: () => <SkillsView />,
  team: () => <TeamView />,
  building: () => <BuildingView />,
  usage: () => <UsageView />,
  history: () => <HistoryView />,
};

function QualityDialogHost() {
  const id = useUi((s) => s.qualityProjectId);
  const project = useData((s) => s.projects.find((p) => p.id === id));
  return project ? (
    <QualityGateDialog project={project} onClose={() => useUi.getState().setQualityProjectId(null)} />
  ) : null;
}

export function App() {
  const view = useUi((s) => s.view);
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const load = useData((s) => s.load);
  const loadSettings = useSettings((s) => s.load);
  useGlobalShortcuts();

  useEffect(() => {
    void loadSettings();
    void useProviders.getState().load();
    void useConflicts.getState().load();
    void load().then(() => {
      const { workspaces } = useData.getState();
      const first = workspaces[0];
      if (first && !useUi.getState().activeWorkspaceId) useUi.getState().selectWorkspace(first.projectId, first.id);
    });
  }, [load, loadSettings]);

  useEffect(() => on('ui:focusSession', ({ sessionId }) => revealSession(sessionId)), []);

  const render = viewRegistry[view];

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files[0];
        if (!file || !hasBridge) return;
        e.preventDefault();
        const path = window.agentbase.pathForFile(file);
        if (path) void actions.addProject(path);
      }}
    >
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <IconRail />
        {!collapsed && <ProjectsSidebar />}
        <main className="flex min-w-0 flex-1 flex-col bg-bg">
          {render ? render() : <PlaceholderView view={view} />}
        </main>
      </div>
      <Overlays />
      <StartupNotices />
      <QualityDialogHost />
      <CommandPalette />
    </div>
  );
}
