import { create } from 'zustand';
import type { QualityRun } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';
import { toast } from './dialogs';
import { useData } from './data';

interface QualityState {
  bySession: Record<string, QualityRun>;
  loadWorkspace: (workspaceId: string) => Promise<void>;
}

let subscribed = false;

export const useQuality = create<QualityState>((set) => ({
  bySession: {},
  loadWorkspace: async (workspaceId) => {
    if (!hasBridge) return;
    const runs = await invoke('quality:latest', { workspaceId });
    set((s) => ({ bySession: { ...s.bySession, ...Object.fromEntries(runs.map((r) => [r.sessionId, r])) } }));
    if (subscribed) return;
    subscribed = true;
    on('quality:result', (r) => {
      set((s) => ({ bySession: { ...s.bySession, [r.sessionId]: r } }));
      if (r.finishedAt && r.passed === false) {
        const name = useData.getState().sessions.find((x) => x.id === r.sessionId)?.name ?? 'A session';
        const failed = r.results.find((x) => x.code !== 0);
        toast(`${name}: quality gate failed at "${failed?.name ?? '?'}"`, 'warn', 8000);
      }
    });
  },
}));
