/**
 * Headless-Chrome CDP driver for manual verification of TypeRush's rhythm mode.
 * Zero dependencies: Node's built-in fetch/WebSocket + Chrome DevTools Protocol.
 *
 * Usage: node scripts/verify-rhythm.mjs [baseUrl]
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9333;

// Chrome on Windows rejects forward-slash / POSIX temp paths for
// --user-data-dir (it falls back to the default profile and refuses remote
// debugging), so the profile lives in a Windows-style absolute path.
const userDataDir = `D:\\workspace\\12-04\\67191\\A\\attempt-1\\temp\\typerush-cdp-${process.pid}`;
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1280,800',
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
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    throw new Error(
      `evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
    );
  }
  return res.result.value;
}

async function connect() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* browser still starting */
    }
    await sleep(250);
  }
  throw new Error('Chrome CDP endpoint did not appear');
}

async function waitFor(expression, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      /* page may be mid-navigation */
    }
    await sleep(150);
  }
  return false;
}

async function pressKey(char) {
  const code =
    char === ' '
      ? 'Space'
      : /[a-z]/i.test(char)
        ? `Key${char.toUpperCase()}`
        : char;
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: char,
    code,
    text: char,
    unmodifiedText: char
  });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: char, code });
}

async function probe() {
  return evaluate('window.__TYPErushProbe || null');
}

