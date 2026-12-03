/**
 * fix-pico8-ios-sound.js
 *
 * iOS Safari mutes Web Audio until the user has interacted with the page.
 * This script puts a "tap screen to load game" overlay on top of an exported
 * PICO-8 cartridge, makes the tap a single audio-unlock step, and only loads
 * the real game script once the audio context is actually running.
 *
 * Integration (see cart.html):
 *
 *   <script src="fix-pico8-ios-sound.js" data-original-file="cart.js"></script>
 *
 * Optional attributes:
 *
 *   data-unlock-timeout-ms   how long to wait for the audio context to start
 *                            (default 2000)
 *   data-load-timeout-ms     how long to wait for the cart script to load
 *                            (default 10000)
 *
 * The overlay never removes itself until the game script has loaded. If the
 * configuration is missing, audio cannot be unlocked, or the script fails to
 * load (or times out), the overlay reports the problem and can be tapped again
 * to retry. Only one load attempt can be in flight at a time.
 *
 * Loads are cancelable: on http(s) the cart body is fetched with XHR (so a
 * timed-out request can be aborted) and only a complete body is appended as an
 * executable script. file:// pages, browsers without XHR, and pages whose CSP
 * forbids inline scripts fall back to a plain <script src> tag; those cannot
 * cancel an in-flight request, but onload/generation checks still prevent the
 * cart from being started twice.
 *
 * It also exposes window.pico8Invoke(name[, args]) so the page chrome (Reset /
 * Pause / Sound / Fullscreen buttons) is harmless before the game has loaded
 * and calls the matching Module method once it has.
 */
