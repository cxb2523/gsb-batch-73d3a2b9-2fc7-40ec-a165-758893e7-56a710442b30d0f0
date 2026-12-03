#!/usr/bin/env node
// Local end-to-end verification for PocketSync's audio chain.
//
// Runs the REAL built app (public/js/main.js) in Chrome via the DevTools
// Protocol with an instrumented mock AudioContext injected before the app
// boots. Verifies acceptance checks A1-A6 from the task:
//   A1 play + BPM change -> old source stopped, exactly one live source,
//      rebuilt buffer uses the new BPM
//   A2 after stop the position poll never updates state / pinger clears
//   A3 a burst of slider events coalesces into far fewer rebuilds and the
//      released/final value wins
//   A4 rapid play/stop clicks throw nothing and leave no sounding source
//   A5 AudioContext is closed on stop and recreated on replay
//   A6 BPM 60-240 / swing 0-75 bounds and localStorage persistence survive
//      reload
//
// Usage: node test/verify-audio-chain.mjs
//   CHROME_BIN=/path/to/chrome.exe  override Chrome location
//   KEEP_PROFILE=1                  keep the temporary Chrome profile
//
// Requires the app to be built first (e.g. `npx shadow-cljs compile app`
// or `make`). This script only uses Node built-ins (Node >= 18).

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const TEMP_ROOT = path.resolve(REPO_ROOT, '..', 'temp');
const PROFILE_DIR = path.join(TEMP_ROOT, 'chrome-verify-profile');

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const results = [];
const pageErrors = [];
const consoleErrors = [];

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: detail ? String(detail) : '' });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, { timeout = 15000, interval = 60 } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timed out: ${label}${lastErr ? ` (${lastErr.message})` : ''}`);
}

// --- tiny static file server for public/ -----------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (urlPath === '/') urlPath = '/index.html';
        const filePath = path.join(PUBLIC_DIR, urlPath);
        if (!filePath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403); res.end('forbidden'); return;
        }
        fs.readFile(filePath, (err, data) => {
          if (err) { res.writeHead(404); res.end('not found'); return; }
          res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
          res.end(data);
        });
      } catch (e) {
        res.writeHead(500); res.end(String(e));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

// --- CDP client (global WebSocket in Node 24) ------------------------------

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('CDP websocket error')));
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.method || 'CDP'}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.eventHandlers) h(msg);
      }
    });
  }
  onEvent(h) { this.eventHandlers.push(h); }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`page eval exception: ${d.text} ${d.exception?.description || ''}`);
    }
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForCdp(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return await r.json();
    } catch (e) { lastErr = e; }
    await sleep(200);
  }
  throw new Error(`Chrome CDP endpoint on port ${port} never became ready${lastErr ? ` (${lastErr.message})` : ''}`);
}

async function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error('No Chrome/Edge binary found; set CHROME_BIN');
}

// Mock WebAudio injected before the app bundle runs. Records every context
// and source and advances currentTime like a real clock.
const MOCK_AUDIO_SOURCE = `
(() => {
  if (window.__AUDIO_MOCK__) return;
  const contexts = [];
  const sources = [];
  let sourceSeq = 0;
  class MockBuffer {
    constructor(channels, length, rate) {
      this.numberOfChannels = channels;
      this.length = length;
      this.sampleRate = rate;
      this.duration = length / rate;
      this._data = [];
      for (let c = 0; c < channels; c++) this._data.push(new Float32Array(length));
    }
    getChannelData(i) { return this._data[i]; }
  }
  class MockSource {
    constructor(ctx) {
      this.context = ctx; this.id = ++sourceSeq;
      this.buffer = null; this.loop = false; this.t_start = 0;
      this.started = false; this.stopped = false;
      this.startArgs = []; this._connected = false;
      sources.push(this);
    }
    connect() { this._connected = true; return this; }
    disconnect() { this._connected = false; }
    start(when, offset) {
      this.started = true;
      this.startArgs.push({ when: when == null ? null : when, offset: offset == null ? 0 : offset });
      this.context._active.add(this);
    }
    stop() { if (this.stopped) return; this.stopped = true; this.context._active.delete(this); }
    addEventListener() {} removeEventListener() {}
  }
  class MockContext {
    constructor() {
      this.sampleRate = 44100; this.currentTime = 0; this.state = 'running';
      this.numberOfChannels = 2; this.destination = {};
      this._active = new Set(); this._closed = false;
      contexts.push(this);
      this._clock = setInterval(() => { if (this.state === 'running') this.currentTime += 0.016; }, 16);
    }
    createBuffer(channels, length, rate) { return new MockBuffer(channels, length, rate || this.sampleRate); }
    createBufferSource() { return new MockSource(this); }
    createGain() {
      const p = { value: 1, setValueAtTime(){}, linearRampToValueAtTime(){}, exponentialRampToValueAtTime(){}, cancelScheduledValues(){}, setTargetAtTime(){} };
      return { gain: p, connect(){ return this; }, disconnect(){} };
    }
    resume() { this.state = 'running'; return Promise.resolve(); }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    close() {
      this.state = 'closed'; this._closed = true;
      clearInterval(this._clock);
      for (const s of Array.from(this._active)) { s.stopped = true; }
      this._active.clear();
      return Promise.resolve();
    }
    addEventListener() {} removeEventListener() {}
  }
  window.AudioContext = MockContext;
  window.webkitAudioContext = MockContext;
  window.__AUDIO_MOCK__ = {
    contexts, sources,
    contextCount: () => contexts.length,
    activeCount: () => contexts.reduce((n, c) => n + c._active.size, 0),
    allSourcesStopped: () => sources.every((s) => s.stopped),
    latestContext: () => contexts[contexts.length - 1] || null,
    latestSource: () => sources[sources.length - 1] || null,
    reset() { contexts.length = 0; sources.length = 0; },
  };
})();
`;

const PAGE_HELPERS = `
window.__pt = {
  slider(i) { return document.querySelectorAll('input[type=range]')[i]; },
  setSlider(i, value, { burst = null, release = true } = {}) {
    const input = window.__pt.slider(i);
    const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    const set = proto.set;
    const values = burst || [value];
    for (const v of values) {
      set.call(input, String(v));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    set.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (release) input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return input.value;
  },
  clickPlay() { document.querySelector('#play').click(); return true; },
  pingerOn() { return document.querySelector('#pinger')?.classList.contains('on') || false; },
  bpmText() { return document.querySelector('#bpm')?.textContent.trim() || null; },
  snap() { return window.PocketSyncDebug ? window.PocketSyncDebug.snapshot() : null; },
};
`;

async function main() {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch {}
  fs.mkdirSync(PROFILE_DIR, { recursive: true });

  if (!fs.existsSync(path.join(PUBLIC_DIR, 'js', 'main.js'))) {
    console.error('ERROR: public/js/main.js not found. Build the app first (shadow-cljs compile app).');
    process.exit(2);
  }

  const chromeBin = await findChrome();
  const server = await startStaticServer();
  const httpPort = server.address().port;
  const baseUrl = `http://127.0.0.1:${httpPort}/index.html`;
  const cdpPort = await getFreePort();

  const chrome = spawn(chromeBin, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--window-size=420,900',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let chromeStderr = '';
  chrome.stderr.on('data', (d) => { chromeStderr += d.toString(); });
  chrome.on('error', (e) => { chromeStderr += `\nspawn error: ${e.message}`; });

  let cdp;
  try {
    const version = await waitForCdp(cdpPort);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('no page target in CDP list');
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.ready;
    cdp.onEvent((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        pageErrors.push(`${d.text} ${d.exception?.description || ''}`.trim());
      } else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error')) {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (!/cordova\.js|Failed to load resource/i.test(text)) consoleErrors.push(text);
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable').catch(() => {});
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK_AUDIO_SOURCE + '\n' + PAGE_HELPERS });

    console.log(`Chrome: ${version.Browser || chromeBin}`);
    console.log(`Serving ${PUBLIC_DIR} at ${baseUrl}`);

    await cdp.send('Page.navigate', { url: baseUrl });
    await waitFor('PocketSyncDebug + play button', async () =>
      cdp.eval(`!!(window.PocketSyncDebug && document.querySelector('#play') && window.__pt)`),
      { timeout: 20000 });
    await sleep(300); // let initial renders / intervals settle

    const evalJs = (expr) => cdp.eval(expr);
    const snap = async () => evalJs('window.__pt.snap()');
    const mock = async (expr) => evalJs(`window.__AUDIO_MOCK__.${expr}`);

    // --- A6 baseline: ranges in markup -------------------------------------
    const ranges = await evalJs(`(() => {
      const [b, s] = window.__pt.slider(0) ? [window.__pt.slider(0), window.__pt.slider(1)] : [];
      return { bpmMin: b?.min, bpmMax: b?.max, swingMin: s?.min, swingMax: s?.max };
    })()`);
    check('A6 slider ranges unchanged (BPM 60-240, swing 0-75)',
      ranges.bpmMin === '60' && ranges.bpmMax === '240' &&
      ranges.swingMin === '0' && ranges.swingMax === '75',
      JSON.stringify(ranges));

    // --- Start playback ----------------------------------------------------
    await evalJs('window.__pt.clickPlay()');
    await waitFor('playing + one live mock source', async () => {
      const s = await snap();
      const active = await mock('activeCount()');
      return s && s.playing === true && s['context-alive'] === true && s['source-alive'] === true && active === 1;
    });
    const startSnap = await snap();
    check('play creates exactly one AudioContext and one source',
      startSnap.stats['contexts-created'] === 1 && startSnap.stats['sources-swapped'] === 1 &&
      await mock('contextCount()') === 1,
      JSON.stringify(startSnap.stats));
    const initialDur = await evalJs(`window.__AUDIO_MOCK__.latestSource().buffer.duration`);
    check('initial buffer uses BPM 90 (2 slices, duration ~0.6667s)',
      Math.abs(initialDur - 2 * Math.floor((30 / 90) * 44100) / 44100) < 1e-6,
      `duration=${initialDur}`);

    // --- A3: burst of slider events coalesces to one rebuild ---------------
    const beforeCoalesce = (await snap()).stats['buffers-built'];
    const burstResult = await evalJs(`window.__pt.setSlider(0, 150, { burst: ${JSON.stringify(
      Array.from({ length: 20 }, (_, i) => Math.round(90 + (i * 60) / 19)))}, release: false })`);
    check('slider burst updates the displayed value immediately', burstResult === '150', `input value=${burstResult}`);
    await sleep(300); // > debounce window (80ms)
    const afterCoalesce = await snap();
    const coalesceBuilds = afterCoalesce.stats['buffers-built'] - beforeCoalesce;
    check('A3 high-frequency changes coalesce into a single trailing rebuild',
      coalesceBuilds === 1, `buffers-built delta=${coalesceBuilds} for ~40 events`);
    check('A3 coalesced rebuild picked up the final burst value (BPM 150)',
      afterCoalesce.bpm === 150, `snap.bpm=${afterCoalesce.bpm}`);
    const dur150 = await evalJs(`window.__AUDIO_MOCK__.latestSource().buffer.duration`);
    check('rebuilt buffer duration matches BPM 150 (~0.4s)',
      Math.abs(dur150 - 2 * Math.floor((30 / 150) * 44100) / 44100) < 1e-6, `duration=${dur150}`);
    check('A1/A3 only one source remains live after coalesced swap',
      await mock('activeCount()') === 1 && await mock('allSourcesStopped()') === false,
      `active=${await mock('activeCount()')}`);

    // --- A1: drag to 180 and release -> immediate final rebuild -------------
    const beforeRelease = (await snap()).stats['buffers-built'];
    const releaseVal = await evalJs(`window.__pt.setSlider(0, 180, { burst: [150,154,158,162,166,170,174,178], release: true })`);
    const afterRelease = await snap();
    const releaseBuilds = afterRelease.stats['buffers-built'] - beforeRelease;
    check('A1 release flushes the final parameter with exactly one rebuild',
      releaseVal === '180' && releaseBuilds === 1 && afterRelease.bpm === 180,
      `value=${releaseVal} builds=${releaseBuilds} bpm=${afterRelease.bpm}`);
    const dur180 = await evalJs(`window.__AUDIO_MOCK__.latestSource().buffer.duration`);
    check('A1 new source loops with new BPM 180 buffer (~0.3333s)',
      Math.abs(dur180 - 2 * Math.floor((30 / 180) * 44100) / 44100) < 1e-6, `duration=${dur180}`);
    check('A1 old source was stopped and released; exactly one live source',
      await mock('activeCount()') === 1, `active=${await mock('activeCount()')}`);
    const stoppedSources = await evalJs(`window.__AUDIO_MOCK__.sources.filter(s => s.stopped).length`);
    const totalSources = await mock('sources.length');
    check('A1 previous sources are all stopped (no overlap)',
      stoppedSources >= 2 && stoppedSources === totalSources - 1,
      `stopped=${stoppedSources}/${totalSources}`);
    check('A1 parameter change did not create a second AudioContext',
      await mock('contextCount()') === 1 && afterRelease.stats['contexts-created'] === 1,
      `contexts=${await mock('contextCount()')}`);

    // --- Polling is alive while playing ------------------------------------
    const p1 = await evalJs(`window.__pt.snap()['playback-position']`);
    await sleep(140);
    const p2 = await evalJs(`window.__pt.snap()['playback-position']`);
    check('position poll updates while playing',
      Array.isArray(p1) && Array.isArray(p2) && (p1[0] !== p2[0] || p1[1] !== p2[1]),
      `${JSON.stringify(p1)} -> ${JSON.stringify(p2)}`);

    // --- A2: stop freezes and clears the indicator -------------------------
    await evalJs('window.__pt.clickPlay()');
    // stop! dissocs :playing (as the original did), so the value is null/undefined;
    // treat any non-true value as stopped.
    await waitFor('playing flag cleared after stop', async () => !(await snap()).playing);
    const posAtStop = await snap();
    check('A2 playback-position state is cleared on stop',
      posAtStop['playback-position'] === null, JSON.stringify(posAtStop['playback-position']));
    await waitFor('pinger loses on class after stop', async () => !(await evalJs('window.__pt.pingerOn()')),
      { timeout: 2000 });
    await sleep(400);
    const posAfterWait = await snap();
    check('A2 poll no longer updates state after stop',
      posAfterWait['playback-position'] === null && posAfterWait['source-alive'] === false,
      `pos=${JSON.stringify(posAfterWait['playback-position'])}`);
    check('A2 stop stops the source and closes the context (source-first order)',
      await mock('activeCount()') === 0 && await mock('allSourcesStopped()') === true &&
      await mock('latestContext().state') === 'closed',
      `active=${await mock('activeCount()')} ctxState=${await mock('latestContext().state')}`);
    check('A5 context closed exactly once per play session',
      posAfterWait.stats['contexts-created'] === 1 && posAfterWait.stats['contexts-closed'] === 1,
      JSON.stringify({ c: posAfterWait.stats['contexts-created'], x: posAfterWait.stats['contexts-closed'] }));

    // --- A4: rapid play/stop clicking --------------------------------------
    const rapidActive = await evalJs(`(() => {
      const btn = document.querySelector('#play');
      for (let i = 0; i < 10; i++) btn.click();   // 5 full play/stop cycles
      return window.__AUDIO_MOCK__.activeCount();
    })()`);
    const rapidSnap = await snap();
    check('A4 ten rapid play/stop clicks leave zero live sources',
      rapidActive === 0 && !rapidSnap.playing, `active=${rapidActive} playing=${rapidSnap.playing}`);
    check('A4 no source survives the rapid toggles',
      await mock('allSourcesStopped()') === true,
      `sources=${await mock('sources.length')}`);
    check('A4 each rapid cycle created and closed its own context (6 total)',
      rapidSnap.stats['contexts-created'] === 6 && rapidSnap.stats['contexts-closed'] === 6 &&
      await mock('contextCount()') === 6 &&
      (await evalJs(`window.__AUDIO_MOCK__.contexts.every(c => c.state === 'closed')`)) === true,
      JSON.stringify(rapidSnap.stats));
    check('A4 no uncaught page exceptions during rapid toggles',
      pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

    // --- A5: replay recreates the context and resumes the chain ------------
    await evalJs('window.__pt.clickPlay()');
    await waitFor('replay starts a fresh session', async () => {
      const s = await snap();
      return s.playing === true && s['context-alive'] === true && s['source-alive'] === true &&
        await mock('activeCount()') === 1;
    });
    const replaySnap = await snap();
    check('A5 replay creates a new AudioContext after close',
      replaySnap.stats['contexts-created'] === 7 && await mock('contextCount()') === 7 &&
      await mock('latestContext().state') === 'running',
      JSON.stringify(replaySnap.stats));
    const replayDur = await evalJs(`window.__AUDIO_MOCK__.latestSource().buffer.duration`);
    check('A5 replay loops with the persisted in-memory BPM 180',
      Math.abs(replayDur - dur180) < 1e-9, `duration=${replayDur}`);
    await evalJs('window.__pt.clickPlay()');
    await waitFor('replay stop completes', async () => !(await snap()).playing);
    const finalActive = await mock('activeCount()');
    const finalCtxState = await mock('latestContext().state');
    check('A5 final stop closes the recreated context and silences sources',
      finalActive === 0 && finalCtxState === 'closed',
      `active=${finalActive} ctxState=${finalCtxState}`);

    // --- A6: boundary values persist across reload ------------------------
    await evalJs(`window.__pt.setSlider(0, 240, { release: true })`);
    await evalJs(`window.__pt.setSlider(1, 75, { release: true })`);
    await sleep(400); // storage-atom debounced write (10ms) + margin
    await cdp.send('Page.navigate', { url: baseUrl });
    await waitFor('reloaded app', async () =>
      cdp.eval(`!!(window.PocketSyncDebug && document.querySelector('#bpm') && window.__pt)`), { timeout: 20000 });
    await sleep(400);
    const maxAfterReload = await evalJs(`({ bpm: window.__pt.bpmText(), bpmVal: window.__pt.slider(0).value, swingVal: window.__pt.slider(1).value, snap: window.__pt.snap() })`);
    check('A6 max BPM 240 / swing 75 restored after reload',
      maxAfterReload.bpm === '240' && maxAfterReload.bpmVal === '240' && maxAfterReload.swingVal === '75' &&
      maxAfterReload.snap.bpm === 240 && maxAfterReload.snap.swing === 75,
      JSON.stringify({ bpm: maxAfterReload.bpm, bpmVal: maxAfterReload.bpmVal, swingVal: maxAfterReload.swingVal }));

    await evalJs(`window.__pt.setSlider(0, 60, { release: true })`);
    await evalJs(`window.__pt.setSlider(1, 0, { release: true })`);
    await sleep(400);
    await cdp.send('Page.navigate', { url: baseUrl });
    await waitFor('second reload', async () =>
      cdp.eval(`!!(window.PocketSyncDebug && document.querySelector('#bpm'))`), { timeout: 20000 });
    await sleep(400);
    const minAfterReload = await evalJs(`({ bpm: window.__pt.bpmText(), bpmVal: window.__pt.slider(0).value, swingVal: window.__pt.slider(1).value })`);
    check('A6 min BPM 60 / swing 0 restored after reload',
      minAfterReload.bpm === '60' && minAfterReload.bpmVal === '60' && minAfterReload.swingVal === '0',
      JSON.stringify(minAfterReload));

    // --- Final exception sweep ---------------------------------------------
    await sleep(200);
    check('no uncaught page exceptions across the whole session',
      pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
    check('no unexpected console errors (cordova.js 404 ignored)',
      consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));

  } catch (e) {
    console.error('HARNESS ERROR:', e.stack || e.message);
    if (chromeStderr) console.error('--- Chrome stderr (tail) ---\n' + chromeStderr.slice(-1500));
    results.push({ name: 'harness', ok: false, detail: e.stack || e.message });
  } finally {
    try { cdp?.close(); } catch {}
    try { server.close(); } catch {}
    try { chrome.kill(); } catch {}
    if (!process.env.KEEP_PROFILE) {
      try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch {}
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('Failed:');
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
