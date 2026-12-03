/**
 * Acceptance tests for fix-pico8-ios-sound.js / cart.html integration.
 *
 * Runs the real cart.html in headless Chrome, but:
 *   - serves a fake cart.js for each scenario (success, HTTP 500, hang/timeout,
 *     delayed Module bootstrap, dropped connection),
 *   - injects a mock AudioContext before the fix script runs,
 *   - exercises the overlay and the Reset/Pause/Sound/Fullscreen controls.
 *
 * Scenarios: success, audio-fail, audio-timeout, flaky (HTTP 500 then success),
 * timeout (stale request must not run), repeat-clicks, missing-attribute,
 * module-bootstrap, network-fail, loader-missing.
 *
 * Usage: node tests/run-tests.js
 *
 * Requires Chrome (or Edge) installed. The Chrome process it launches is killed
 * by its own PID only.
 */
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn, execFile } = require('child_process')

const REPO = path.resolve(__dirname, '..')

/* ------------------------------------------------------------------ *
 * Fake cart scripts
 * ------------------------------------------------------------------ */

const FAKE_CART = `
window.__cartLoaded = true;
window.__audioAtCartLoad = {
  state: window.__audio && window.__audio.state,
  startCalls: window.__audio && window.__audio.startCalls,
};
window.Module = window.Module || {};
window.__moduleCalls = { reset: 0, pause: 0, sound: 0, fullscreen: 0 };
window.__fullscreenArgs = null;
window.Module.pico8Reset = function() { window.__moduleCalls.reset++; };
window.Module.pico8TogglePaused = function() { window.__moduleCalls.pause++; };
window.Module.pico8ToggleSound = function() { window.__moduleCalls.sound++; };
window.Module.requestFullScreen = function(a, b) {
  window.__moduleCalls.fullscreen++;
  window.__fullscreenArgs = [a, b];
};
`

// Mirrors the real cart: the script loads, but Module methods only appear
// part-way through an asynchronous Emscripten-style bootstrap.
const FAKE_CART_DELAYED_MODULE = `
window.__cartLoaded = true;
window.__audioAtCartLoad = {
  state: window.__audio && window.__audio.state,
  startCalls: window.__audio && window.__audio.startCalls,
};
window.Module = window.Module || {};
window.__moduleCalls = { reset: 0, pause: 0, sound: 0, fullscreen: 0 };
setTimeout(function() {
  window.Module.pico8Reset = function() { window.__moduleCalls.reset++; };
  window.Module.pico8TogglePaused = function() { window.__moduleCalls.pause++; };
  window.Module.pico8ToggleSound = function() { window.__moduleCalls.sound++; };
  window.Module.requestFullScreen = function(a, b) {
    window.__moduleCalls.fullscreen++;
    window.__fullscreenArgs = [a, b];
  };
}, 700);
`

const MOCK_AUDIO = `
(function() {
  var a = window.__audio = {
    mode: window.__audioTestMode || 'ok',
    contextCount: 0,
    resumeCalls: 0,
    startCalls: 0,
    state: 'suspended',
  };

  function MockAudioContext() {
    this.state = 'suspended';
    this.destination = { name: 'mock-destination' };
    a.contextCount++;
  }

  MockAudioContext.prototype.createBuffer = function() {
    return { duration: 0 };
  };

  MockAudioContext.prototype.createBufferSource = function() {
    var ctx = this;
    function start() {
      a.startCalls++;
      a.lastStartAtState = ctx.state;
    }
    return {
      buffer: null,
      connect: function() { return this; },
      start: start,
      noteOn: start,
    };
  };

  MockAudioContext.prototype.resume = function() {
    var ctx = this;
    a.resumeCalls++;
    if (a.mode === 'fail') {
      return Promise.reject(new Error('mock resume rejected'));
    }
    if (a.mode === 'hang') {
      return new Promise(function() {});
    }
    return new Promise(function(resolve) {
      setTimeout(function() {
        ctx.state = 'running';
        a.state = 'running';
        resolve();
      }, 30);
    });
  };

  window.AudioContext = MockAudioContext;
  window.webkitAudioContext = undefined;
})();
`

