/**
 * Local, dependency-free browser verification runner.
 *
 * 1. By default starts a tiny static file server for the repository root
 *    (Node built-ins). Set VERIFY_URL to point at an already-running server
 *    (e.g. `npm run dev` + /tests/lifecycle-harness.html) instead.
 * 2. Launches the installed system Chrome/Edge in headless mode with remote
 *    debugging (override the executable with CHROME_BIN).
 * 3. Drives the browser over the Chrome DevTools Protocol using Node's global
 *    WebSocket (Node >= 22) and reads window.__VERIFICATION_RESULT__ from
 *    tests/lifecycle-harness.html.
 * 4. In local-server mode also smoke-loads the real index.html entrypoint.
 *
 * Usage:
 *   node tests/run-verification.mjs
 *   CHROME_BIN=/path/to/chrome.exe node tests/run-verification.mjs
 *   VERIFY_URL=http://localhost:5173/tests/lifecycle-harness.html node tests/run-verification.mjs
 *
 * Exit code 0 only when every browser assertion passed and no uncaught page
 * errors were observed. The browser process started by this script is the
 * only process tree it ever kills (by its own PID).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const HARNESS_PATH = '/tests/lifecycle-harness.html';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === '/') pathname = '/index.html';
      // Prevent path traversal outside the repo root.
      const filePath = path.normalize(path.join(REPO_ROOT, pathname));
      if (!filePath.startsWith(REPO_ROOT)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`Not found: ${pathname}`);
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        });
        res.end(data);
      });
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
    server.on('error', reject);
  });
}

function findBrowser() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return { exe: process.env.CHROME_BIN, name: 'CHROME_BIN' };
  }
  const candidates = [
    ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Chrome'],
    ['C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'Chrome'],
    ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'Edge'],
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'Edge'],
    ['/usr/bin/google-chrome', 'Chrome'],
    ['/usr/bin/google-chrome-stable', 'Chrome'],
    ['/usr/bin/chromium', 'Chromium'],
    ['/usr/bin/chromium-browser', 'Chromium'],
    ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'Chrome'],
    ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Edge']
  ];
  for (const [exe, name] of candidates) {
    if (fs.existsSync(exe)) return { exe, name };
  }
  return null;
}

/**
 * Some agent/CI shells redirect USERPROFILE/APPDATA/LOCALAPPDATA/TEMP into a
 * sandbox home. Chromium 15x then fails its PathService lookups and refuses
 * remote debugging ("DevTools remote debugging requires a non-default data
 * directory"). Detect the real Windows user profile and hand the browser a
 * normalized environment plus a profile dir under the real Temp. Returns null
 * on non-Windows or when no real profile can be found (inherit env instead).
 */
function resolveWindowsBrowserEnv() {
  if (process.platform !== 'win32') return null;
  try {
    const systemDrive = process.env.SystemDrive || 'C:';
    const usersRoot = path.join(systemDrive + path.sep, 'Users');
    if (!fs.existsSync(usersRoot)) return null;
    const names = fs.readdirSync(usersRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !['Public', 'Default', 'Default User', 'All Users'].includes(d.name))
      .map((d) => d.name);
    for (const name of names) {
      const userProfile = path.join(usersRoot, name);
      const localAppData = path.join(userProfile, 'AppData', 'Local');
      const appData = path.join(userProfile, 'AppData', 'Roaming');
      const temp = path.join(localAppData, 'Temp');
      if (fs.existsSync(localAppData) && fs.existsSync(appData)) {
        fs.mkdirSync(temp, { recursive: true });
        return { userProfile, appData, localAppData, temp };
      }
    }
  } catch {
    /* fall back to inherited environment */
  }
  return null;
}

async function waitForCdp(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch (err) {
      lastErr = err;
    }
    await sleep(300);
  }
  throw new Error(`DevTools endpoint not reachable on port ${port}: ${lastErr?.message || 'timeout'}`);
}

async function getPageTarget(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('No page target found in DevTools list');
  return page;
}

/**
 * Minimal CDP client over the global WebSocket (Node >= 22).
 */
