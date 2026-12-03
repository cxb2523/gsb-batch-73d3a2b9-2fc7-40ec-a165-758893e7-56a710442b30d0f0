'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const unmuteIosAudio = require('../index.js')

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

const MOCK_SAMPLE_RATE = 44100

async function flush () {
  // Let all scheduled promise reactions run.
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

function normalizeOptions (options) {
  if (typeof options === 'boolean') return { capture: options, passive: false }
  if (options == null) return { capture: false, passive: false }
  return {
    capture: Boolean(options.capture),
    passive: Boolean(options.passive)
  }
}

// Characterisation copy of the WAV generator kept in index.js, so the tests
// can assert the emitted data URI is unchanged.
function expectedSilentWav (sampleRate) {
  const arrayBuffer = new ArrayBuffer(10)
  const dataView = new DataView(arrayBuffer)

  dataView.setUint32(0, sampleRate, true)
  dataView.setUint32(4, sampleRate, true)
  dataView.setUint16(8, 1, true)

  const missingCharacters =
    globalThis.btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)))
      .slice(0, 13)

  return `data:audio/wav;base64,UklGRisAAABXQVZFZm10IBAAAAABAAEA${missingCharacters}AgAZGF0YQcAAACAgICAgICAAAA=`
}

class MockAudio {
  constructor (behavior) {
    this.behavior = behavior || {}
    this.attributes = new Map()
    this._src = ''
    this.preload = ''
    this.loop = false
    this.playCount = 0
    this.pauseCount = 0
    this.loadCount = 0
    this.setAttributeCalls = []
    this.removeAttributeCalls = []
  }

  get src () {
    return this._src
  }

  set src (value) {
    this._src = String(value)
    this.attributes.set('src', this._src)
  }

  setAttribute (name, value) {
    this.setAttributeCalls.push([name, String(value)])
    this.attributes.set(name, String(value))
    if (name === 'src') this._src = String(value)
  }

  removeAttribute (name) {
    this.removeAttributeCalls.push(name)
    this.attributes.delete(name)
    if (name === 'src') this._src = ''
  }

  load () {
    this.loadCount += 1
  }

  pause () {
    this.pauseCount += 1
  }

  play () {
    this.playCount += 1
    if (typeof this.behavior.play === 'function') {
      return this.behavior.play(this)
    }
    if (this.behavior.reject) {
      return Promise.reject(this.behavior.reject)
    }
    if (this.behavior.deferred) {
      return new Promise(() => {})
    }
    return Promise.resolve()
  }
}

function createMockDocument (audioScript) {
  const script = audioScript || []
  const audios = []

  return {
    audios,
    createElement (tagName) {
      assert.equal(tagName, 'audio')
      const behavior = typeof script === 'function'
        ? script(audios.length)
        : (script[audios.length] || {})
      const audio = new MockAudio(behavior)
      audios.push(audio)
      return audio
    }
  }
}

function createMockAudioContextCtor (configure) {
  const contexts = []

  class MockAudioContext {
    constructor () {
      contexts.push(this)
      this.sampleRate = MOCK_SAMPLE_RATE
      this.state = 'running'
      this.closeCount = 0
      this.closed = false
      this.destination = { name: 'mock-destination' }
      this.sources = []

      // Index 0 is the sample-rate probe created by unmuteIosAudio();
      // later indices are the per-activation WebAudio attempts.
      if (typeof configure === 'function') {
        configure(this, contexts.length - 1)
      }
    }

    createBuffer (numberOfChannels, length, sampleRate) {
      return { numberOfChannels, length, sampleRate }
    }

    createBufferSource () {
      const source = {
        buffer: null,
        startCount: 0,
        connectCount: 0,
        disconnectCount: 0,
        connectedTo: null,
        disconnectedTo: undefined,
        start () {
          source.startCount += 1
        },
        connect (destination) {
          source.connectCount += 1
          source.connectedTo = destination
        },
        disconnect (destination) {
          source.disconnectCount += 1
          source.disconnectedTo = destination
        }
      }
      this.sources.push(source)
      return source
    }

    close () {
      this.closeCount += 1
      this.closed = true
      this.state = 'closed'
      return Promise.resolve()
    }

    resume () {
      return Promise.resolve()
    }
  }

  return { Ctor: MockAudioContext, contexts }
}

