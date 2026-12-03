// End-to-end checks for delayed shot settlement.
//
// A headless run drives a real mission through the game's own drag input mode:
// fire, pause/resume, force the mission to end, restart, and inspect the live
// Game object through the dev-only window.__game hook. The harness steps the
// simulation in fixed ticks, so results do not depend on the frame rate of a
// software-rendered browser.
//
// Usage:
//   npm run test:e2e                       start Vite, run all checks, stop it
//   node tests/e2e.test.mjs <url>          run against an already-running server
//
// Browser lookup: SNIPER_BROWSER_PATH, else the Playwright download, else a
// locally installed Chrome/Chromium/Edge.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CHECKS, installSniperTestKit } from './harness/scenarios.mjs';

const require = createRequire(import.meta.url);
const here = fileURLToPath(import.meta.url);

const BROWSER_DIRS = [
  process.env.PLAYWRIGHT_BROWSERS_PATH,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
  process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'ms-playwright'),
  // The harness may run under a redirected profile, while the browser cache
  // lives under the real Windows user directories.
  ...(() => {
    try {
      return fs
        .readdirSync('C:/Users')
        .map((u) => path.join('C:/Users', u, 'AppData', 'Local', 'ms-playwright'));
    } catch {
      return [];
    }
  })(),
].filter(Boolean);

function playwrightDownloads() {
  const out = [];
  for (const dir of BROWSER_DIRS) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith('chromium-')) continue; // skip headless_shell / chromium-headless-shell
        for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome']) {
          const p = path.join(dir, name, rel);
          if (fs.existsSync(p)) out.push(p);
        }
      }
    } catch {
      /* directory not present */
    }
  }
  return out;
}

function candidateBrowsers() {
  const { chromium } = require('playwright-core');
  let bundled = '';
  try {
    bundled = chromium.executablePath();
  } catch {
    /* no bundled download */
  }
  return [
    process.env.SNIPER_BROWSER_PATH,
    bundled,
    ...playwrightDownloads(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].filter((p) => p && fs.existsSync(p));
}

export function resolveBrowser() {
  const candidates = candidateBrowsers();
  if (!candidates.length) {
    throw new Error(
      'No Chromium-based browser found. Set SNIPER_BROWSER_PATH, or run `npx playwright install chromium`.'
    );
  }
  return candidates[0];
}

// Try every usable browser until one actually starts; installed Chrome builds
// often refuse the headless DevTools handshake in this environment.
async function launchBrowser(browserPath) {
  const { chromium } = require('playwright-core');
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const attempts = browserPath
    ? [{ executablePath: browserPath, args }]
    : [
        ...candidateBrowsers().map((p) => ({ executablePath: p, args })),
        { channel: 'chrome', args },
        { channel: 'msedge', args },
      ];
  const errors = [];
  for (const opts of attempts) {
    try {
      return await chromium.launch({ headless: true, ...opts });
    } catch (err) {
      errors.push(`${opts.executablePath || opts.channel}: ${err.message.split('\n')[0]}`);
    }
  }
  throw new Error(`could not launch a browser:\n  ${errors.join('\n  ')}`);
}

export async function runChecks({ baseURL, browserPath, log = () => {} }) {
  const browser = await launchBrowser(browserPath);
  try {
    const results = [];
    for (const check of CHECKS) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      try {
        await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__game && window.__game.state !== 'loading', null, { timeout: 30000 });
        await installSniperTestKit(page);
        const details = await check.run(page);
        if (pageErrors.length) throw new Error(`page errors: ${pageErrors.join('; ')}`);
        log(`PASS ${check.name}`);
        results.push({ name: check.name, ok: true, details });
      } catch (err) {
        log(`FAIL ${check.name}: ${err.message}`);
        results.push({ name: check.name, ok: false, error: err.message });
      } finally {
        await page.close();
      }
    }
    return results;
  } finally {
    await browser.close();
  }
}

async function main() {
  let baseURL = process.argv[2];
  let server = null;
  if (!baseURL) {
    const { createServer } = await import('vite');
    server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    await server.listen();
    const port = server.config.server.port;
    baseURL = `http://127.0.0.1:${port}/`;
  }
  try {
    const results = await runChecks({ baseURL, log: (m) => console.log(m) });
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    for (const f of failed) console.log(` - ${f.name}: ${f.error}`);
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    await server?.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here)) main();
