import { app, BrowserWindow } from 'electron';
import { cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { APP_ID, APP_NAME } from '@shared/config';
import { openDatabase, setDb } from './db/connection';
import { initLogFile, logger } from './log/logger';
import { registerIpc } from './ipc/handlers';
import { createMainWindow } from './window';
import { startServices, stopServices } from './services/lifecycle';
import { initSessions, shutdownSessions } from './services/sessions';
import { initTranscripts } from './pty/transcript';
import { initHistory } from './history/history';
import { stopAllWatchers } from './claims/claims';
import './gateway'; // registers the gateway service and launch contributor
import './services/agentContext'; // memory, MCP servers and skill permissions for sessions
import './teams'; // agent teams: internal MCP server, messages and tasks

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// Allow tests to isolate app data.
if (process.env.AGENTBASE_USER_DATA) app.setPath('userData', process.env.AGENTBASE_USER_DATA);

const log = logger('app');

const DB_FILE = 'agentbase.db';
const LEGACY_DB_FILE = 'hive.db';

/**
 * Early builds used the working name "Hive" for the data folder and database file. Carry an
 * existing installation over once: copy the old folder (never move it), then rename the
 * database file in place.
 */
function migrateLegacyUserData(userData: string): void {
  if (process.env.AGENTBASE_USER_DATA) return;
  const legacy = join(app.getPath('appData'), 'Hive');
  const hasDb = existsSync(join(userData, DB_FILE)) || existsSync(join(userData, LEGACY_DB_FILE));
  if (!hasDb && existsSync(join(legacy, LEGACY_DB_FILE))) {
    try {
      mkdirSync(userData, { recursive: true });
      cpSync(legacy, userData, { recursive: true, errorOnExist: false });
    } catch (err) {
      console.error('Could not migrate data from the previous app folder:', err);
    }
  }
  if (!existsSync(join(userData, DB_FILE)) && existsSync(join(userData, LEGACY_DB_FILE))) {
    try {
      for (const ext of ['', '-wal', '-shm']) {
        const from = join(userData, LEGACY_DB_FILE + ext);
        if (existsSync(from)) renameSync(from, join(userData, DB_FILE + ext));
      }
    } catch (err) {
      console.error('Could not rename the database file:', err);
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  void app.whenReady().then(async () => {
    const userData = app.getPath('userData');
    migrateLegacyUserData(userData);
    initLogFile(join(userData, 'logs'));
    log.info(`${APP_NAME} starting`, { version: app.getVersion(), platform: process.platform });
    const db = openDatabase(join(userData, DB_FILE));
    setDb(db);
    initTranscripts(join(userData, 'transcripts'));
    initSessions();
    initHistory();
    registerIpc();
    await startServices();
    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  let stopping = false;
  app.on('before-quit', (e) => {
    if (stopping) return;
    stopping = true;
    e.preventDefault();
    void shutdownSessions()
      .catch((err) => log.error('shutdown sessions failed', err))
      .then(() => stopAllWatchers())
      .then(() => stopServices())
      .finally(() => app.exit(0));
  });
}