function createHarness (options = {}) {
  const registry = new Map()

  const windowMock = {
    btoa: (value) => globalThis.btoa(value),

    addEventListener (type, handler, options) {
      if (!registry.has(type)) registry.set(type, new Map())
      registry.get(type).set(handler, normalizeOptions(options))
    },

    removeEventListener (type, handler, options) {
      const byHandler = registry.get(type)
      if (!byHandler) return
      const capture = normalizeOptions(options).capture
      for (const [registeredHandler, meta] of byHandler) {
        // Matches the DOM: only the capture flag participates in matching.
        if (registeredHandler === handler && meta.capture === capture) {
          byHandler.delete(registeredHandler)
        }
      }
    },

    dispatch (type, event) {
      const byHandler = registry.get(type)
      if (!byHandler || byHandler.size === 0) return 0
      // Snapshot so removal during dispatch cannot mutate the iteration.
      const handlers = Array.from(byHandler.keys())
      for (const handler of handlers) {
        handler(Object.assign({ type }, event))
      }
      return handlers.length
    },

    listenerCount (type) {
      return registry.has(type) ? registry.get(type).size : 0
    },

    totalListeners () {
      let total = 0
      for (const byHandler of registry.values()) total += byHandler.size
      return total
    },

    registrations () {
      const result = []
      for (const [type, byHandler] of registry) {
        for (const meta of byHandler.values()) {
          result.push(Object.assign({ type }, meta))
        }
      }
      return result
    }
  }

  const navigatorMock = {
    maxTouchPoints: options.maxTouchPoints == null ? 5 : options.maxTouchPoints
  }

  const audioContext = createMockAudioContextCtor(options.configureContext)
  const documentMock = createMockDocument(options.audioScript)

  if (options.webkitAudioContext !== false) {
    windowMock.webkitAudioContext = audioContext.Ctor
  }

  const globals = [
    ['window', windowMock],
    ['navigator', navigatorMock],
    ['document', documentMock]
  ]
  const restorers = []

  function installGlobals () {
    for (const [name, value] of globals) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
      const existed = Object.prototype.hasOwnProperty.call(globalThis, name)
      // Node 24 ships a getter-only global `navigator`; redefine it as a
      // writable data property for the duration of the test.
      Object.defineProperty(globalThis, name, {
        value,
        configurable: true,
        writable: true,
        enumerable: true
      })
      restorers.push(() => {
        if (existed && descriptor) {
          Object.defineProperty(globalThis, name, descriptor)
        } else {
          delete globalThis[name]
        }
      })
    }
  }

  function uninstallGlobals () {
    while (restorers.length > 0) {
      const restore = restorers.pop()
      restore()
    }
  }

  return {
    window: windowMock,
    navigator: navigatorMock,
    document: documentMock,
    contexts: audioContext.contexts,
    audios: documentMock.audios,
    installGlobals,
    uninstallGlobals,
    flush,
    click (event) {
      return windowMock.dispatch('click', event)
    },
    dispatch (type, event) {
      return windowMock.dispatch(type, event)
    },
    listenerCount (type) {
      return windowMock.listenerCount(type)
    },
    totalListeners () {
      return windowMock.totalListeners()
    },
    registrations () {
      return windowMock.registrations()
    }
  }
}

async function withHarness (options, run) {
  const harness = createHarness(options)
  harness.installGlobals()
  try {
    return await run(harness)
  } finally {
    harness.uninstallGlobals()
  }
}

test('non-iOS environments return directly without registering anything', async () => {
  await withHarness({ maxTouchPoints: 0 }, async (h) => {
    assert.equal(unmuteIosAudio(), undefined)
    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 0)
    assert.equal(h.contexts.length, 0)
  })

  await withHarness({ maxTouchPoints: 5, webkitAudioContext: false }, async (h) => {
    assert.equal(unmuteIosAudio(), undefined)
    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 0)
    assert.equal(h.contexts.length, 0)
  })
})

