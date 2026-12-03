// End-to-end check of the player's session choices in a real (headless) browser.
//
//   node tests/player/e2e.mjs
//
// It starts the zero-dependency dev server on an ephemeral port, opens tests/player/harness.html, and drives the
// player through every transition the bug report named: manual quality, screen resize, the decoder probe, an
// episode change (a differently-shaped ladder), an edition switch (a fresh resolution + re-attach), full screen and
// picture-in-picture. Each step asserts the three session choices are still the viewer's.
//
// Uses playwright-core (already present wherever the browser automation tooling lives). Override the module
// location with PW_CORE=/path/to/playwright-core and the browser with PLAYWRIGHT_CHROMIUM_EXECUTABLE.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFixtures } from '../media/fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

writeFixtures(); // idempotent: writes tests/media/out from the checked-in generator

/* ---------- Playwright: find an installed copy without adding a dependency to the project ---------- */

async function loadPlaywright() {
  const candidates = [
    process.env.PW_CORE,
    'playwright-core',
    join(root, 'node_modules', 'playwright-core'),
    'D:/workspace/12-02/64985/A/attempt-1/repo/node_modules/playwright-core',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      // A path (PW_CORE, node_modules dir) is turned into a file URL; a bare name resolves normally.
      const isPath = !/^[a-z@]/.test(c) || existsSync(c) || c.includes('\\') || c.includes('/');
      const spec = isPath ? pathToFileURL(join(resolve(c.replace(/^file:\/\//, '')), 'index.mjs')).href : c;
      const mod = await import(spec);
      return mod.chromium ? mod : mod.default ?? mod;
    } catch {}
  }
  return null;
}

function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(process.env.LOCALAPPDATA || '', 'ms-playwright'), '/ms-playwright'].filter(Boolean);
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const d of readdirSync(r)) {
      if (!d.startsWith('chromium_headless_shell-') && !d.startsWith('chromium-')) continue;
      for (const exe of ['chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-win64/chrome.exe', 'chrome-linux/headless_shell', 'chrome-linux/chrome']) {
        const p = join(r, d, exe);
        if (existsSync(p)) return p;
      }
    }
  }
  return undefined; // let Playwright use its own default
}

/* ---------- Dev server ---------- */

