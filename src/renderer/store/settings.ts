import { create } from 'zustand';
import { DEFAULT_SETTINGS, type Settings } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';

interface SettingsState {
  settings: Settings;
  loaded: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<Settings>) => Promise<void>;
}

export function applyTheme(s: Settings): void {
  const root = document.documentElement;
  root.dataset.theme = s.theme;
  root.style.setProperty('--accent', s.accent);
}

export const useSettings = create<SettingsState>((set) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  load: async () => {
    if (!hasBridge) return applyTheme(DEFAULT_SETTINGS);
    const s = await invoke('settings:get');
    applyTheme(s);
    set({ settings: s, loaded: true });
    on('settings:changed', (next) => {
      applyTheme(next);
      set({ settings: next });
    });
  },
  update: async (patch) => {
    const s = await invoke('settings:set', patch);
    applyTheme(s);
    set({ settings: s });
  },
}));
