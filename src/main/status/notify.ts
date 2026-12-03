// Desktop notifications, taskbar/dock attention and the status-detector configuration.
import { app, BrowserWindow, Notification } from 'electron';
import type { SessionStatus, Settings } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { redact } from '../log/redact';
import { readSettings } from '../services/settings';
import { statusTracker } from './tracker';

const previous = new Map<string, SessionStatus>();

export function applyStatusSettings(s: Settings): void {
  statusTracker.configure({ idleAfterMs: Math.round(s.statusIdleSeconds * 1000), extraPatterns: s.waitingPatterns });
}

function updateBadge(): void {
  const waiting = new Repos(getDb()).listSessions().filter((s) => s.status === 'waiting').length;
  try {
    app.setBadgeCount(waiting); // macOS dock / Linux Unity; ignored elsewhere
  } catch {
    /* unsupported */
  }
  const win = BrowserWindow.getAllWindows()[0];
  if (win && process.platform === 'win32') win.flashFrame(waiting > 0 && !win.isFocused());
}

export function onStatusChange(id: string, status: SessionStatus): void {
  const prev = previous.get(id);
  previous.set(id, status);
  if (prev === status) return;
  updateBadge();
  if (status !== 'waiting') return;
  const settings = readSettings(getDb());
  if (!settings.notifications || !Notification.isSupported()) return;
  const session = new Repos(getDb()).getSession(id);
  if (!session) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (win?.isFocused()) return; // the amber card is enough when the user is looking
  const lastLines = redact(statusTracker.recentText(id))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' · ')
    .slice(0, 180);
  const n = new Notification({
    title: `${session.name} is waiting for you`,
    body: lastLines || session.taskTitle || 'The agent needs your input.',
    silent: false,
  });
  n.on('click', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    }
    emit('ui:focusSession', { sessionId: id });
  });
  n.show();
}

export function forgetStatus(id: string): void {
  previous.delete(id);
}
