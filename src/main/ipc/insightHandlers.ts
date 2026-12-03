// IPC for usage analytics, transcript history and app paths.
import { app, BrowserWindow, dialog, shell } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDb } from '../db/connection';
import { replay, search } from '../history/history';
import { exportCsv, summary } from '../usage/usage';
import { handle } from './router';

export function registerInsightHandlers(): void {
  handle('usage:summary', ({ from, to, workspaceId }) => summary(getDb(), from, to, workspaceId));
  handle('usage:exportCsv', async ({ from, to }, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      defaultPath: `agentbase-usage-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    writeFileSync(res.filePath, exportCsv(getDb(), from, to), 'utf8');
    return res.filePath;
  });
  handle('history:search', (q) => search(q));
  handle('history:replay', ({ sessionId }) => replay(sessionId));
  handle('app:paths', () => {
    const u = app.getPath('userData');
    return {
      userData: u,
      logs: join(u, 'logs'),
      transcripts: join(u, 'transcripts'),
      checkpoints: join(u, 'checkpoints'),
    };
  });
  handle('app:openPath', ({ which }) => {
    const u = app.getPath('userData');
    void shell.openPath(which === 'logs' ? join(u, 'logs') : u);
  });
}