/* ------------------------------------------------------------------ *
 * In-page harness
 * ------------------------------------------------------------------ */

const HARNESS = String.raw`
(function() {
  var scenario = window.__scenario || (location.search.match(/scenario=([^&]+)/) || [])[1];
  if (scenario && scenario.indexOf('%') !== -1) scenario = decodeURIComponent(scenario);
  var results = [];
  var pageErrors = [];
  window.addEventListener('error', function(event) {
    pageErrors.push(String(event.message));
  });
  window.addEventListener('unhandledrejection', function(event) {
    pageErrors.push('unhandled rejection: ' + String(event.reason));
  });

  function assert(condition, label, detail) {
    results.push({ label: label, ok: !!condition, detail: condition ? '' : String(detail || '') });
  }

  function waitFor(predicate, timeoutMs, label) {
    var started = Date.now();
    return new Promise(function(resolve, reject) {
      (function poll() {
        var value;
        try { value = predicate(); } catch (error) { value = false; }
        if (value) return resolve(value);
        if (Date.now() - started > timeoutMs) {
          return reject(new Error('timeout waiting for ' + label));
        }
        setTimeout(poll, 25);
      })();
    });
  }

  function overlay() {
    return document.getElementById('pico8-sound-overlay');
  }

  function click(el) {
    var event = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
  }

  function safeControl(action, args) {
    try {
      window.pico8Control(action, args);
      return true;
    } catch (error) {
      return String(error);
    }
  }

  function cartScripts() {
    // Executable copies only: the XHR-prefetch strategy appends the cart body
    // as an inline <script>, while the fallback appends a <script src="cart.js">.
    return Array.prototype.filter.call(document.querySelectorAll('script'), function(s) {
      return (s.getAttribute('src') || '').indexOf('cart.js') !== -1 || /__cartLoaded/.test(s.textContent);
    });
  }

  function stats() {
    return fetch('/stats?scenario=' + encodeURIComponent(scenario)).then(function(r) { return r.json(); });
  }

  function delay(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

  function finish(extra) {
    var payload = { scenario: scenario, assertions: results, pageErrors: pageErrors, extra: extra || {} };
    return fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(function() { /* ignore */ });
  }

  function guardOverlayPreconditions() {
    assert(!!overlay(), 'overlay is visible before any tap', 'overlay missing');
    assert(overlay() && /tap screen/i.test(overlay().textContent), 'overlay shows tap prompt', overlay() && overlay().textContent);
    assert(document.body.style.overflow === 'hidden', 'page scrolling is locked while overlay is up', document.body.style.overflow);
  }

  var scenarios = {
    success: async function() {
      guardOverlayPreconditions();

      var throwResult = safeControl('pico8Reset');
      assert(throwResult === true, 'Reset click before load does not throw', throwResult);
      throwResult = safeControl('pico8TogglePaused');
      assert(throwResult === true, 'Pause click before load does not throw', throwResult);
      throwResult = safeControl('pico8ToggleSound');
      assert(throwResult === true, 'Sound click before load does not throw', throwResult);
      assert(!window.__cartLoaded, 'cart has not loaded before tap', 'cart loaded too early');
      assert(!window.__moduleCalls, 'controls did not call Module methods before load', window.__moduleCalls);

      var oldOverlay = overlay();
      click(oldOverlay);

      await waitFor(function() { return window.__cartLoaded; }, 5000, 'fake cart load');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal');

      assert(window.__audio.resumeCalls >= 1, 'resume() was called on the mock AudioContext', window.__audio);
      assert(window.__audio.startCalls >= 1, 'silent unlock buffer was started', window.__audio);
      assert(window.__audio.state === 'running', 'AudioContext is running after unlock', window.__audio.state);
      assert(window.__audioAtCartLoad.state === 'running', 'cart script executes only after audio is running', window.__audioAtCartLoad.state);
      assert(window.__audioAtCartLoad.startCalls >= 1, 'cart script executes after silent buffer playback', window.__audioAtCartLoad.startCalls);

      assert(document.body.style.overflow === 'auto', 'original body overflow restored after load', document.body.style.overflow);
      assert(!overlay(), 'overlay is removed after successful load', 'overlay still present');
      assert(cartScripts().length === 1, 'exactly one executable cart script was appended', cartScripts().length);

      var beforeRecall = await stats();
      click(oldOverlay);
      await delay(200);
      var afterRecall = await stats();
      assert(afterRecall.cartRequests === beforeRecall.cartRequests,
        'clicking the removed overlay does not start another load',
        beforeRecall.cartRequests + ' -> ' + afterRecall.cartRequests);

      click(document.querySelector('[data-pico8-action="pico8Reset"]'));
      click(document.querySelector('[data-pico8-action="pico8TogglePaused"]'));
      click(document.querySelector('[data-pico8-action="pico8ToggleSound"]'));
      click(document.querySelector('[data-pico8-action="requestFullScreen"]'));
      assert(window.__moduleCalls.reset === 1, 'Reset calls Module.pico8Reset after load', window.__moduleCalls);
      assert(window.__moduleCalls.pause === 1, 'Pause calls Module.pico8TogglePaused after load', window.__moduleCalls);
      assert(window.__moduleCalls.sound === 1, 'Sound calls Module.pico8ToggleSound after load', window.__moduleCalls);
      assert(window.__moduleCalls.fullscreen === 1, 'Fullscreen calls Module.requestFullScreen after load', window.__moduleCalls);
      assert(window.__fullscreenArgs && window.__fullscreenArgs[0] === true && window.__fullscreenArgs[1] === false,
        'Fullscreen forwards its arguments', window.__fullscreenArgs);
      assert(document.querySelectorAll('.pico8_el[data-pico8-disabled="true"]').length === 0,
        'controls are re-enabled once the game is ready', document.querySelectorAll('[data-pico8-disabled]').length);
      assert(pageErrors.length === 0, 'no uncaught page errors', pageErrors.join(' | '));
    },

    'audio-fail': async function() {
      guardOverlayPreconditions();
      window.__audio.mode = 'fail';

      var oldOverlay = overlay();
      click(oldOverlay);
      await waitFor(function() { return oldOverlay.getAttribute('data-pico8-state') === 'error'; }, 3000, 'audio error state');

      assert(!window.__cartLoaded, 'cart script is NOT loaded when audio unlock fails', 'cart loaded despite failed unlock');
      assert(cartScripts().length === 0, 'no cart script element is added when unlock fails', cartScripts().length);
      assert(!!overlay(), 'overlay remains after audio unlock failure', 'overlay removed');
      assert(document.body.style.overflow === 'hidden', 'scroll lock stays while retry is possible', document.body.style.overflow);
      assert(/retry/i.test(overlay().textContent), 'failure message tells the user to retry', overlay().textContent);
      assert(pageErrors.length === 0, 'unlock failure produces no uncaught errors', pageErrors.join(' | '));

      window.__audio.mode = 'ok';
      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load after retry');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after retry');

      assert(document.body.style.overflow === 'auto', 'original overflow restored after retry succeeds', document.body.style.overflow);
      assert(window.__audioAtCartLoad.state === 'running', 'retry loads cart only after audio is running', window.__audioAtCartLoad.state);
      assert(window.__audio.resumeCalls >= 2, 'retry resumed the AudioContext again', window.__audio.resumeCalls);
      assert(pageErrors.length === 0, 'retry produces no uncaught errors', pageErrors.join(' | '));
    },

    flaky: async function() {
      guardOverlayPreconditions();
      var oldOverlay = overlay();
      click(oldOverlay);
      await waitFor(function() { return oldOverlay.getAttribute('data-pico8-state') === 'error'; }, 5000, 'load error state');

      assert(!window.__cartLoaded, 'cart is not marked loaded after a failed script load', 'cart loaded');
      assert(!!overlay(), 'overlay remains visible after a failed script load', 'overlay removed');
      assert(document.body.style.overflow === 'hidden', 'page stays scroll-locked while retry is possible', document.body.style.overflow);
      assert(/failed to load/i.test(overlay().textContent) && /retry/i.test(overlay().textContent),
        'failed load shows a visible retry message', overlay().textContent);

      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load on retry');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal on retry');
      var after = await stats();
      assert(after.cartRequests === 2, 'retry issues exactly one more cart request', after.cartRequests);
      assert(document.body.style.overflow === 'auto', 'overflow restored after retry succeeds', document.body.style.overflow);
      assert(pageErrors.length === 0, 'no uncaught page errors', pageErrors.join(' | '));
    },

    timeout: async function() {
      guardOverlayPreconditions();
      var oldOverlay = overlay();
      click(oldOverlay);
      await waitFor(function() {
        return oldOverlay.getAttribute('data-pico8-state') === 'timeout' || window.__cartLoaded;
      }, 4000, 'timeout state');
      await delay(200);

      var stateAtTimeout = oldOverlay.getAttribute('data-pico8-state');
      assert(stateAtTimeout === 'timeout', 'overlay reports a timeout instead of hanging', stateAtTimeout);
      assert(!!overlay(), 'overlay remains after a script load timeout', 'overlay removed');
      assert(document.body.style.overflow === 'hidden', 'page stays scroll-locked after a timeout', document.body.style.overflow);
      assert(/timed out/i.test(overlay().textContent) && /retry/i.test(overlay().textContent),
        'timeout shows a visible retry message', overlay().textContent);
      assert(!window.__staleCartExecuted, 'stale timed-out script never executes the cart', 'stale cart executed');
      assert(!window.__cartLoaded, 'cart is not loaded after timeout', 'cart loaded');

      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load on retry after timeout');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after timeout retry');
      assert(!window.__staleCartExecuted, 'the timed-out script stays disarmed after retry', 'stale cart executed');
      assert(document.body.style.overflow === 'auto', 'overflow restored after timeout retry', document.body.style.overflow);
      assert(pageErrors.length === 0, 'timeout produces no uncaught errors', pageErrors.join(' | '));
    },

    'audio-timeout': async function() {
      guardOverlayPreconditions();
      window.__audio.mode = 'hang';
      var oldOverlay = overlay();
      click(oldOverlay);
      await waitFor(function() { return oldOverlay.getAttribute('data-pico8-state') === 'error'; }, 3000, 'audio timeout error state');

      assert(!window.__cartLoaded, 'cart script is NOT loaded when audio unlock times out', 'cart loaded');
      assert(!!overlay(), 'overlay remains after audio unlock timeout', 'overlay removed');
      assert(document.body.style.overflow === 'hidden', 'page stays scroll-locked after audio timeout', document.body.style.overflow);
      assert(/retry/i.test(overlay().textContent), 'audio timeout tells the user to retry', overlay().textContent);

      window.__audio.mode = 'ok';
      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load after audio retry');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after audio retry');
      assert(window.__audioAtCartLoad.state === 'running', 'retry loads cart only after audio is running', window.__audioAtCartLoad.state);
      assert(document.body.style.overflow === 'auto', 'overflow restored after audio retry', document.body.style.overflow);
      assert(pageErrors.length === 0, 'audio timeout produces no uncaught errors', pageErrors.join(' | '));
    },

    'module-bootstrap': async function() {
      guardOverlayPreconditions();
      var throwResult = safeControl('pico8Reset');
      assert(throwResult === true, 'Reset click before any load does not throw', throwResult);

      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'fake cart load');
      // Right after onload, Module methods may not exist yet. Clicking must be
      // harmless, and the overlay must stay up until the bootstrap completes.
      assert(!window.pico8IsReady(), 'Module is not ready immediately after script load', 'Module reported ready too early');
      assert(!!overlay(), 'overlay waits for the cart bootstrap to finish', 'overlay removed too early');
      throwResult = safeControl('pico8Reset');
      assert(throwResult === true, 'Reset click during bootstrap does not throw', throwResult);

      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after bootstrap');
      assert(window.pico8IsReady(), 'Module becomes ready after bootstrap', 'Module never ready');
      assert(document.body.style.overflow === 'auto', 'overflow restored after bootstrap', document.body.style.overflow);

      click(document.querySelector('[data-pico8-action="pico8Reset"]'));
      assert(window.__moduleCalls.reset === 1, 'Reset works once Module finished bootstrapping', window.__moduleCalls);
      assert(document.querySelectorAll('.pico8_el[data-pico8-disabled="true"]').length === 0,
        'controls are enabled once Module is ready', document.querySelectorAll('[data-pico8-disabled]').length);
      assert(pageErrors.length === 0, 'no uncaught page errors', pageErrors.join(' | '));
    },

    'repeat-clicks': async function() {
      guardOverlayPreconditions();
      var oldOverlay = overlay();
      click(oldOverlay);
      click(oldOverlay);
      click(oldOverlay);
      await delay(80);
      click(oldOverlay);

      await waitFor(function() { return window.__cartLoaded; }, 6000, 'cart load after rapid clicks');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after rapid clicks');

      var statsNow = await stats();
      assert(statsNow.cartRequests === 1, 'rapid repeated clicks issue exactly one cart request', statsNow.cartRequests);
      assert(cartScripts().length === 1, 'rapid repeated clicks append exactly one cart script', cartScripts().length);
      assert(document.body.style.overflow === 'auto', 'overflow restored after rapid clicks', document.body.style.overflow);
      assert(pageErrors.length === 0, 'no uncaught page errors', pageErrors.join(' | '));
    },

    'missing-attribute': async function() {
      assert(!!overlay(), 'overlay is visible when data-original-file is missing', 'overlay missing');
      assert(overlay().getAttribute('data-pico8-state') === 'error',
        'missing data-original-file is reported as an error immediately', overlay() && overlay().getAttribute('data-pico8-state'));
      assert(/missing data-original-file/i.test(overlay().textContent),
        'missing data-original-file shows a visible message', overlay() && overlay().textContent);
      assert(document.body.style.overflow === 'hidden', 'page is locked while overlay is up', document.body.style.overflow);

      click(overlay());
      await delay(100);
      assert(cartScripts().length === 0, 'no load is attempted without data-original-file', cartScripts().length);
      assert(!!overlay(), 'overlay stays retryable after a missing attribute tap', 'overlay removed');
      assert(pageErrors.length === 0, 'missing attribute produces no uncaught errors', pageErrors.join(' | '));

      var tag = document.querySelector('script[src*="fix-pico8-ios-sound"]');
      tag.setAttribute('data-original-file', 'cart.js');
      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load after fixing attribute');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after fixing attribute');
      assert(document.body.style.overflow === 'auto', 'overflow restored after attribute fix', document.body.style.overflow);
      assert(pageErrors.length === 0, 'attribute fix produces no uncaught errors', pageErrors.join(' | '));
    },
    'network-fail': async function() {
      guardOverlayPreconditions();
      var oldOverlay = overlay();
      click(oldOverlay);

      // Chrome may transparently retry a dropped connection. Fail until the
      // page shows a real error state, then retry from the overlay.
      var attempts = 0;
      while (overlay() && !window.__cartLoaded && attempts < 12) {
        await delay(400);
        attempts++;
      }

      assert(!!overlay(), 'overlay remains after a network failure', 'overlay removed');
      var state = overlay() && overlay().getAttribute('data-pico8-state');
      assert(state === 'error', 'network failure is reported as an error', state);
      assert(!window.__cartLoaded, 'cart is not loaded after a network failure', 'cart loaded');
      assert(document.body.style.overflow === 'hidden', 'page stays scroll-locked after a network failure', document.body.style.overflow);
      assert(overlay() && /failed to load/i.test(overlay().textContent) && /retry/i.test(overlay().textContent),
        'network failure shows a visible retry message', overlay() && overlay().textContent);

      // Let the server start answering again, then retry from the overlay.
      await fetch('/stats?scenario=' + encodeURIComponent(scenario) + '&heal=1');
      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 6000, 'cart load on retry after network failure');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal after network retry');
      assert(document.body.style.overflow === 'auto', 'overflow restored after network retry', document.body.style.overflow);
      assert(pageErrors.length === 0, 'network failure produces no uncaught errors', pageErrors.join(' | '));
    },

    'loader-missing': async function() {
      // cart.html must remain usable even if fix-pico8-ios-sound.js itself
      // was not loaded: the chrome buttons must not throw.
      var throwResult = safeControl('pico8Reset');
      assert(throwResult === true, 'Reset click without the loader script does not throw', throwResult);
      throwResult = safeControl('pico8TogglePaused');
      assert(throwResult === true, 'Pause click without the loader script does not throw', throwResult);
      throwResult = safeControl('pico8ToggleSound');
      assert(throwResult === true, 'Sound click without the loader script does not throw', throwResult);
      throwResult = safeControl('requestFullScreen', [true, false]);
      assert(throwResult === true, 'Fullscreen click without the loader script does not throw', throwResult);
      assert(pageErrors.length === 0, 'missing loader produces no uncaught errors', pageErrors.join(' | '));
      assert(!window.__cartLoaded, 'cart does not load without the loader script', 'cart loaded');
      // No loader means no overlay and no scroll lock left behind.
      assert(!overlay(), 'no overlay is created without the loader script', 'unexpected overlay');
      assert(document.body.style.overflow === 'auto', 'no scroll lock without the loader script', document.body.style.overflow);
    },

    'csp-inline': async function() {
      // With a Content-Security-Policy that forbids inline scripts, the loader
      // must detect it up-front and use the <script src> path, not hand the
      // page a silently-ignored inline script.
      assert(window.__pico8Csp === true, 'test page actually carries the CSP', String(window.__pico8Csp));
      guardOverlayPreconditions();
      click(overlay());
      await waitFor(function() { return window.__cartLoaded; }, 5000, 'cart load under CSP');
      await waitFor(function() { return !overlay(); }, 5000, 'overlay removal under CSP');
      assert(cartScripts().length === 1 && cartScripts()[0].getAttribute('src') === 'cart.js',
        'CSP path loads the cart via <script src>', cartScripts().map(function(s) { return s.getAttribute('src') || '(inline)' }).join(','));
      assert(window.__audioAtCartLoad.state === 'running', 'CSP path still unlocks audio first', window.__audioAtCartLoad.state);
      assert(document.body.style.overflow !== 'hidden', 'overflow restored under CSP', document.body.style.overflow);
      assert(pageErrors.length === 0, 'CSP path produces no uncaught errors', pageErrors.join(' | '));
    },

  };

  function run() {
    var name = scenario;
    var scenarioFn = scenarios[name];
    var safety = setTimeout(function() {
      assert(false, 'scenario completed within the harness deadline', 'harness timed out');
      finish({ timedOut: true });
    }, 12000);

    Promise.resolve()
      .then(function() {
        if (!scenarioFn) throw new Error('unknown scenario: ' + name);
        return scenarioFn();
      })
      .catch(function(error) {
        assert(false, 'scenario ran without throwing', error && error.stack || error);
      })
      .then(function() {
        clearTimeout(safety);
        return finish({});
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { setTimeout(run, 0); });
  } else {
    setTimeout(run, 0);
  }
})();
`

