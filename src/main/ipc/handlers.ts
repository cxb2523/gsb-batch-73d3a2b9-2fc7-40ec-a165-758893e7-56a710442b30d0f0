import { app, BrowserWindow, shell } from 'electron';
import { APP_NAME } from '@shared/config';
import { getDb } from '../db/connection';
import { onLog, tail } from '../log/logger';
import { registerSessionHandlers } from './sessionHandlers';
import { applyStatusSettings } from '../status/notify';
import { registerProviderHandlers } from './providerHandlers';
import { registerGitHandlers } from './gitHandlers';
import { registerCheckpointHandlers } from './checkpointHandlers';
import { registerContextHandlers } from './contextHandlers';
import { registerTeamHandlers } from './teamHandlers';
import { registerWorkflowHandlers } from './workflowHandlers';
import { registerInsightHandlers } from './insightHandlers';
import { registerChatHandlers } from './chatHandlers';
import { readSettings, writeSettings } from '../services/settings';
import { emit, handle } from './router';

export function registerIpc(): void {
  handle('app:info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron ?? '',
    node: process.versions.node,
    userDataPath: app.getPath('userData'),
  }));

  handle('window:minimize', (_req, e) => {
    BrowserWindow.fromWebContents(e.sender)?.minimize();
  });
  handle('window:toggleMaximize', (_req, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  handle('window:close', (_req, e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
  });

  handle('settings:get', () => readSettings(getDb()));
  handle('settings:set', (patch) => {
    const s = writeSettings(getDb(), patch);
    applyStatusSettings(s);
    emit('settings:changed', s);
    return s;
  });

  handle('log:tail', (req) => tail(req?.limit ?? 500));
  onLog((entry) => emit('log:entry', entry));
  handle('shell:openExternal', ({ url }) => shell.openExternal(url));

  registerSessionHandlers();
  registerProviderHandlers();
  registerGitHandlers();
  registerCheckpointHandlers();
  registerContextHandlers();
  registerTeamHandlers();
  registerWorkflowHandlers();
  registerInsightHandlers();
  registerChatHandlers();
}
