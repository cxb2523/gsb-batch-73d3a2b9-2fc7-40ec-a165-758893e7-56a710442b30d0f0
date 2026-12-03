import { app, BrowserWindow, shell, session } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME } from '@shared/config';
import { setTrustedOrigin } from './ipc/router';
import { logger } from './log/logger';

const log = logger('window');

/** The app icon (taskbar / dock while running; installers embed it via electron-builder). */
function iconPath(): string | null {
  const p = join(app.getAppPath(), 'build', 'icon.png');
  return existsSync(p) ? p : null;
}

export function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    backgroundColor: '#0b0c0e',
    ...(iconPath() ? { icon: iconPath()! } : {}),
    frame: isMac, // macOS keeps native traffic lights inside our custom title bar
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const rendererFile = join(__dirname, '../renderer/index.html');
  const fileUrl = pathToFileURL(rendererFile).href;
  setTrustedOrigin((url) => (devUrl ? url.startsWith(devUrl) : url.startsWith(fileUrl)));

  // No remote content: block navigation and new windows; open http(s) links externally.
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith(fileUrl);
    if (!allowed) {
      e.preventDefault();
      log.warn('Blocked navigation', { url });
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'clipboard-sanitized-write' || permission === 'clipboard-read');
  });

  win.once('ready-to-show', () => win.show());

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(rendererFile);
  return win;
}