/* ------------------------------------------------------------------ *
 * Server + scenario definitions
 * ------------------------------------------------------------------ */

const SCENARIOS = {
  success: { cart: 'success' },
  'audio-fail': { cart: 'success' },
  'audio-timeout': { cart: 'success', attrs: ' data-unlock-timeout-ms="600"' },
  flaky: { cart: 'flaky' },
  timeout: { cart: 'hang-first-then-success', attrs: ' data-load-timeout-ms="800"' },
  'repeat-clicks': { cart: 'slow-success' },
  'missing-attribute': { cart: 'success', omitAttribute: true },
  'module-bootstrap': { cart: 'delayed-module' },
  'network-fail': { cart: 'network-fail-first', attrs: ' data-load-timeout-ms="1200"' },
  'loader-missing': { omitLoader: true, cart: 'success' },
  'csp-inline': { cart: 'success', csp: true },
}

const CART_REQUESTS = {}
const NETWORK_FAILURE_RESOLVED = {}

function buildPage(scenario, cartHtml) {
  const config = SCENARIOS[scenario]
  let html = cartHtml

  // Inject the mock AudioContext (and body override) before the fix script.
  html = html.replace(
    '<body bgcolor=#303030>',
    '<body bgcolor=#303030>\n' +
    '<script>document.body.style.overflow = "auto";</script>\n' +
    '<script src="/mock-audio-context.js"></script>\n'
  )

  // Attach per-scenario attributes to the fix script tag.
  if (config.attrs) {
    html = html.replace(
      'src="fix-pico8-ios-sound.js"',
      'src="fix-pico8-ios-sound.js"' + config.attrs
    )
  }
  if (config.omitAttribute) {
    html = html.replace(' data-original-file="cart.js"', '')
  }
  if (config.omitLoader) {
    html = html.replace(/<script src="fix-pico8-ios-sound\.js"[^>]*><\/script>/, '')
  }

  // Give the harness the scenario name and load it last. Inline scripts are
  // blocked under the CSP scenario, so that case gets an external flag script
  // (the harness itself reads the scenario from the query string as fallback).
  const flagScript = config.csp
    ? '<script src="/csp-flag.js"></script>'
    : '<script>window.__pico8Csp = false;</script>'
  html = html.replace('</body>',
    '<script>window.__scenario = ' + JSON.stringify(scenario) + ';</script>' +
    flagScript +
    '<script src="/harness.js"></script></body>')
  return html
}