async function snapshot(label) {
  const p = await probe();
  console.log(`PROBE ${label}: ${JSON.stringify(p)}`);
  return p;
}

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Click a real on-screen button by its visible label (proves the UI path works). */
async function clickByText(pattern) {
  return evaluate(`(() => {
    const b = Array.from(document.querySelectorAll('button'))
      .find(el => ${pattern}.test(el.textContent || ''));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}

async function main() {
  const wsUrl = await connect();
  const { WebSocket } = globalThis;
  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false
  });
  await send('Page.navigate', { url: BASE_URL });

  const menuReady = await waitFor(
    `!!Array.from(document.querySelectorAll('button')).find(b => /EMPEZAR|START/i.test(b.textContent || ''))`
  );
  check('menu renders START button', menuReady);

  // Start the round through the actual UI button.
  const clickedStart = await clickByText('/EMPEZAR|START/i');
  check('START button clickable', clickedStart);
  const playing = await waitFor(
    `window.__TYPErushProbe && window.__TYPErushProbe.gameState === "playing"`
  );
  check('round enters playing state', playing);

  const initial = await snapshot('start');
  check(
    'start: every note belongs to the active word',
    initial &&
      initial.noteWordIds.length > 0 &&
      initial.noteWordIds.every(id => id === initial.currentWord.id),
    `word=${initial?.currentWord?.text}(${initial?.currentWord?.id})`
  );
  check(
    'start: strike line and hit window published',
    initial && typeof initial.strikeY === 'number' && initial.hitWindow.min < 1 && initial.hitWindow.max > 1,
    `strikeY=${initial?.strikeY} window=[${initial?.hitWindow?.min?.toFixed?.(3)}, ${initial?.hitWindow?.max?.toFixed?.(3)}]`
  );

  // --- Word change: type the current word to completion using real key events.
  const wordText = initial.currentWord.text;
  let typedAll = true;
  for (let i = 0; i < wordText.length; i++) {
    const char = wordText[i];
    const done = await waitFor(
      `(() => { const p = window.__TYPErushProbe; return p && p.currentWord && p.currentWord.typedIndex === ${i}; })()`,
      5000
    );
    if (!done) {
      typedAll = false;
      break;
    }
    // Press repeatedly until this letter registers. Presses outside the window
    // are rejected without advancing, so this converges when the note arrives.
    const deadline = Date.now() + 6000;
    let advanced = false;
    while (Date.now() < deadline) {
      const before = await probe();
      if (!before?.currentWord || before.currentWord.typedIndex !== i) {
        advanced = true;
        break;
      }
      await pressKey(char);
      await sleep(80);
      const after = await probe();
      if (
        after?.currentWord &&
        (after.currentWord.typedIndex === i + 1 || after.currentWord.id !== before.currentWord.id)
      ) {
        advanced = true;
        break;
      }
    }
    if (!advanced) {
      typedAll = false;
      break;
    }
  }
  check('word change: current word fully typed', typedAll, `word=${wordText}`);

  const afterWord = await snapshot('after word completion');
  check(
    'word change: old notes discarded, only new word notes remain',
    afterWord &&
      afterWord.noteWordIds.length > 0 &&
      afterWord.noteWordIds.every(id => id === afterWord.currentWord.id) &&
      afterWord.currentWord.id !== initial.currentWord.id,
    `notesWords=${afterWord ? [...new Set(afterWord.noteWordIds)].join(',') : '?'} activeWord=${afterWord ? afterWord.currentWord.id : '?'}`
  );
  check(
    'word change: new word starts at typedIndex 0',
    afterWord && afterWord.currentWord.typedIndex === 0
  );

  // --- Pause via the real HUD button (aria-label is derived from state text).
  const pausedClicked = await evaluate(`(() => {
    const btn = document.querySelector('[data-testid="hud-pause"]');
    if (!btn) return false; btn.click(); return true;
  })()`);
  check('pause button found via HUD', pausedClicked);
  const pausedState = await waitFor(
    `window.__TYPErushProbe && window.__TYPErushProbe.gameState === "paused"`
  );
  check('pause: state becomes paused', pausedState);

  const pauseA = await snapshot('paused t0');
  await sleep(1600);
  const pauseB = await snapshot('paused t+1.6s');
  check(
    'pause: play clock frozen',
    pauseA && pauseB && pauseA.clockElapsedMs === pauseB.clockElapsedMs,
    `${pauseA?.clockElapsedMs} -> ${pauseB?.clockElapsedMs}`
  );
  check(
    'pause: note count frozen',
    pauseA && pauseB && pauseA.noteCount === pauseB.noteCount
  );
  check(
    'pause: judgment feedback retained (not aged out)',
    pauseB && pauseB.judgmentCount === pauseA.judgmentCount,
    `${pauseA?.judgmentCount} -> ${pauseB?.judgmentCount}`
  );

  const resumedClicked = await evaluate(`(() => {
    const btn = document.querySelector('[data-testid="hud-pause"]');
    if (!btn) return false; btn.click(); return true;
  })()`);
  check('resume button found via HUD', resumedClicked);
  const resumedState = await waitFor(
    `window.__TYPErushProbe && window.__TYPErushProbe.gameState === "playing"`
  );
  check('resume: state returns to playing', resumedState);
  const resumeSnap = await snapshot('resumed');
  check(
    'resume: clock resumes without counting the pause',
    resumeSnap && resumeSnap.clockElapsedMs - pauseB.clockElapsedMs < 1600,
    `pausedAt=${pauseB?.clockElapsedMs} resumedAt=${resumeSnap?.clockElapsedMs}`
  );

  // --- Restart via HUD button.
  const restartClicked = await evaluate(`(() => {
    const btn = document.querySelector('[data-testid="hud-restart"]');
    if (!btn) return false; btn.click(); return true;
  })()`);
  check('restart button found via HUD', restartClicked);
  await sleep(500);
  const restartSnap = await snapshot('restarted');
  check(
    'restart: score, combo and lives reset',
    restartSnap &&
      restartSnap.score === 0 &&
      restartSnap.combo === 0 &&
      restartSnap.missedWordsCount === 0
  );
  check('restart: judgment texts cleared', restartSnap && restartSnap.judgmentCount === 0);
  check(
    'restart: notes belong only to the new active word',
    restartSnap &&
      restartSnap.noteWordIds.length > 0 &&
      restartSnap.noteWordIds.every(id => id === restartSnap.currentWord.id)
  );

  // --- Game over after three missed words, then menu cleanup.
  const forced = await evaluate(`(() => {
    const c = window.__TYPErushControl; if (!c) return false;
    c.missWord(); c.missWord(); c.missWord();
    return true;
  })()`);
  check('control: three missed words triggered', forced);
  const gameOver = await waitFor(
    `window.__TYPErushProbe && window.__TYPErushProbe.gameState === "gameover"`,
    8000
  );
  check('game over reached after three missed words', gameOver);

  if (gameOver) {
    const goMenu = await clickByText('/MENÚ|MENU/i');
    check('GAME OVER menu button clickable', goMenu);
    await sleep(400);
    const menuSnap = await snapshot('menu');
    check('menu: notes and judgments cleared', menuSnap && menuSnap.noteCount === 0 && menuSnap.judgmentCount === 0);
    check('menu: combo and multiplier reset', menuSnap && menuSnap.combo === 0 && menuSnap.multiplier === 1);
    check('menu: no active word', menuSnap && menuSnap.currentWord === null);
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED CHECKS:\n - ' + failed.map(f => f.name).join('\n - '));
    process.exitCode = 1;
  }
}

main()
  .catch(err => {
    console.error('DRIVER ERROR', err);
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
