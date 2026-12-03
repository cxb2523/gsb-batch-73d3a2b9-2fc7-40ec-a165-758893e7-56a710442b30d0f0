/*! unmute-ios-audio. MIT License. Feross Aboukhadijeh <https://feross.org/opensource> */
module.exports = unmuteIosAudio

const USER_ACTIVATION_EVENTS = [
  'auxclick',
  'click',
  'contextmenu',
  'dblclick',
  'keydown',
  'keyup',
  'mousedown',
  'mouseup',
  'touchend'
]

// Listener registration options. `capture` is the only option that matters
// when removing a listener; `passive` is kept for parity with the original
// registration.
const LISTENER_OPTIONS = { capture: true, passive: true }

// Per-path retry budget. A path whose attempts all fail is judged
// permanently unavailable; once every path is either unlocked or dead the
// machine terminates and all activation listeners are removed.
const MAX_ATTEMPTS = 5

// Path lifecycle states:
//   idle      - no attempt started yet
//   pending   - exactly one attempt is in flight (resource owned by the path)
//   unlocked  - attempt succeeded; the successful resource is kept alive
//   retry     - last attempt failed and its resources were released; a later
//               activation may start another attempt
//   dead      - retry budget exhausted; the path can never succeed
const STATE_IDLE = 'idle'
const STATE_PENDING = 'pending'
const STATE_UNLOCKED = 'unlocked'
const STATE_RETRY = 'retry'
const STATE_DEAD = 'dead'

// Machine lifecycle states.
const MACHINE_ACTIVE = 'active'
const MACHINE_SUCCEEDED = 'succeeded'
const MACHINE_FAILED = 'failed'

// One machine per window. A WeakSet means repeated unmuteIosAudio() calls on
// the same global never register a second set of listeners or start a second
// unlock flow, and the entry is collected together with the window.
const initializedWindows = new WeakSet()

function unmuteIosAudio () {
  const win = window
  const AudioContextCtor = win.webkitAudioContext

  // To detect iOS, check for touch device and confirm Safari-only
  // webkitAudioContext is present.
  const isIos = navigator.maxTouchPoints > 0 && AudioContextCtor != null

  if (!isIos) return

  // Idempotent: the unlock state machine for this window already exists.
  if (initializedWindows.has(win)) return
  initializedWindows.add(win)

  const machine = createUnlockMachine({
    window: win,
    document,
    AudioContext: AudioContextCtor
  })

  machine.attach()
}

function createUnlockMachine (env) {
  const win = env.window
  const doc = env.document
  const AudioContextCtor = env.AudioContext

  // The WAV header encodes the context sample rate. Probe with a short-lived
  // context and release it immediately so the probe does not leak an
  // AudioContext (the real unlock attempt creates its own context inside the
  // user activation).
  const probeContext = new AudioContextCtor()
  const silentAudioFile = createSilentAudioFile(probeContext.sampleRate, win)
  disposeAudioContext(probeContext)

  let machineState = MACHINE_ACTIVE

  const htmlPath = createHtmlPath({
    doc,
    silentAudioFile,
    onSettled: evaluate
  })
  const webPath = createWebPath({
    AudioContextCtor,
    onSettled: evaluate
  })

  return {
    attach,
    detach,
    handleActivation
  }

  function attach () {
    for (const eventName of USER_ACTIVATION_EVENTS) {
      win.addEventListener(eventName, handleActivation, LISTENER_OPTIONS)
    }
  }

  function detach () {
    for (const eventName of USER_ACTIVATION_EVENTS) {
      win.removeEventListener(eventName, handleActivation, LISTENER_OPTIONS)
    }
  }

  // Single reentrant activation entry point shared by every event type.
  function handleActivation () {
    if (machineState !== MACHINE_ACTIVE) return

    // The two paths are independent; a failure (or throw) in one must not
    // prevent the other from attempting.
    kick(htmlPath)
    kick(webPath)
  }

  // Start an attempt for a path unless one is already in flight or the path
  // has reached a terminal state. This is the concurrency guard: concurrent
  // user events can never create a second <audio> or AudioContext for the
  // same path.
  function kick (path) {
    if (
      path.state === STATE_PENDING ||
      path.state === STATE_UNLOCKED ||
      path.state === STATE_DEAD
    ) {
      return
    }

    path.state = STATE_PENDING
    path.attempts += 1

    try {
      path.start()
    } catch (err) {
      // Last-resort safety net: a path start must settle itself, but if it
      // threw synchronously before doing so, release whatever resource it
      // owned and route the failure through the normal state transition.
      releasePathResource(path)
      path.resource = null
      path.fail(err)
    }
  }

  // Called whenever a path attempt settles. The machine terminates only once
  // every path has reached a terminal state (unlocked or dead). Transient
  // failures leave a path in 'retry' so a subsequent activation can retry.
  function evaluate () {
    if (machineState !== MACHINE_ACTIVE) return

    const htmlTerminal =
      htmlPath.state === STATE_UNLOCKED || htmlPath.state === STATE_DEAD
    const webTerminal =
      webPath.state === STATE_UNLOCKED || webPath.state === STATE_DEAD

    if (!htmlTerminal || !webTerminal) return

    const allUnlocked =
      htmlPath.state === STATE_UNLOCKED && webPath.state === STATE_UNLOCKED

    machineState = allUnlocked ? MACHINE_SUCCEEDED : MACHINE_FAILED

    // Terminal: remove every user activation listener. Successful resources
    // are intentionally kept alive (the looping silent <audio> / running
    // AudioContext are what keep the audio session unlocked); failed paths
    // already released their resources when their last attempt settled.
    detach()
  }
}