function cartResponse(scenario, req, res, pending) {
  const behavior = SCENARIOS[scenario].cart
  CART_REQUESTS[scenario] = (CART_REQUESTS[scenario] || 0) + 1
  const attempt = CART_REQUESTS[scenario]
  res.setHeader('Content-Type', 'text/javascript')

  if (behavior === 'flaky' && attempt === 1) {
    res.statusCode = 500
    res.end('/* simulated server error */')
    return
  }

  if (behavior === 'slow-success') {
    setTimeout(function() {
      res.end(FAKE_CART)
    }, 1200)
    return
  }

  if (behavior === 'hang-first-then-success' && attempt === 1) {
    // Respond late instead of never, so a retried (fresh) script confirms
    // that exactly one cart generation can win. The first request is answered
    // by a different copy that marks itself stale, so we can tell whether a
    // disarmed timed-out script was prevented from running.
    const staleCart = 'window.__staleCartExecuted = true;' + FAKE_CART
    const pendingResponse = res
    pending.push(pendingResponse)
    setTimeout(function() {
      const index = pending.indexOf(pendingResponse)
      if (index !== -1) pending.splice(index, 1)
      try {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end(staleCart)
      } catch (error) { /* client went away */ }
    }, 1500)
    return
  }

  if (behavior === 'network-fail-first') {
    // Drop every cart request so the loader surfaces an error, then let a
    // later, user-driven retry through once the harness asks for it.
    if (!NETWORK_FAILURE_RESOLVED[scenario]) {
      req.socket.destroy()
      return
    }
    res.end(FAKE_CART)
    return
  }

  if (behavior === 'delayed-module') {
    res.end(FAKE_CART_DELAYED_MODULE)
    return
  }

  res.end(FAKE_CART)
}