(function() {
  'use strict'

  // Don't install twice if the script tag was accidentally included twice.
  if (window.__pico8IosSoundInstalled) return
  window.__pico8IosSoundInstalled = true

  var TAP_MESSAGE = 'tap screen to load game'
  var DEFAULT_UNLOCK_TIMEOUT_MS = 2000
  var DEFAULT_LOAD_TIMEOUT_MS = 10000

  var scriptTag = document.currentScript || document.scripts[document.scripts.length - 1]
  var pageWasLoading = document.readyState === 'loading'
  var overlay = null
  var overlayMessage = null
  var previousOverflow = null

  // One attempt at a time: extra clicks while unlocking/loading are ignored.
  var busy = false
  var loadGeneration = 0

  /* --------------------------------------------------------------------- *
   * Safe Module button helper
   * --------------------------------------------------------------------- */

  // The exported cart defines Module.pico8Reset / pico8TogglePaused /
  // pico8ToggleSound / requestFullScreen only part-way through its startup.
  // Before that, calling them directly throws. This helper is a no-op until
  // the method exists.
  window.pico8Invoke = function pico8Invoke(name, args) {
    var mod = window.Module
    if (!mod || typeof mod[name] !== 'function') return false
    return mod[name].apply(mod, args || [])
  }

  window.pico8IsReady = function pico8IsReady() {
    return !!(window.Module && typeof window.Module.pico8Reset === 'function')
  }

  /* --------------------------------------------------------------------- *
   * Web Audio singleton + unlock
   * --------------------------------------------------------------------- */

  var nativeAudioContext = window.AudioContext
    || window.webkitAudioContext
    || window.mozAudioContext
    || window.oAudioContext
    || window.msAudioContext

  var audioContext = null

  // Returns { ok, ctx, error }. A missing constructor is not an error here:
  // there is simply no Web Audio to unlock, so the game may load normally.
  function getAudioContext() {
    if (audioContext) return { ok: true, ctx: audioContext }
    if (!nativeAudioContext) return { ok: true, ctx: null }
    try {
      audioContext = new nativeAudioContext()
      return { ok: true, ctx: audioContext }
    } catch (error) {
      return { ok: false, error: error }
    }
  }

  // Make every `new AudioContext` in the cart reuse the context we unlocked,
  // instead of creating a fresh (muted) one.
  if (nativeAudioContext) {
    var AudioContextSingleton = function AudioContextSingleton() {
      var result = getAudioContext()
      return result.ctx
    }
    AudioContextSingleton.prototype = nativeAudioContext.prototype
    window.AudioContext = AudioContextSingleton
  }

  function playSilentSource(ctx) {
    var buffer = ctx.createBuffer(1, 1, 22050)
    var source = ctx.createBufferSource()
    if (buffer && 'buffer' in source) source.buffer = buffer
    source.connect(ctx.destination)
    if (typeof source.noteOn === 'function') source.noteOn(0)
    else if (typeof source.start === 'function') source.start(0)
  }

  function contextIsBlocked(ctx) {
    return ctx.state === 'suspended' || ctx.state === 'closed'
  }

  // Resolves once the context is usable (running, or has no state at all in
  // very old WebKit implementations). Rejects on construction failure, resume
  // failure, or timeout. Playback of the silent buffer happens synchronously
  // inside the click handler, as iOS requires a user gesture.
  function unlockAudio(timeoutMs) {
    return new Promise(function(resolve, reject) {
      var result = getAudioContext()
      if (!result.ok) {
        reject(result.error || new Error('Could not create AudioContext.'))
        return
      }

      var ctx = result.ctx
      if (!ctx) {
        // No Web Audio API at all; nothing to unlock.
        resolve()
        return
      }

      var settled = false
      var timer = null
      var playbackError = null

      function finish(error) {
        if (settled) return
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        if (error) reject(error)
        else resolve()
      }

      // Best-effort silent playback inside the gesture.
      try {
        playSilentSource(ctx)
      } catch (error) {
        playbackError = error
      }

      function afterResume() {
        if (settled) return
        // A second (best-effort) playback after resume helps older iOS versions.
        try {
          playSilentSource(ctx)
        } catch (error) {
          if (!playbackError) playbackError = error
        }

        if (contextIsBlocked(ctx)) {
          finish(new Error('AudioContext is still ' + ctx.state + ' after resume().'))
          return
        }
        // Unknown state (legacy WebKit) is only acceptable if we managed to
        // play the silent source.
        if (typeof ctx.state === 'undefined' && playbackError) {
          finish(playbackError instanceof Error
            ? playbackError
            : new Error('Could not play unlock buffer.'))
          return
        }
        finish(null)
      }

      timer = setTimeout(function() {
        finish(new Error('Timed out waiting for AudioContext to start.'))
      }, timeoutMs)

      try {
        if (typeof ctx.resume === 'function' && contextIsBlocked(ctx)) {
          var resumeResult = ctx.resume()
          if (resumeResult && typeof resumeResult.then === 'function') {
            resumeResult.then(afterResume, function(error) {
              finish(error instanceof Error ? error : new Error('AudioContext resume was rejected.'))
            })
          } else {
            afterResume()
          }
        } else {
          afterResume()
        }
      } catch (error) {
        finish(error)
      }
    })
  }

  /* --------------------------------------------------------------------- *
   * Overlay lifecycle
   * --------------------------------------------------------------------- */

  function readOption(name, fallback) {
    var raw = scriptTag && scriptTag.getAttribute(name)
    var value = parseInt(raw, 10)
    return isFinite(value) && value >= 0 ? value : fallback
  }

  function readOriginalFile() {
    var file = scriptTag && scriptTag.getAttribute('data-original-file')
    return file ? String(file).trim() : ''
  }

  function setState(state, message) {
    if (!overlay) return
    overlay.setAttribute('data-pico8-state', state)
    if (message && overlayMessage) overlayMessage.textContent = message
    if (message) overlay.setAttribute('data-pico8-message', message)
  }

  function errorText(kind, detail) {
    return kind + ' Tap the screen to retry.' + (detail ? ' (' + detail + ')' : '')
  }

  function createOverlay() {
    overlay = document.createElement('div')
    overlay.id = 'pico8-sound-overlay'
    overlay.setAttribute('role', 'button')
    overlay.setAttribute('tabindex', '0')
    overlay.setAttribute('aria-live', 'polite')
    overlay.style.cssText = [
      'position: fixed',
      'top: 0',
      'left: 0',
      'right: 0',
      'bottom: 0',
      'z-index: 2147483647',
      'background: rgb(128, 128, 128)',
      'background: rgba(128, 128, 128, 0.5)',
      'color: white',
      'text-align: center',
      'padding-top: 200px',
      'font-family: verdana, sans-serif',
      'font-size: 14px',
      'cursor: pointer',
      '-webkit-user-select: none',
      'user-select: none',
      '-webkit-tap-highlight-color: transparent',
    ].map(function(property) { return property + ';' }).join('')

    overlayMessage = document.createElement('div')
    overlayMessage.textContent = TAP_MESSAGE
    overlay.appendChild(overlayMessage)
    document.body.appendChild(overlay)

    // Remember whatever inline overflow the page had so it can be restored
    // exactly; never leave the page scroll-locked.
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    overlay.addEventListener('click', onOverlayActivate, false)
    overlay.addEventListener('keydown', onOverlayKeyDown, false)
  }

  function removeOverlay() {
    if (!overlay) return
    overlay.removeEventListener('click', onOverlayActivate, false)
    overlay.removeEventListener('keydown', onOverlayKeyDown, false)
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
    overlay = null
    overlayMessage = null
    if (document.body) document.body.style.overflow = previousOverflow || ''
    // Nothing can still be in flight once the overlay is gone.
    clearActiveLoad()
  }

  function onOverlayKeyDown(event) {
    if (event.key === 'Enter' || event.key === ' ' || event.keyCode === 13 || event.keyCode === 32) {
      if (event.preventDefault) event.preventDefault()
      onOverlayActivate(event)
    }
  }

  function onOverlayActivate(event) {
    if (event && event.preventDefault) event.preventDefault()
    if (busy) return
    busy = true

    // Abort any request left over from a previous timed-out attempt so only
    // one cart generation can ever run.
    clearActiveLoad()

    // Re-read the attribute every attempt, so a page that fixes it dynamically
    // can recover simply by tapping again.
    var file = readOriginalFile()
    if (!file) {
      busy = false
      setState('error', errorText('Missing data-original-file attribute; the game cannot be loaded.'))
      if (window.console && console.error) {
        console.error('fix-pico8-ios-sound: missing data-original-file attribute.')
      }
      return
    }

    var unlockTimeout = readOption('data-unlock-timeout-ms', DEFAULT_UNLOCK_TIMEOUT_MS)
    var loadTimeout = readOption('data-load-timeout-ms', DEFAULT_LOAD_TIMEOUT_MS)
    var generation = ++loadGeneration

    // A retry should look like a fresh tap, not carry the previous error text.
    setState('unlocking', 'unlocking audio…')

    unlockAudio(unlockTimeout).then(function() {
      // The overlay may have gone away while we were unlocking (e.g. a test
      // harness or host page dismissed it); never start a hidden load then.
      if (generation !== loadGeneration || !overlay) {
        busy = false
        return
      }
      loadGameScript(file, loadTimeout, generation)
    }, function(error) {
      busy = false
      if (generation !== loadGeneration || !overlay) return
      var detail = error && error.message ? error.message : ''
      setState('error', errorText('Could not unlock audio.', detail))
      if (window.console && console.warn) console.warn('fix-pico8-ios-sound: audio unlock failed.', error)
    })
  }

  /* --------------------------------------------------------------------- *
   * Game script loading
   *
   * A plain <script src> whose request is still pending cannot be cancelled:
   * removing it from the DOM does not stop it executing when the response
   * finally arrives. That would let a timed-out request boot the cart behind
   * the error overlay. So the script body is first fetched with XHR (where
   * possible) — which we can abort — and only a fully received body is
   * appended as a real <script>. Browsers without XMLHttpRequest fall back to
   * a plain <script src> tag.
   * --------------------------------------------------------------------- */

  var activeLoad = null

  function reportLoadFailure(generation, message, detail, state) {
    if (generation !== loadGeneration || !overlay) return
    busy = false
    setState(state || 'error', errorText(message, detail))
    if (window.console && console.warn) {
      console.warn('fix-pico8-ios-sound: ' + message + (detail ? ' (' + detail + ')' : ''))
    }
  }

  function watchForModule(started) {
    if (!overlay) {
      busy = false
      return
    }
    if ((window.pico8IsReady && window.pico8IsReady()) || Date.now() - started > 5000) {
      removeOverlay()
      return
    }
    setTimeout(function() { watchForModule(started) }, 100)
  }

  function runLoadedScript() {
    // The cart bootstraps asynchronously, so Module methods appear shortly
    // after the script itself. Keep the overlay (and the busy guard) up just
    // long enough for the controls to be usable, then remove it.
    setState('loaded', 'game loaded — starting…')
    watchForModule(Date.now())
  }

  function clearActiveLoad() {
    if (!activeLoad) return
    var load = activeLoad
    activeLoad = null
    load.settled = true
    if (load.timer !== null) {
      clearTimeout(load.timer)
      load.timer = null
    }
    if (load.kind === 'xhr' && load.xhr) {
      try {
        load.xhr.onreadystatechange = null
        load.xhr.abort()
      } catch (error) { /* request already finished */ }
    }
    if (load.kind === 'script' && load.script) {
      load.script.onload = null
      load.script.onerror = null
      if (load.script.parentNode) load.script.parentNode.removeChild(load.script)
    }
  }

  // XHR prefetch needs an http(s) origin. Browsers generally refuse XHR for
  // file:// pages, so those (and ancient browsers) use the script-tag path.
  function canPrefetchWithXHR() {
    if (typeof XMLHttpRequest !== 'function') return false
    var protocol = window.location && window.location.protocol
    return protocol === 'http:' || protocol === 'https:'
  }

  // A Content-Security-Policy without 'unsafe-inline' silently refuses to run
  // inline <script> text (no error event), which would leave the overlay stuck.
  // Probe once so we can use the plain <script src> path instead.
  function canRunInlineScripts() {
    var probe = document.createElement('script')
    probe.text = 'window.__pico8InlineProbe = true'
    // Use documentElement: even if the page's CSP refuses inline scripts, an
    // inline probe appended to <html> cannot be affected by a not-yet-ready
    // <body>.
    var root = document.documentElement
    try {
      root.appendChild(probe)
      root.removeChild(probe)
    } catch (error) {
      return false
    }
    var ran = window.__pico8InlineProbe === true
    try { delete window.__pico8InlineProbe } catch (error) { window.__pico8InlineProbe = false }
    return ran
  }

  function loadGameScript(file, timeoutMs, generation) {
    setState('loading', 'loading ' + file + '…')

    var load = {
      kind: 'script',
      settled: false,
      timer: null,
      script: null,
      xhr: null,
      generation: generation,
      fail: null,
    }
    activeLoad = load

    load.fail = function(message, detail, state) {
      if (load.settled) return
      clearActiveLoad()
      reportLoadFailure(generation, message, detail, state)
    }

    load.timer = setTimeout(function() {
      load.fail('Timed out loading game script ' + file + '.', null, 'timeout')
    }, timeoutMs)

    if (canPrefetchWithXHR() && canRunInlineScripts()) {
      loadGameScriptViaXHR(load, file)
    } else {
      loadGameScriptViaTag(load, file)
    }
  }

  function loadGameScriptViaXHR(load, file) {
    var xhr
    try {
      xhr = new XMLHttpRequest()
      xhr.open('GET', file, true)
    } catch (error) {
      // XHR exists but cannot address this URL; fall back to a script tag.
      loadGameScriptViaTag(load, file)
      return
    }

    load.kind = 'xhr'
    load.xhr = xhr

    xhr.onreadystatechange = function() {
      if (load.settled || xhr.readyState !== 4) return
      if (xhr.status && xhr.status >= 400) {
        load.fail('Failed to load game script ' + file + '.', 'HTTP ' + xhr.status)
        return
      }
      if (xhr.status === 0) {
        // On http(s) a 0 status at readyState 4 is a network error or an abort.
        load.fail('Failed to load game script ' + file + '.', 'network error')
        return
      }
      appendLoadedBody(load, file, xhr.responseText || '')
    }

    try {
      xhr.send(null)
    } catch (error) {
      load.fail('Failed to load game script ' + file + '.', error && error.message)
    }
  }

  function appendLoadedBody(load, file, body) {
    if (load.settled) return
    load.settled = true
    if (load.timer !== null) {
      clearTimeout(load.timer)
      load.timer = null
    }

    var script = document.createElement('script')
    script.text = body
    activeLoad = null
    try {
      ;(document.body || document.head || document.documentElement).appendChild(script)
    } catch (error) {
      reportLoadFailure(load.generation, 'Failed to run game script ' + file + '.', error && error.message)
      return
    }
    busy = false
    if (load.generation !== loadGeneration || !overlay) return
    if (window.console && console.log) console.log('fix-pico8-ios-sound: ' + file + ' loaded.')
    runLoadedScript()
  }

  function loadGameScriptViaTag(load, file) {
    var script = document.createElement('script')
    load.kind = 'script'
    load.script = script

    script.onload = function() {
      if (load.settled) return
      load.settled = true
      if (load.timer !== null) {
        clearTimeout(load.timer)
        load.timer = null
      }
      activeLoad = null
      busy = false
      if (load.generation !== loadGeneration || !overlay) return
      if (window.console && console.log) console.log('fix-pico8-ios-sound: ' + file + ' loaded.')
      runLoadedScript()
    }

    script.onerror = function() {
      load.fail('Failed to load game script ' + file + '.')
    }

    script.async = true
    script.src = file
    ;(document.body || document.head || document.documentElement).appendChild(script)
  }

  /* --------------------------------------------------------------------- *
   * Installation
   * --------------------------------------------------------------------- */

  function install() {
    if (!document.body) {
      if (document.addEventListener) {
        document.addEventListener('DOMContentLoaded', install, false)
      }
      return
    }

    createOverlay()

    if (!readOriginalFile()) {
      setState('error', errorText('Missing data-original-file attribute; the game cannot be loaded.'))
      if (window.console && console.error) {
        console.error('fix-pico8-ios-sound: missing data-original-file attribute.')
      }
    }
  }

  if (pageWasLoading) {
    document.addEventListener('DOMContentLoaded', install, false)
  } else {
    install()
  }
})()