// Pick a free port rather than a fixed one: a dev server for another project may already be listening.
async function freePort() {
  const { createServer } = await import('node:net');
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

async function startServer() {
  const port = Number(process.env.HARNESS_PORT) || (await freePort());
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  const t0 = Date.now();
  while (Date.now() - t0 < 5000) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/js/watch.js`);
      if (r.ok) return { proc, port };
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  proc.kill();
  throw new Error(`the dev server did not start on port ${port}`);
}

/* ---------- Assertions ---------- */

let failures = 0;
const failuresList = [];
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    failuresList.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}


// The harness has no real decodable media, so the player stays in its `loading` state (controls faded and
// pointer-events: none) and a synthetic pointer click can't reach them. Dispatch a DOM click on the control
// itself instead: it bubbles to the same delegated handler the app uses, which is what a viewer's tap does.
async function tap(page, selector) {
  await page.$eval(selector, (b) => b.click());
  await page.waitForTimeout(40);
}

const snapshot = (page) => page.evaluate(() => document.querySelector('.wp')?._yoru?.snapshot());
const waitFor = async (page, pred, label, timeout = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await snapshot(page);
    if (s && pred(s)) return s;
    await page.waitForTimeout(100);
  }
    throw new Error(`timed out waiting for ${label}`);
};

/* ---------- Run ---------- */

const { proc: server, port: PORT } = await startServer();
const BASE = `http://127.0.0.1:${PORT}`;

const pw = await loadPlaywright();
if (!pw) {
  console.error('\nplaywright-core was not found. Set PW_CORE=/path/to/playwright-core and re-run.');
  server.kill();
  process.exit(2);
}

const browser = await pw.chromium.launch({ executablePath: findChromium(), args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (err) => console.log('PAGE ERROR', err.stack));

try {
  await page.goto(`${BASE}/tests/player/harness.html`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, (s) => s.levelCap >= 0 && s.audioLabel && s.subsKey, 'initial stream + tracks');
  let s = await snapshot(page);
  console.log('initial', JSON.stringify(s));

  // Baseline: automatic quality on s1 (3 rungs), audio Japanese, subtitles English.
  check('initial quality is automatic', s.qualityCap, null);
  check('initial audio restores Japanese by language', [s.audioLang, s.audioLabel], ['ja', 'Japanese']);
  check('initial subtitles restore English by language', [s.subsLang, s.subsLabel], ['en', 'English sidecar']);

  // 1) Manual 720p — a ceiling, applied without forcing the level.
  await tap(page, '[data-panel="settings"]');
  const s1 = await snapshot(page);
  const q720 = await page.$eval('.wp-panel', (p) => {
    const btn = [...p.querySelectorAll('[data-q]')].find((b) => b.textContent.trim().startsWith('720p'));
    return btn ? btn.dataset.q : null;
  });
  check('settings panel lists a 720p rung', q720 !== null, true);
  await tap(page, `[data-q="${q720}"]`);
  s = await waitFor(page, (x) => x.qualityCap === 720, 'manual 720p cap');
  check('manual 720p sets the session ceiling', s.qualityCap, 720);
  check('ceiling is implemented as autoLevelCapping', s.capHeight, 720);
  check('manual pick does not pin hls.js to a level', s.manualLevel, -1);
  await tap(page, '[data-panel="settings"]'); // close

  // 2) Resize — the screen bound may lower the moment's cap but must never exceed it.
  await page.setViewportSize({ width: 480, height: 300 });
  await page.waitForTimeout(250);
  s = await snapshot(page);
  check('small window never exceeds the manual ceiling', s.capHeight <= 720, true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(250);
  s = waitFor(page, (x) => x.capHeight === 720, 'ceiling restored after resize');
  s = await s;
  check('resize back restores the manual ceiling', s.capHeight, 720);

  // 3) Subtitle language choice, then a signal that the decoder probe finished (it re-caps asynchronously).
  await tap(page, '[data-panel="audio"]');
  await tap(page, '[data-subs="s1"]'); // sidecar Español
  s = await snapshot(page);
  check('subtitle pick persists by language', s.subsLang, 'es');
  await tap(page, '[data-panel="audio"]'); // close

  // Decoder probe: wait until mark; the cap must still be ≤ 720 afterwards.
  await page.waitForTimeout(400);
  s = await snapshot(page);
  check('decoder probe never crosses the manual ceiling', s.capHeight <= 720, true);

  // 4) Episode change *within the session*: ep 2 uses s2 (5 rungs, reversed track order). Every choice must
  // follow by meaning across a fresh resolution, a teardown and a re-attach. (The hash router updates the
  // mounted player exactly the way main.js does in the app.)
  await page.evaluate(() => (location.hash = '#/watch/1?ep=2'));
  s = await waitFor(page, (x) => x.ep === 2 && x.levelCap >= 0 && x.subsKey && x.subsLabel === 'Español sidecar', 'episode 2 stream');
  check('episode change keeps the manual 720p ceiling (by height, not level index)', [s.qualityCap, s.capHeight], [720, 720]);
  check('episode change restores Español by language, at its new track index', [s.subsLang, s.subsLabel], ['es', 'Español sidecar']);
  check('episode change keeps Japanese audio', [s.audioLang, s.audioLabel], ['ja', 'Japanese']);
  // Prove the ladder really did change shape: 5 levels, 720p at a different index than on ep 1.
  const shape = await page.evaluate(() => {
    const hls = document.querySelector('.wp-video')._hls;
    return { levels: hls.levels.length, idx720: hls.levels.findIndex((l) => l.height === 720) };
  });
  check('episode 2 is a differently-shaped ladder', shape, { levels: 5, idx720: 3 });

  // 5) Edition switch on ep 2: re-resolves the stream and re-attaches. Ceiling + subtitles must survive.
  await tap(page, '[data-panel="audio"]');
  await tap(page, '[data-edition="dub"]');
  s = await waitFor(page, (x) => x.edition === 'dub' && x.levelCap >= 0, 'dub edition attached');
  check('edition switch keeps the 720p ceiling', [s.qualityCap, s.capHeight], [720, 720]);
  check('edition switch keeps Español subtitles', [s.subsLang, s.subsLabel], ['es', 'Español sidecar']);
  check('edition switch selects English audio', s.audioLang, 'en');
  await tap(page, '[data-panel="audio"]');

  // 6) Full screen: the screen bound rises, the ceiling holds. Then leave.
  await page.evaluate(() => document.documentElement.requestFullscreen?.());
  await page.waitForTimeout(300);
  s = await snapshot(page);
  check('full screen keeps the 720p ceiling', s.capHeight <= 720, true);
  await page.evaluate(() => document.exitFullscreen?.());
  await page.waitForTimeout(300);

  // 7) Picture-in-picture: entering is refused headlessly sometimes; if it engages, the ceiling must hold.
  const pip = await page.evaluate(async () => {
    const v = document.querySelector('.wp-video');
    if (!document.pictureInPictureEnabled) return 'unsupported';
    try {
      await v.requestPictureInPicture();
      return 'on';
    } catch {
      return 'refused';
    }
  });
  console.log(`  (picture-in-picture: ${pip})`);
  if (pip === 'on') {
    await page.waitForTimeout(200);
    s = await snapshot(page);
    check('picture-in-picture keeps the 720p ceiling', s.capHeight <= 720, true);
    await page.evaluate(() => document.exitPictureInPicture?.());
    await page.waitForTimeout(200);
    s = await snapshot(page);
    check('leaving picture-in-picture keeps the 720p ceiling', s.capHeight <= 720, true);
  } else {
    console.log('  (the headless shell refuses PiP; the cap logic it would exercise is shared with full screen)');
  }

  // 8) Race: a resolution that lands after the episode changed must be discarded, not applied to the new stream.
  await page.evaluate(() => {
    const H = globalThis.YORU_HARNESS;
    H.hold = { match: (ep, track) => ep === 3 && track === 'sub', release: null };
    H.releaseStale = (() => {
      let fn = null;
      H.hold.release = (res) => (fn = res);
      return () => fn?.();
    })();
    location.hash = '#/watch/1?ep=3';
  });
  // Ep 3 resolves the stale edition and hangs; ep 4 resolves normally and attaches.
  await page.evaluate(() => (location.hash = '#/watch/1?ep=4'));
  const onEp4 = await waitFor(page, (x) => x.ep === 4 && x.levelCap >= 0, 'episode 4 attached');
  const staleStart = await snapshot(page);
  // Now let the stale ep 3 resolution complete; it must not overwrite episode 4's stream/tracks.
  await page.evaluate(() => globalThis.YORU_HARNESS.releaseStale?.());
  await page.waitForTimeout(400);
  const after = await snapshot(page);
  check('stale resolution does not switch the episode back', after.ep, 4);
  check('stale resolution leaves the new stream identical', [after.levelCap, after.capHeight, after.subsKey], [staleStart.levelCap, staleStart.capHeight, staleStart.subsKey]);

  // 9) Back to Auto: only then may the cap follow the screen again.
  await tap(page, '[data-panel="settings"]');
  await tap(page, '[data-q="-1"]');
  s = await waitFor(page, (x) => x.qualityCap === null, 'auto quality');
  check('Auto clears the session ceiling', s.qualityCap, null);
} catch (err) {
  failures++;
  failuresList.push(String(err?.message || err));
  console.error('HARNESS ERROR', err);
} finally {
  await browser.close();
  server.kill();
}

if (failures) {
  console.error(`\n${failures} check(s) failed:\n  ${failuresList.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll player session checks passed.');