function startServer() {
  return new Promise(function(resolve) {
    const pendingResponses = []
    let cartHtml = ''

    const server = http.createServer(function(req, res) {
      const url = new URL(req.url, 'http://127.0.0.1')
      const pathname = url.pathname

      if (pathname === '/report' && req.method === 'POST') {
        let body = ''
        req.on('data', function(chunk) { body += chunk })
        req.on('end', function() {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.end('ok')
          try {
            reportHandler(JSON.parse(body))
          } catch (error) {
            console.error('bad report:', error)
          }
        })
        return
      }

      if (pathname === '/mock-audio-context.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end(MOCK_AUDIO)
        return
      }

      if (pathname === '/csp-flag.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end('window.__pico8Csp = true;')
        return
      }

      if (pathname === '/harness.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end(HARNESS)
        return
      }

      if (pathname === '/fix-pico8-ios-sound.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end(fs.readFileSync(path.join(REPO, 'fix-pico8-ios-sound.js')))
        return
      }

      if (pathname === '/cart.js') {
        cartResponse(activeScenario, req, res, pendingResponses)
        return
      }

      if (pathname === '/stats') {
        const scenario = url.searchParams.get('scenario')
        if (url.searchParams.get('heal') === '1') NETWORK_FAILURE_RESOLVED[scenario] = true
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ cartRequests: CART_REQUESTS[scenario] || 0 }))
        return
      }

      if (pathname === '/cart.html') {
        const headers = { 'Content-Type': 'text/html; charset=utf-8' }
        if (SCENARIOS[activeScenario].csp) {
          // Scripts may only come from this origin; inline scripts are refused,
          // but dynamic <script src> is still allowed. Matches a typical
          // production PICO-8 hosting policy.
          headers['Content-Security-Policy'] = "script-src 'self' https://127.0.0.1:*"
        }
        res.writeHead(200, headers)
        res.end(buildPage(activeScenario, cartHtml))
        return
      }

      res.writeHead(404)
      res.end('not found')
    })

    cartHtml = fs.readFileSync(path.join(REPO, 'cart.html'), 'utf8')

    server.listen(0, '127.0.0.1', function() {
      resolve({
        port: server.address().port,
        close: function() {
          pendingResponses.forEach(function(response) {
            try { response.destroy() } catch (error) { /* ignore */ }
          })
          server.close()
        },
      })
    })
  })
}

