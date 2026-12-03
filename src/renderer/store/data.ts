// Project / workspace / session data, loaded from main and kept live via events.
import { create } from 'zustand';
import type { Project, Session, Workspace } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';

interface DataState {
  projects: Project[];
  workspaces: Workspace[];
  sessions: Session[];
  loaded: boolean;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
}

let subscribed = false;

export const useData = create<DataState>((set, get) => ({
  projects: [],
  workspaces: [],
  sessions: [],
  loaded: false,
  refresh: async () => {
    const snap = await invoke('data:snapshot');
    set({ ...snap, loaded: true });
  },
  load: async () => {
    if (!hasBridge) return set({ loaded: true });
    await get().refresh();
    if (subscribed) return;
    subscribed = true;
    let pending: ReturnType<typeof setTimeout> | undefined;
    on('data:changed', () => {
      clearTimeout(pending);
      pending = setTimeout(() => void get().refresh(), 30);
    });
    on('session:updated', (s) =>
      set((st) => ({
        sessions: st.sessions.some((x) => x.id === s.id)
          ? st.sessions.map((x) => (x.id === s.id ? s : x))
          : [...st.sessions, s],
      })),
    );
  },
}));
