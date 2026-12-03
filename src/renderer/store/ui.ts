import { create } from 'zustand';

export type ViewId =
  'sessions' | 'building' | 'team' | 'files' | 'mcp' | 'skills' | 'git' | 'usage' | 'history' | 'memory' | 'settings';

interface UiState {
  view: ViewId;
  activeProjectId: string | null;
  activeWorkspaceId: string | null;
  focusedSessionId: string | null;
  sidebarCollapsed: boolean;
  sidebarQuery: string;
  paletteOpen: boolean;
  newSessionOpen: boolean;
  gitFocusPath: string | null;
  checkpointsSessionId: string | null;
  qualityProjectId: string | null;
  /** Last prompt sent from the reply box, shown at the top of the session card. */
  lastPrompt: Record<string, string>;
  setLastPrompt: (sessionId: string, text: string) => void;
  setQualityProjectId: (id: string | null) => void;
  setCheckpointsSessionId: (id: string | null) => void;
  setGitFocusPath: (p: string | null) => void;
  setNewSessionOpen: (open: boolean) => void;
  setView: (v: ViewId) => void;
  selectWorkspace: (projectId: string, workspaceId: string) => void;
  focusSession: (id: string | null) => void;
  toggleSidebar: () => void;
  setSidebarQuery: (q: string) => void;
  setPaletteOpen: (open: boolean) => void;
}

export const useUi = create<UiState>((set) => ({
  view: 'sessions',
  activeProjectId: null,
  activeWorkspaceId: null,
  focusedSessionId: null,
  sidebarCollapsed: false,
  sidebarQuery: '',
  paletteOpen: false,
  newSessionOpen: false,
  gitFocusPath: null,
  checkpointsSessionId: null,
  qualityProjectId: null,
  lastPrompt: {},
  setLastPrompt: (sessionId, text) => set((s) => ({ lastPrompt: { ...s.lastPrompt, [sessionId]: text } })),
  setQualityProjectId: (qualityProjectId) => set({ qualityProjectId }),
  setCheckpointsSessionId: (checkpointsSessionId) => set({ checkpointsSessionId }),
  setGitFocusPath: (gitFocusPath) => set({ gitFocusPath }),
  setNewSessionOpen: (newSessionOpen) => set({ newSessionOpen }),
  setView: (view) => set({ view }),
  selectWorkspace: (activeProjectId, activeWorkspaceId) => set({ activeProjectId, activeWorkspaceId }),
  focusSession: (focusedSessionId) => set({ focusedSessionId }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarQuery: (sidebarQuery) => set({ sidebarQuery }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
}));