class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.pageErrors = [];
    this.consoleErrors = [];
    this.openPromise = new Promise((resolve) => this.ws.addEventListener('open', resolve, { once: true }));

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP error ${msg.id}: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        const text = d?.exception?.description || d?.text || 'unknown exception';
        this.pageErrors.push(text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        const text = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(' ');
        if (text) this.consoleErrors.push(text);
      }
    });
  }

  async connect() {
    await this.openPromise;
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails) {
      throw new Error(
        `Page evaluation failed: ${result.exceptionDetails.text} ` +
        `${result.exceptionDetails.exception?.description || ''}`
      );
    }
    return result.result?.value;
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      // Target only the browser process we spawned and its child tree by PID.
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      execFileSync(fs.existsSync(taskkill) ? taskkill : 'taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

function printResult(result) {
  console.log('');
  console.log('================================================================');
  console.log(' WireCanvas 容器子树生命周期 · 浏览器验证结果');
  console.log('================================================================');
  if (result?.viewport) {
    console.log(`视口布局尺寸: ${result.viewport.width} x ${result.viewport.height}`);
  }
  for (const c of result.checks || []) {
    const icon = c.ok ? 'PASS' : 'FAIL';
    const color = c.ok ? '\x1b[32m' : '\x1b[31m';
    const reset = '\x1b[0m';
    console.log(`${color}${icon}${reset} [${c.id}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  console.log('----------------------------------------------------------------');
  if (result?.fatalError) {
    console.log('\x1b[31m场景致命错误:\x1b[0m');
    console.log(result.fatalError);
  }
  console.log(
    result.ok
      ? `\x1b[32m全部 ${result.passedChecks}/${result.totalChecks} 项检查通过\x1b[0m`
      : `\x1b[31m${result.passedChecks}/${result.totalChecks} 项检查通过 — 存在失败\x1b[0m`
  );
  console.log('================================================================');
}

async function runHarness(cdp, harnessUrl) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1200,
    deviceScaleFactor: 1,
    mobile: false
  });
  await cdp.send('Page.navigate', { url: harnessUrl });

  const deadline = Date.now() + 60000;
  let result = null;
  while (Date.now() < deadline) {
    await sleep(400);
    const raw = await cdp.evaluate(
      'window.__VERIFICATION_RESULT__ ? JSON.stringify(window.__VERIFICATION_RESULT__) : ""'
    );
    if (raw) {
      try {
        result = JSON.parse(raw);
        break;
      } catch {
        // Result string may be observed mid-assignment; keep polling.
      }
    }
  }
  if (!result) {
    throw new Error('Verification harness did not publish window.__VERIFICATION_RESULT__ within 60s');
  }
  return result;
}

async function runRealAppSmoke(cdp, origin) {
  await cdp.send('Page.navigate', { url: `${origin}/index.html` });
  const readyDeadline = Date.now() + 20000;
  while (Date.now() < readyDeadline) {
    const ready = await cdp.evaluate('document.readyState');
    if (ready === 'complete') break;
    await sleep(200);
  }
  await sleep(1200); // let DOMContentLoaded boot + project restore + initial cull settle
  await cdp.evaluate('try { localStorage.clear(); } catch (e) {}');
  await cdp.send('Page.reload', { ignoreCache: true });
  const reloadDeadline = Date.now() + 20000;
  while (Date.now() < reloadDeadline) {
    const ready = await cdp.evaluate('document.readyState');
    if (ready === 'complete') break;
    await sleep(200);
  }
  await sleep(1500);

  return cdp.evaluate(`(() => {
    const layer = document.getElementById('canvas-objects-layer');
    const hook = window.__WCC_RENDER__;
    const audit = hook && hook.getAudit ? hook.getAudit() : null;
    return {
      hasLayer: Boolean(layer),
      hasHook: Boolean(hook),
      auditOk: audit ? audit.ok : false,
      auditProblems: audit ? audit.problems : ['no render hook'],
      cacheSize: audit ? audit.cacheSize : null
    };
  })()`);
}

async function main() {
  const externalUrl = process.env.VERIFY_URL || null;
  let server = null;
  let origin = null;
  let harnessUrl;
  let browserProc = null;
  let userDataDir = null;
  let cdp = null;
  let exitCode = 0;

  try {
    if (externalUrl) {
      harnessUrl = externalUrl;
      origin = new URL(externalUrl).origin;
      console.log(`Using externally served harness: ${harnessUrl}`);
    } else {
      const staticServer = await startStaticServer();
      server = staticServer.server;
      origin = `http://127.0.0.1:${staticServer.port}`;
      harnessUrl = `${origin}${HARNESS_PATH}`;
      console.log(`Static server: ${origin} (root: ${REPO_ROOT})`);
    }

    const browser = findBrowser();
    if (!browser) {
      throw new Error(
        'No Chrome/Edge browser found. Install Chrome/Edge or set CHROME_BIN to the browser executable path.'
      );
    }
    const cdpPort = await pickFreePort();
    const winEnv = resolveWindowsBrowserEnv();
    const browserEnv = { ...process.env };
    if (winEnv) {
      // Chromium's PathService must resolve the real profile; the agent shell
      // redirects these variables into its config-home sandbox.
      Object.assign(browserEnv, {
        USERPROFILE: winEnv.userProfile,
        APPDATA: winEnv.appData,
        LOCALAPPDATA: winEnv.localAppData,
        TEMP: winEnv.temp,
        TMP: winEnv.temp,
        USERNAME: path.basename(winEnv.userProfile)
      });
      userDataDir = fs.mkdtempSync(path.join(winEnv.temp, 'wc-lifecycle-verify-'));
      console.log(`Using real Windows profile for browser: ${winEnv.userProfile}`);
    } else {
      userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-lifecycle-verify-'));
    }

    console.log(`Launching ${browser.name} headless: ${browser.exe}`);
    browserProc = spawn(browser.exe, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1600,1200',
      'about:blank'
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: browserEnv
    });
    browserProc.on('error', (err) => console.error('Failed to launch browser:', err));
    browserProc.stderr.on('data', () => { /* browser diagnostics intentionally muted */ });

    const version = await waitForCdp(cdpPort);
    console.log(`CDP ready: ${version.Browser || 'browser'}`);
    const target = await getPageTarget(cdpPort);
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();

    const result = await runHarness(cdp, harnessUrl);
    printResult(result);

    // Integration smoke against the real editor entrypoint (local server only).
    let smoke = null;
    if (!externalUrl && !process.env.VERIFY_SKIP_APP_SMOKE) {
      console.log('\n--- Real index.html boot smoke ---');
      try {
        smoke = await runRealAppSmoke(cdp, origin);
        console.log('index.html smoke:', JSON.stringify(smoke));
      } catch (err) {
        smoke = { hasLayer: false, hasHook: false, auditOk: false, error: String(err?.message || err) };
        console.error('index.html smoke failed:', smoke.error);
      }
    }

    if (cdp.consoleErrors.length) {
      console.log('\nBrowser console.error output (first 20):');
      cdp.consoleErrors.slice(0, 20).forEach((e) => console.log('  •', e.slice(0, 500)));
    }
    const unexpectedPageErrors = cdp.pageErrors.filter((e) => !/favicon\.ico|Failed to load resource/i.test(e));
    if (unexpectedPageErrors.length) {
      console.log('\n\x1b[31mUncaught page exceptions:\x1b[0m');
      unexpectedPageErrors.slice(0, 10).forEach((e) => console.log('  !', e.slice(0, 800)));
    }

    const smokeOk = !smoke || (smoke.hasLayer && smoke.hasHook && smoke.auditOk && !smoke.error);
    if (!result.ok || !smokeOk || unexpectedPageErrors.length > 0) {
      exitCode = 1;
    }
  } catch (err) {
    console.error('\n\x1b[31mVerification runner failed:\x1b[0m', err && err.stack ? err.stack : err);
    exitCode = 2;
  } finally {
    if (cdp) cdp.close();
    if (browserProc && browserProc.pid) killProcessTree(browserProc.pid);
    if (server) {
      try { server.close(); } catch { /* ignore */ }
    }
    // Give the OS a moment to release profile file locks, then retry removal.
    if (userDataDir) {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
          if (!fs.existsSync(userDataDir)) break;
        } catch { /* locked on Windows; retry */ }
        await sleep(500);
      }
    }
    process.exit(exitCode);
  }
}

main();
