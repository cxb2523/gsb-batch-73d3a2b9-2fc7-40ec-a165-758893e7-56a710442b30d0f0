import { create } from 'zustand';
import type { GatewayStatus, ModelInfo, ProviderProfile } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';
import { toast } from './dialogs';

interface ProvidersState {
  profiles: ProviderProfile[];
  models: ModelInfo[];
  status: GatewayStatus | null;
  load: () => Promise<void>;
}

let subscribed = false;

export const useProviders = create<ProvidersState>((set, get) => ({
  profiles: [],
  models: [],
  status: null,
  load: async () => {
    if (!hasBridge) return;
    const [profiles, models, status] = await Promise.all([
      invoke('providers:list'),
      invoke('models:list'),
      invoke('gateway:status'),
    ]);
    set({ profiles, models, status });
    if (subscribed) return;
    subscribed = true;
    on('gateway:status', (status) => set({ status }));
    on('gateway:notice', (n) =>
      toast(n.text, n.kind === 'error' ? 'error' : n.kind === 'warn' ? 'warn' : 'info', 8000),
    );
    on('data:changed', ({ reason }) => {
      if (reason === 'providers' || reason === 'chain') void get().load();
    });
  },
}));
