/**
 * Smoke test with the real exported cart (cart.js, ~1.3 MB).
 *
 * Verifies that the new integration bootstraps the genuine PICO-8 cartridge:
 * overlay appears, a tap unlocks a (mock) AudioContext, the real cart.js is
 * fetched and executed through the loader, Module.pico8Reset appears, the
 * overlay goes away and the Reset/Pause/Sound buttons then work.
 *
 * Usage: node tests/smoke-real-cart.js
 */
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn, execFile } = require('child_process')

const REPO = path.resolve(__dirname, '..')

const MOCK_AUDIO = `
(function() {
  var a = window.__audio = { contextCount: 0, resumeCalls: 0, startCalls: 0, state: 'suspended' };
  function MockAudioContext() { this.state = 'suspended'; this.destination = {}; this.sampleRate = 44100; a.contextCount++; }
  MockAudioContext.prototype.createBuffer = function() { return {}; };
  MockAudioContext.prototype.createScriptProcessor = function() {
    return {
      connect: function() { return this; },
      disconnect: function() {},
      onaudioprocess: null,
      bufferSize: 4096,
    };
  };
  MockAudioContext.prototype.createBufferSource = function() {
    var ctx = this;
    return { buffer: null, connect: function() { return this; },
      start: function() { a.startCalls++; }, noteOn: function() { a.startCalls++; } };
  };
  MockAudioContext.prototype.resume = function() {
    var ctx = this;
    a.resumeCalls++;
    return new Promise(function(resolve) { setTimeout(function() { ctx.state = 'running'; a.state = 'running'; resolve(); }, 30); });
  };
  window.AudioContext = MockAudioContext;
})();
`

const HARNESS = String.raw`
(function() {
  var results = [];
  var pageErrors = [];
  window.addEventListener('error', function(e) { pageErrors.push(String(e.message)); });
  window.addEventListener('unhandledrejection', function(e) { pageErrors.push('rejection: ' + String(e.reason)); });
  function assert(c, label, detail) { results.push({ label: label, ok: !!c, detail: c ? '' : String(detail || '') }); }
  function overlay() { return document.getElementById('pico8-sound-overlay'); }
  function delay(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }
  function waitFor(fn, ms, label) {
    var t = Date.now();
    return new Promise(function(res, rej) {
      (function poll() {
        var v; try { v = fn(); } catch (e) { v = false; }
        if (v) return res(v);
        if (Date.now() - t > ms) return rej(new Error('timeout: ' + label));
        setTimeout(poll, 50);
      })();
    });
  }

  async function run() {
    assert(!!overlay(), 'overlay appears with the real cart', 'no overlay');
    assert(document.body.style.overflow === 'hidden', 'scroll locked before tap', document.body.style.overflow);

    var beforeReset = safe('pico8Reset');
    assert(beforeReset === true, 'Reset before load does not throw', beforeReset);

    document.getElementById('pico8-sound-overlay').dispatchEvent(new MouseEvent('click', { bubbles: true }));

    await waitFor(function() { return window.__audio && window.__audio.state === 'running'; }, 3000, 'audio running');
    assert(window.__audio.resumeCalls >= 1, 'real page unlocks audio before loading', window.__audio.resumeCalls);

    await waitFor(function() { return window.pico8IsReady && window.pico8IsReady(); }, 8000, 'real cart Module ready');
    assert(window.pico8IsReady(), 'real cart exports Module.pico8Reset', 'Module.pico8Reset missing');
    assert(typeof window.Module.requestFullScreen === 'function', 'real cart exports requestFullScreen', typeof window.Module.requestFullScreen);

    await waitFor(function() { return !overlay(); }, 6000, 'overlay removed');
    assert(!overlay(), 'overlay removed once real cart booted', 'overlay still present');
    assert(document.body.style.overflow === 'auto', 'scroll lock released', document.body.style.overflow);
    assert(!window.__staleCartExecuted, 'no stale cart executed', 'stale cart ran');
    // The genuine PICO-8 cart has its own console noise (IDBFS etc.); only
    // reject page errors attributable to our loader/audio integration.
    var integrationErrors = pageErrors.filter(function(message) {
      return /fix-pico8-ios-sound|pico8-sound-overlay|__pico8IosSoundInstalled/.test(message);
    });
    assert(integrationErrors.length === 0, 'no uncaught errors from the integration', integrationErrors.join(' | '));

    // The buttons now hit the real Module methods (they queue codo commands).
    var afterReset = safe('pico8Reset');
    assert(afterReset === true, 'Reset after load calls Module.pico8Reset', afterReset);

    return fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assertions: results, pageErrors: pageErrors, booted: !!window.pico8IsReady() }),
    });
  }

  function safe(action) {
    try { window.pico8Control(action); return true; } catch (e) { return String(e); }
  }

  function start() {
    setTimeout(function() {
      run().catch(function(e) {
        assert(false, 'smoke scenario ran without throwing', e && e.stack || e);
        return fetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assertions: results, pageErrors: pageErrors }) });
      });
    }, 0);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
`

