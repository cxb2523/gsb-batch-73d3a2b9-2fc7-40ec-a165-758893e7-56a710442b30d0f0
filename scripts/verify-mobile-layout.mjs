/**
 * Mobile-layout acceptance check: enables the virtual keyboard in a phone-sized
 * viewport and verifies the strike line + hit window move with it.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9337;
const userDataDir = `D:\\workspace\\12-04\\67191\\A\\attempt-1\\temp\\typerush-mobile-${process.pid}`;

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=390,844',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let ws = null;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
  return res.result.value;
}

async function connect() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* starting */
    }
    await sleep(250);
  }
  throw new Error('no CDP endpoint');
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

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true
  });

  await send('Page.navigate', { url: BASE_URL });
  const ready = await waitFor(
    `!!Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent||''))`
  );
  check('mobile menu rendered', ready);

  const keyboardRectVisible = `(() => {
    const el = document.querySelector('div[class*="touch-manipulation"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > window.innerHeight * 0.6;
  })()`;

  // Start the round first, then guarantee the virtual keyboard is ON through
  // the settings toggle if auto-detection did not enable it.
  await evaluate(`(() => {
    const start = Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent||''));
    start?.click();
  })()`);
  const playing = await waitFor(`window.__TYPErushProbe && window.__TYPErushProbe.gameState === "playing"`);
  check('mobile round starts', playing);

  if (!(await evaluate(keyboardRectVisible))) {
    await evaluate(`(() => {
      const options = Array.from(document.querySelectorAll('button')).find(b => /OPCIONES|OPTIONS/i.test(b.textContent||''));
      options?.click();
    })()`);
    await waitFor(`!!document.querySelector('[data-testid="toggle-touch-keyboard"]')`);
    const toggled = await evaluate(`(() => {
      const t = document.querySelector('[data-testid="toggle-touch-keyboard"]');
      if (!t) return false; t.click(); return true;
    })()`);
    check('touch keyboard toggle found', toggled);
    await evaluate(`(() => {
      const save = Array.from(document.querySelectorAll('button')).find(b => /GUARDAR|SAVE/i.test(b.textContent||''));
      save?.click();
    })()`);
    await sleep(400);
  } else {
    check('touch keyboard auto-enabled on mobile', true);
  }

  const keyboardVisible = await evaluate(keyboardRectVisible);
  check('virtual keyboard rendered on mobile', keyboardVisible);

  const snap = await evaluate('window.__TYPErushProbe');
  console.log('MOBILE PROBE:', JSON.stringify(snap));
  const expectedStrike = 844 * 0.5;
  check(
    'strike line at 50% when virtual keyboard shown',
    Math.abs(snap.strikeY - expectedStrike) < 2,
    `strikeY=${snap.strikeY} expected≈${expectedStrike}`
  );
  const tol = (20 + 22) / snap.strikeY; // ring 20, target note 22 on mobile
  check(
    'hit window derived from the moved strike line',
    Math.abs(snap.hitWindow.min - (1 - tol)) < 1e-6 && Math.abs(snap.hitWindow.max - (1 + tol)) < 1e-6,
    `window=[${snap.hitWindow.min.toFixed(4)}, ${snap.hitWindow.max.toFixed(4)}]`
  );

  const failed = results.filter(r => !r).length;
  console.log(`\nRESULT ${results.length - failed}/${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}

main()
  .catch(e => {
    console.error('DRIVER ERROR', e);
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