function createHtmlPath (deps) {
  return {
    kind: 'html',
    state: STATE_IDLE,
    attempts: 0,
    // The active <audio> element while pending or unlocked.
    resource: null,

    start () {
      const audio = deps.doc.createElement('audio')
      this.resource = audio

      try {
        audio.setAttribute('x-webkit-airplay', 'deny') // Disable the iOS control center media widget
        audio.preload = 'auto'
        audio.loop = true
        audio.src = deps.silentAudioFile
        audio.load()
      } catch (err) {
        releaseHtmlAudio(audio)
        this.resource = null
        this.fail(err)
        return
      }

      let settled = false

      const onSuccess = () => {
        if (settled) return
        settled = true
        this.state = STATE_UNLOCKED
        deps.onSettled()
      }

      const onFailure = (err) => {
        if (settled) return
        settled = true

        // Release the failed element fully so a retry creates a fresh one
        // instead of reusing a rejected/blocked media element.
        releaseHtmlAudio(audio)
        if (this.resource === audio) this.resource = null

        this.state =
          this.attempts >= MAX_ATTEMPTS ? STATE_DEAD : STATE_RETRY
        deps.onSettled(err)
      }

      let playPromise
      try {
        playPromise = audio.play()
      } catch (err) {
        onFailure(err)
        return
      }

      if (playPromise != null && typeof playPromise.then === 'function') {
        playPromise.then(onSuccess, onFailure)
      } else {
        // Ancient engines without the play() promise API give no failure
        // signal; assume the call succeeded rather than retrying forever.
        onSuccess()
      }
    },

    fail (err) {
      this.state = this.attempts >= MAX_ATTEMPTS ? STATE_DEAD : STATE_RETRY
      deps.onSettled(err)
    }
  }
}

function createWebPath (deps) {
  return {
    kind: 'web',
    state: STATE_IDLE,
    attempts: 0,
    // { context, source } for the active attempt.
    resource: null,

    start () {
      let context
      try {
        context = new deps.AudioContextCtor()
      } catch (err) {
        this.fail(err)
        return
      }

      const bundle = { context, source: null }
      this.resource = bundle

      let source
      try {
        source = context.createBufferSource()
        source.buffer = context.createBuffer(1, 1, 22050) // .045 msec of silence
        source.connect(context.destination)
        source.start()
      } catch (err) {
        releaseWebBundle(bundle)
        if (this.resource === bundle) this.resource = null
        this.fail(err)
        return
      }
      bundle.source = source

      if (context.state === 'running') {
        // Keep the context and source alive: the running context is the
        // unlocked Web Audio session the page's own audio will use.
        this.state = STATE_UNLOCKED
        deps.onSettled()
        return
      }

      // The context did not start within the user activation. Tear it down
      // completely and allow a later activation to retry with a fresh
      // AudioContext.
      releaseWebBundle(bundle)
      if (this.resource === bundle) this.resource = null
      this.fail(new Error('AudioContext state is "' + context.state + '"'))
    },

    fail (err) {
      this.state = this.attempts >= MAX_ATTEMPTS ? STATE_DEAD : STATE_RETRY
      deps.onSettled(err)
    }
  }
}

// Return a seven samples long 8 bit mono WAVE file.
function createSilentAudioFile (sampleRate, win) {
  const arrayBuffer = new ArrayBuffer(10)
  const dataView = new DataView(arrayBuffer)

  dataView.setUint32(0, sampleRate, true)
  dataView.setUint32(4, sampleRate, true)
  dataView.setUint16(8, 1, true)

  const missingCharacters =
    win.btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)))
      .slice(0, 13)

  return `data:audio/wav;base64,UklGRisAAABXQVZFZm10IBAAAAABAAEA${missingCharacters}AgAZGF0YQcAAACAgICAgICAAAA=`
}

function releaseHtmlAudio (audio) {
  if (audio == null) return

  try {
    audio.pause()
  } catch {
    // Best-effort teardown; a throwing mock/host must not block the transition.
  }

  try {
    // Removing the reflected src attribute clears audio.src and lets the
    // element be garbage collected; load() resets the media pipeline.
    audio.removeAttribute('src')
  } catch {
    // Best-effort teardown.
  }

  try {
    audio.load()
  } catch {
  }
}

function releaseWebBundle (bundle) {
  if (bundle == null) return

  const { context, source } = bundle

  if (source != null) {
    try {
      source.disconnect(context != null ? context.destination : undefined)
    } catch {
    }
  }

  disposeAudioContext(context)
}

function disposeAudioContext (context) {
  if (context == null) return

  try {
    const closeResult = context.close()
    // close() is asynchronous in spec-compliant implementations; attach a
    // no-op rejection handler so a rejected close never becomes unhandled.
    if (closeResult != null && typeof closeResult.catch === 'function') {
      closeResult.catch(() => {})
    }
  } catch {
  }
}

function releasePathResource (path) {
  if (path.kind === 'html') {
    releaseHtmlAudio(path.resource)
  } else if (path.kind === 'web') {
    releaseWebBundle(path.resource)
  }
}