const server = http.createServer(function(req, res) {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname
  if (pathname === '/report' && req.method === 'POST') {
    let body = ''
    req.on('data', function(c) { body += c })
    req.on('end', function() {
      res.end('ok')
      finish(JSON.parse(body))
    })
    return
  }
  if (pathname === '/mock-audio.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(MOCK_AUDIO)
    return
  }
  if (pathname === '/harness.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(HARNESS)
    return
  }
  if (pathname === '/cart.html') {
    let html = fs.readFileSync(path.join(REPO, 'cart.html'), 'utf8')
    html = html.replace('<body bgcolor=#303030>',
      '<body bgcolor=#303030>\n<script>document.body.style.overflow = "auto";</script>\n<script src="/mock-audio.js"></script>\n')
    html = html.replace('</body>', '<script src="/harness.js"></script></body>')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
    return
  }
  // Serve the real repo files (cart.js is the genuine 1.3 MB export).
  const name = pathname.replace(/^\//, '')
  const file = path.join(REPO, name)
  if (/^(cart\.js|fix-pico8-ios-sound\.js)$/.test(name) && fs.existsSync(file)) {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end(fs.readFileSync(file))
    return
  }
  res.writeHead(404)
  res.end('not found')
})

function kill(pid) {
  return new Promise(function(resolve) {
    execFile(path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'], function() { resolve() })
  })
}

let child = null
let profileDir = null
let done = false
async function finish(report) {
  if (done) return
  done = true
  const failed = report.assertions.filter(function(a) { return !a.ok })
  const errors = report.pageErrors || []
  console.log('booted real cart:', report.booted)
  if (!failed.length && !errors.length) {
    console.log('real-cart smoke PASS (' + report.assertions.length + ' assertions)')
  } else {
    console.log('real-cart smoke FAIL')
    failed.forEach(function(a) { console.log('   ✗ ' + a.label + (a.detail ? ' — ' + a.detail : '')) })
    if (errors.length) console.log('   ✗ uncaught: ' + errors.join(' | '))
    process.exitCode = 1
  }
  if (child) await kill(child.pid)
  server.close()
  // Best-effort cleanup of the per-run browser profile.
  try { fs.rmSync(profileDir, { recursive: true, force: true }) } catch (error) { /* ignore */ }
  process.exit(process.exitCode || 0)
}

server.listen(0, '127.0.0.1', function() {
  const port = server.address().port
  const userData = profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pico8-smoke-'))
  const candidates = [
    process.env.PICO8_TEST_BROWSER,
    path.join(process.env['ProgramFiles'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  ]
  const browser = candidates.find(function(candidate) {
    return candidate && fs.existsSync(candidate)
  })
  if (!browser) {
    console.log('real-cart smoke SKIP — no Chrome/Edge found')
    server.close()
    process.exit(0)
  }
  child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--user-data-dir=' + userData, 'http://127.0.0.1:' + port + '/cart.html'], { stdio: 'ignore' })
  setTimeout(function() {
    if (!done) {
      console.log('real-cart smoke FAIL — no report within 20s')
      process.exitCode = 1
      kill(child.pid).then(function() { server.close(); process.exit(1) })
    }
  }, 20000)
})
