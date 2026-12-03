import { create } from 'zustand';
import type { Conflict } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';
import { toast } from './dialogs';
import { useData } from './data';

interface ConflictState {
  conflicts: Conflict[];
  /** Bumps whenever file attribution changes, so views can refresh. */
  version: number;
  load: () => Promise<void>;
}

let subscribed = false;

export const useConflicts = create<ConflictState>((set) => ({
  conflicts: [],
  version: 0,
  load: async () => {
    if (!hasBridge) return;
    set({ conflicts: await invoke('claims:conflicts') });
    if (subscribed) return;
    subscribed = true;
    on('conflict:detected', (c) => {
      set((s) => ({ conflicts: [c, ...s.conflicts.filter((x) => x.id !== c.id)] }));
      const names = c.sessionIds
        .map((id) => useData.getState().sessions.find((s) => s.id === id)?.name ?? 'a session')
        .join(' and ');
      toast(
        c.kind === 'claim'
          ? `${c.path} is claimed by another session, but ${names} changed it.`
          : `Conflict: ${names} both changed ${c.path}.`,
        'warn',
        10_000,
      );
    });
    on('claims:changed', () => {
      set((s) => ({ version: s.version + 1 }));
      void invoke('claims:conflicts').then((conflicts) => set({ conflicts }));
    });
  },
}));

export function workspaceRoot(workspaceId: string | null): string | null {
  const { workspaces, projects } = useData.getState();
  const w = workspaces.find((x) => x.id === workspaceId);
  const p = w && projects.find((x) => x.id === w.projectId);
  return w && p ? (w.worktreePath ?? p.path) : null;
}
