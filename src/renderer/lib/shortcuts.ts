// Global keyboard shortcuts. Ctrl on Windows/Linux, Cmd on macOS.
import { useEffect } from 'react';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { terminalHandles } from './terminalBus';
import { isMac } from './ipc';

export function focusSessionByIndex(i: number): void {
  const ui = useUi.getState();
  const sessions = useData
    .getState()
    .sessions.filter((s) => s.workspaceId === ui.activeWorkspaceId)
    .sort((a, b) => a.ordinal - b.ordinal);
  const s = sessions[i];
  if (!s) return;
  ui.setView('sessions');
  ui.focusSession(s.id);
  requestAnimationFrame(() => {
    terminalHandles.get(s.id)?.focus();
    document.querySelector(`[data-session-id="${s.id}"]`)?.scrollIntoView({ block: 'nearest' });
  });
}

/** Jump to a session anywhere (switches workspace, view and keyboard focus). */
export function revealSession(id: string): void {
  const { sessions, workspaces } = useData.getState();
  const s = sessions.find((x) => x.id === id);
  const ws = s && workspaces.find((w) => w.id === s.workspaceId);
  if (!s || !ws) return;
  const ui = useUi.getState();
  ui.selectWorkspace(ws.projectId, ws.id);
  ui.setView('sessions');
  ui.focusSession(id);
  setTimeout(() => {
    document.querySelector(`[data-session-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    terminalHandles.get(id)?.focus();
  }, 50);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey) return;
      const ui = useUi.getState();
      if (!e.shiftKey && e.code === 'KeyK') {
        e.preventDefault();
        ui.setPaletteOpen(!ui.paletteOpen);
      } else if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        e.preventDefault();
        focusSessionByIndex(Number(e.code.slice(5)) - 1);
      } else if (e.shiftKey && e.code === 'KeyN') {
        e.preventDefault();
        if (ui.activeWorkspaceId) {
          ui.setView('sessions');
          ui.setNewSessionOpen(true);
        }
      } else if (!e.shiftKey && e.code === 'KeyB') {
        e.preventDefault();
        ui.toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
