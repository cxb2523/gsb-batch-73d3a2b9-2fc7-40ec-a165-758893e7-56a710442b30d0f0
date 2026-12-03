/**
 * Captures desktop and mobile screenshots of an active rhythm round for visual
 * inspection of the strike line / target rings.
 */
import { spawn } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const OUT_DIR = process.argv[3] || 'D:/workspace/12-04/67191/A/attempt-1/temp';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9339;
const userDataDir = String.raw`D:\workspace\12-04\67191\A\attempt-1\temp\typerush-shot-` + process.pid;

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (m, p = {}) =>
  new Promise((r, j) => {
    const id = nextId++;
    pending.set(id, { r, j });
    ws.send(JSON.stringify({ id, method: m, params: p }));
  });
async function evaluate(e) {
  const x = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
  return x.result.value;
}
async function connect() {
  for (let i = 0; i < 80; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const pg = l.find(t => t.type === 'page');
      if (pg) return pg.webSocketDebuggerUrl;
    } catch {
      /* start */
    }
    await sleep(250);
  }
  throw new Error('no cdp');
}
async function waitFor(expr, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await evaluate(expr)) return true;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  return false;
}

async function bootstrap() {
  const url = await connect();
  ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.j(new Error(JSON.stringify(m.error)));
      else p.r(m.result);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
}

async function startRound() {
  await evaluate(`(() => {
    const b = Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent||''));
    b?.click();
  })()`);
  return waitFor(`window.__TYPErushProbe && window.__TYPErushProbe.gameState === "playing"`);
}

async function capture(name) {
  const res = await send('Page.captureScreenshot', { format: 'png' });
  const path = `${OUT_DIR}/${name}.png`;
  writeFileSync(path, Buffer.from(res.data, 'base64'));
  console.log(`SHOT ${path}`);
}

async function main() {
  await bootstrap();

  // Desktop 1280x800
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false
  });
  await send('Page.navigate', { url: BASE_URL });
  await waitFor(`!!Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent||''))`);
  await startRound();
  await sleep(1200); // let a note approach the line
  await capture('rhythm-desktop');

  // Mobile 390x844 with virtual keyboard
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true
  });
  await send('Page.navigate', { url: BASE_URL });
  await waitFor(`!!Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent||''))`);
  await startRound();
  await sleep(1200);
  await capture('rhythm-mobile');
}

main()
  .catch(e => {
    console.error('SHOT ERROR', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    chrome.kill();
    await sleep(300);
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