/* ------------------------------------------------------------------ *
 * Chrome runner
 * ------------------------------------------------------------------ */

function findBrowser() {
  const candidates = [
    process.env.PICO8_TEST_BROWSER,
    path.join(process.env['ProgramFiles'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    '/c/Program Files/Google/Chrome/Application/chrome.exe',
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  throw new Error('Chrome or Edge executable not found. Set PICO8_TEST_BROWSER to its path.')
}

function killTree(pid) {
  return new Promise(function(resolve) {
    const taskkill = path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'taskkill.exe')
    try {
      execFile(taskkill, ['/PID', String(pid), '/T', '/F'], function() { resolve() })
    } catch (error) {
      resolve()
    }
  })
}

function runScenario(browser, port, scenario) {
  return new Promise(function(resolve) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pico8-test-'))
    const url = 'http://127.0.0.1:' + port + '/cart.html?scenario=' + encodeURIComponent(scenario)
    const child = spawn(browser, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      '--user-data-dir=' + userData,
      url,
    ], { stdio: 'ignore' })

    let settled = false
    const timer = setTimeout(function() {
      finishRun({ error: 'binary did not report within 20s' })
    }, 20000)

    function finishRun(result) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killTree(child.pid).then(function() {
        try { fs.rmSync(userData, { recursive: true, force: true }) } catch (error) { /* ignore */ }
        resolve(result)
      })
    }

    reportHandler = finishRun
  })
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