test('iOS success unlocks both paths, removes all listeners and keeps resources', async () => {
  await withHarness({}, async (h) => {
    assert.equal(unmuteIosAudio(), undefined)

    // Every activation event gets exactly one capture+passive listener.
    assert.equal(h.totalListeners(), USER_ACTIVATION_EVENTS.length)
    const registrations = h.registrations()
    assert.equal(registrations.length, USER_ACTIVATION_EVENTS.length)
    for (const meta of registrations) {
      assert.equal(meta.capture, true)
      assert.equal(meta.passive, true)
    }
    for (const eventName of USER_ACTIVATION_EVENTS) {
      assert.equal(h.listenerCount(eventName), 1)
    }

    // The sample-rate probe context is created then immediately closed.
    assert.equal(h.contexts.length, 1)
    const probe = h.contexts[0]
    assert.equal(probe.sampleRate, MOCK_SAMPLE_RATE)
    assert.equal(probe.closeCount, 1)

    h.click()

    // Exactly one <audio> and one unlock AudioContext (plus the probe).
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)

    const audio = h.audios[0]
    assert.equal(audio.playCount, 1)
    assert.equal(audio.loop, true)
    assert.equal(audio.preload, 'auto')
    assert.equal(audio.attributes.get('x-webkit-airplay'), 'deny')
    assert.equal(audio.src, expectedSilentWav(MOCK_SAMPLE_RATE))

    const wav = Buffer.from(audio.src.split(',')[1], 'base64')
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
    assert.equal(wav.toString('ascii', 12, 16), 'fmt ')
    assert.equal(wav.toString('ascii', 36, 40), 'data')
    assert.equal(wav.readUInt32LE(24), MOCK_SAMPLE_RATE)

    const context = h.contexts[1]
    assert.equal(context.state, 'running')
    assert.equal(context.sources.length, 1)
    const source = context.sources[0]
    assert.equal(source.startCount, 1)
    assert.equal(source.connectCount, 1)
    assert.equal(source.connectedTo, context.destination)

    // HTML play() settles on a microtask; until then listeners stay attached.
    assert.equal(h.totalListeners(), 9)

    await h.flush()

    // Both paths unlocked -> every listener removed.
    assert.equal(h.totalListeners(), 0)
    for (const eventName of USER_ACTIVATION_EVENTS) {
      assert.equal(h.listenerCount(eventName), 0)
    }

    // Successful resources stay alive (silent looping audio / running context).
    assert.equal(audio.pauseCount, 0)
    assert.equal(audio.removeAttributeCalls.length, 0)
    // One load() is the initial setup call; teardown never runs on success.
    assert.equal(audio.loadCount, 1)
    assert.equal(context.closeCount, 0)
    assert.equal(source.disconnectCount, 0)

    // Events after termination are no-ops.
    for (const eventName of USER_ACTIVATION_EVENTS) {
      assert.equal(h.dispatch(eventName), 0)
    }
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)
  })
})

test('HTML path failure releases its element and retries on the next activation', async () => {
  const playError = new Error('NotAllowedError: play() blocked')

  await withHarness({
    audioScript: [
      { reject: playError },
      { resolve: true }
    ]
  }, async (h) => {
    unmuteIosAudio()
    h.click()
    await h.flush()

    assert.equal(h.audios.length, 1)
    const firstAudio = h.audios[0]
    assert.equal(firstAudio.playCount, 1)

    // Failed resource is fully released: pause, clear src, reset pipeline.
    // load() is called once during setup and once by the failure teardown.
    assert.equal(firstAudio.pauseCount, 1)
    assert.deepEqual(firstAudio.removeAttributeCalls, ['src'])
    assert.equal(firstAudio.loadCount, 2)
    assert.equal(firstAudio.src, '')

    // Web path already succeeded; the HTML path is retryable so the machine
    // stays active and listeners remain registered.
    assert.equal(h.totalListeners(), 9)
    assert.equal(h.contexts.length, 2)
    assert.equal(h.contexts[1].closeCount, 0)

    // Next activation retries only the HTML path with a fresh element.
    h.click()
    await h.flush()

    assert.equal(h.audios.length, 2)
    const secondAudio = h.audios[1]
    assert.notEqual(secondAudio, firstAudio)
    assert.equal(secondAudio.playCount, 1)
    assert.equal(secondAudio.pauseCount, 0)
    assert.equal(secondAudio.removeAttributeCalls.length, 0)
    assert.equal(secondAudio.src, expectedSilentWav(MOCK_SAMPLE_RATE))

    // Both paths now unlocked -> terminated.
    assert.equal(h.totalListeners(), 0)

    // Web path was never retried because it succeeded on the first event.
    assert.equal(h.contexts.length, 2)

    // Post-cleanup events do not create another element.
    h.click()
    await h.flush()
    assert.equal(h.audios.length, 2)
  })
})