let activeScenario = 'success'
let reportHandler = function() {}

async function main() {
  const browser = findBrowser()
  const server = await startServer()
  console.log('serving on http://127.0.0.1:' + server.port + ' using ' + browser)
  console.log('')

  let failures = 0
  const names = Object.keys(SCENARIOS)
  for (const scenario of names) {
    activeScenario = scenario
    CART_REQUESTS[scenario] = 0
    NETWORK_FAILURE_RESOLVED[scenario] = false
    const result = await runScenario(browser, server.port, scenario)

    const title = '[' + scenario + ']'
    if (!result || result.error || !result.assertions) {
      failures++
      console.log(title + ' FAIL — ' + ((result && result.error) || 'no report received'))
      continue
    }

    const failed = result.assertions.filter(function(a) { return !a.ok })
    const pageErrors = result.pageErrors || []
    if (failed.length === 0 && pageErrors.length === 0) {
      console.log(title + ' PASS (' + result.assertions.length + ' assertions)')
    } else {
      failures++
      console.log(title + ' FAIL')
      failed.forEach(function(a) {
        console.log('   ✗ ' + a.label + (a.detail ? ' — ' + a.detail : ''))
      })
      if (pageErrors.length) console.log('   ✗ uncaught: ' + pageErrors.join(' | '))
    }
  }

  server.close()
  console.log('')
  if (failures) {
    console.log(failures + ' scenario(s) failed')
    process.exitCode = 1
  } else {
    console.log('All ' + names.length + ' scenarios passed')
  }
  process.exit(process.exitCode || 0)
}

main().catch(function(error) {
  console.error(error)
  process.exit(1)
})