test('WebAudio failure disconnects source and closes context, then retries fresh', async () => {
  await withHarness({
    configureContext (context, index) {
      // Index 0 is the probe; the first real web attempt starts suspended.
      if (index === 1) context.state = 'suspended'
    }
  }, async (h) => {
    unmuteIosAudio()
    h.click()
    await h.flush()

    assert.equal(h.contexts.length, 2)
    const failedContext = h.contexts[1]
    assert.equal(failedContext.state, 'closed')
    assert.equal(failedContext.closeCount, 1)
    assert.equal(failedContext.sources.length, 1)

    const failedSource = failedContext.sources[0]
    assert.equal(failedSource.disconnectCount, 1)
    assert.equal(failedSource.disconnectedTo, failedContext.destination)

    // HTML path succeeded; machine remains active while web retries.
    assert.equal(h.totalListeners(), 9)
    assert.equal(h.audios.length, 1)
    assert.equal(h.audios[0].pauseCount, 0)

    // Second activation creates a brand-new running context.
    h.click()
    await h.flush()

    assert.equal(h.contexts.length, 3)
    const okContext = h.contexts[2]
    assert.equal(okContext.state, 'running')
    assert.equal(okContext.closeCount, 0)
    assert.equal(okContext.sources.length, 1)
    assert.equal(okContext.sources[0].startCount, 1)
    assert.equal(h.totalListeners(), 0)

    // After termination, further events create nothing.
    assert.equal(h.dispatch('mousedown'), 0)
    assert.equal(h.contexts.length, 3)
    assert.equal(h.audios.length, 1)
  })
})

test('synchronous AudioContext construction failure is retried', async () => {
  await withHarness({
    configureContext (context, index) {
      if (index === 1) throw new Error('AudioContext unavailable')
    }
  }, async (h) => {
    unmuteIosAudio()
    h.click()
    await h.flush()

    // The throwing construction was attempted once and the path stayed alive.
    assert.equal(h.totalListeners(), 9)
    assert.equal(h.audios.length, 1)

    h.click()
    await h.flush()

    assert.equal(h.totalListeners(), 0)
    // probe (0), throwing attempt (1), successful retry (2)
    assert.equal(h.contexts.length, 3)
    assert.equal(h.contexts[2].state, 'running')
  })
})

test('concurrent activation events create at most one attempt per path', async () => {
  let resolveAudio
  const pendingPlay = new Promise((resolve) => {
    resolveAudio = resolve
  })

  await withHarness({
    audioScript: [{ play: () => pendingPlay }]
  }, async (h) => {
    unmuteIosAudio()

    // Two full bursts of every event type, all in the same tick while the
    // first HTML attempt is still pending.
    for (let round = 0; round < 2; round += 1) {
      for (const eventName of USER_ACTIVATION_EVENTS) {
        h.dispatch(eventName)
      }
    }

    assert.equal(h.audios.length, 1)
    assert.equal(h.audios[0].playCount, 1)
    assert.equal(h.contexts.length, 2) // probe + one web attempt
    assert.equal(h.contexts[1].sources.length, 1)
    assert.equal(h.contexts[1].sources[0].startCount, 1)
    assert.equal(h.totalListeners(), 9)

    // Resolve the in-flight attempt; the machine completes exactly once.
    resolveAudio()
    await h.flush()
    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)

    // Another burst after completion is ignored entirely.
    for (const eventName of USER_ACTIVATION_EVENTS) h.dispatch(eventName)
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)
  })
})

test('repeated unmuteIosAudio() calls never stack listeners or duplicate unlocks', async () => {
  await withHarness({}, async (h) => {
    assert.equal(unmuteIosAudio(), undefined)
    assert.equal(unmuteIosAudio(), undefined)
    assert.equal(unmuteIosAudio(), undefined)

    assert.equal(h.totalListeners(), USER_ACTIVATION_EVENTS.length)
    assert.equal(h.contexts.length, 1) // single probe from the first call
    assert.equal(h.audios.length, 0)

    h.click()
    await h.flush()

    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)

    // Calling again after the machine terminated is still a no-op.
    assert.equal(unmuteIosAudio(), undefined)
    assert.equal(h.totalListeners(), 0)
    assert.equal(h.contexts.length, 2)
    assert.equal(h.audios.length, 1)
  })
})

test('cleanup stops all event response: every registered event becomes inert', async () => {
  await withHarness({
    audioScript: [{ resolve: true }]
  }, async (h) => {
    unmuteIosAudio()
    h.dispatch('touchend')
    await h.flush()
    assert.equal(h.totalListeners(), 0)

    for (const eventName of USER_ACTIVATION_EVENTS) {
      assert.equal(h.dispatch(eventName), 0, `${eventName} should have no listeners`)
    }

    // A second initialization attempt must not resurrect the listeners.
    unmuteIosAudio()
    for (const eventName of USER_ACTIVATION_EVENTS) {
      assert.equal(h.dispatch(eventName), 0)
    }
    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 1)
    assert.equal(h.contexts.length, 2)
  })
})

test('repeated HTML failure exhausts retries, terminates and removes listeners', async () => {
  await withHarness({
    audioScript: () => ({ reject: new Error('always blocked') })
  }, async (h) => {
    unmuteIosAudio()

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      h.click()
      await h.flush()
      if (attempt < 5) {
        assert.equal(
          h.totalListeners(),
          9,
          `listeners must survive retryable failure ${attempt}`
        )
      }
    }

    assert.equal(h.audios.length, 5)
    assert.equal(h.totalListeners(), 0)

    for (const audio of h.audios) {
      assert.equal(audio.playCount, 1)
      assert.equal(audio.pauseCount, 1)
      assert.deepEqual(audio.removeAttributeCalls, ['src'])
      // Initial setup load + one teardown load.
      assert.equal(audio.loadCount, 2)
      assert.equal(audio.src, '')
    }

    // Web path unlocked on the first activation and was never retried.
    assert.equal(h.contexts.length, 2)
    assert.equal(h.contexts[1].closeCount, 0)

    // Any further activation is ignored after terminal failure.
    for (let i = 0; i < 5; i += 1) {
      h.click()
      h.dispatch('mousedown')
      h.dispatch('keydown')
    }
    await h.flush()
    assert.equal(h.audios.length, 5)
    assert.equal(h.totalListeners(), 0)
  })
})

test('both paths persistently failing reaches the unavailable terminal state', async () => {
  await withHarness({
    audioScript: () => ({ reject: new Error('audio blocked') }),
    configureContext (context, index) {
      if (index >= 1) context.state = 'suspended'
    }
  }, async (h) => {
    unmuteIosAudio()

    for (let attempt = 0; attempt < 5; attempt += 1) {
      h.click()
      await h.flush()
    }

    assert.equal(h.totalListeners(), 0)
    assert.equal(h.audios.length, 5)
    // probe + 5 failed web contexts, each fully torn down.
    assert.equal(h.contexts.length, 6)

    for (let i = 1; i < h.contexts.length; i += 1) {
      const failed = h.contexts[i]
      assert.equal(failed.state, 'closed')
      assert.equal(failed.closeCount, 1)
      assert.equal(failed.sources.length, 1)
      assert.equal(failed.sources[0].disconnectCount, 1)
    }

    h.click()
    await h.flush()
    assert.equal(h.audios.length, 5)
    assert.equal(h.contexts.length, 6)
  })
})
