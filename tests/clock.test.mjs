/**
 * Deterministic unit tests for the shared StepClock beat engine.
 *
 * Runs with: node --test tests/clock.test.mjs
 *
 * A fake AudioContext clock (`now`) and a manual frame pump replace the real
 * AudioContext + requestAnimationFrame, so timing assertions are exact and
 * hermetic. The browser-level acceptance suite in tests/browser/ covers the
 * real Vue UI, real WebAudio nodes and real rAF integration.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import StepClock, { activeStepClocks } from '../src/audio/StepClock.js'

const STEP_120 = 60 / 120 / 4 // 0.125s per 16th step

function createHarness (options = {}) {
  let now = options.startTime ?? 0
  let rafRequests = 0
  let lastFrame = null
  const voices = []
  const canceledVoices = []
  const stepCallbacks = []

  const clock = new StepClock({
    stepCount: 16,
    lookAhead: options.lookAhead ?? 0.12,
    tempo: options.tempo ?? 120,
    playing: options.playing ?? true,
    getAudioTime: () => now,
    requestFrame: (cb) => {
      rafRequests += 1
      lastFrame = cb
      return rafRequests
    },
    cancelFrame: () => {},
    scheduleStep: (step, time) => {
      const voice = {
        step,
        startTime: time,
        canceled: false,
        cancel () {
          if (this.canceled) return
          this.canceled = true
          canceledVoices.push(this)
        }
      }
      voices.push(voice)
      stepCallbacks.push({ step, time })
      return voice
    },
    onCurrentStep: options.onCurrentStep ?? (() => {})
  })

  return {
    clock,
    voices,
    canceledVoices,
    stepCallbacks,
    get now () { return now },
    setNow (t) { now = t },
    get rafRequests () { return rafRequests },
    /** Advance the fake audio clock and pump one scheduler frame. */
    advance (seconds) {
      now += seconds
      clock.tick()
    },
    /** Pump frames in small dt increments to emulate rAF cadence. */
    runFor (seconds, dt = 0.01) {
      let remaining = seconds
      while (remaining > 1e-9) {
        const step = Math.min(dt, remaining)
        now += step
        clock.tick()
        remaining -= step
      }
    },
    /** Invoke the most recently registered frame callback directly. */
    invokeLastFrame () {
      if (lastFrame) lastFrame()
    }
  }
}

/** Assert a step-index sequence advances +1 modulo stepCount. */
function assertConsecutiveModulo (seq, startExpected) {
  for (let i = 0; i < seq.length; i += 1) {
    const expected = (startExpected + i) % 16
    assert.equal(seq[i], expected,
      `step sequence[${i}] = ${seq[i]} but expected ${expected} (sequence=${JSON.stringify(seq)})`)
  }
}

test('start() creates exactly one frame loop and is idempotent', (t) => {
  const h = createHarness()
  t.after(() => h.clock.destroy())
  h.clock.start()
  const requestsAfterFirstStart = h.rafRequests
  assert.equal(h.clock.loopActive, true)
  assert.ok(activeStepClocks.has(h.clock))

  // Repeated start (e.g. duplicate Play wiring) must not stack loops.
  h.clock.start()
  h.clock.start()
  assert.equal(h.rafRequests, requestsAfterFirstStart,
    'start() must not request additional frames while the loop is alive')

  // Rapid play/pause toggles never create loops either.
  for (let i = 0; i < 20; i += 1) h.clock.toggle()
  assert.equal(h.clock.playing, true, 'even number of toggles ends playing')
  assert.equal(h.rafRequests, requestsAfterFirstStart)
  assert.equal(activeStepClocks.size, 1, 'only this clock exists in the registry')

  h.clock.destroy()
  assert.equal(h.clock.loopActive, false)
  assert.ok(!activeStepClocks.has(h.clock))

  // A late frame callback after destroy must be a no-op.
  const framesBefore = h.clock.stats.frames
  h.invokeLastFrame()
  assert.equal(h.clock.stats.frames, framesBefore)
})

test('pause remembers the audible step and resume continues from the next step', (t) => {
  const h = createHarness({ tempo: 120 })
  t.after(() => h.clock.destroy())
  h.clock.start()
  h.runFor(0.6) // several 120bpm steps (0.125s each)

  const pausedStep = h.clock.currentStep
  assert.ok(pausedStep >= 1 && pausedStep <= 15,
    `expected playback to reach a mid-pattern step, got ${pausedStep}`)

  // Voices the look-ahead had already queued in the future before pausing.
  const futureVoicesBeforePause = h.voices.filter(v => v.startTime > h.now + 1e-4)
  assert.ok(futureVoicesBeforePause.length >= 1, 'look-ahead scheduled voices should exist')

  h.clock.pause()
  assert.equal(h.clock.playing, false)
  assert.equal(h.clock.currentStep, pausedStep, 'pause must freeze the remembered step')

  // Every future-start voice from the old timeline is cancelled on pause.
  for (const v of futureVoicesBeforePause) {
    assert.ok(v.canceled, 'pending look-ahead voice must be cancelled on pause')
  }

  const scheduledAtPause = h.clock.stats.scheduledSteps
  const voicesAtPause = h.voices.length

  // Stay paused for "several seconds" of audio clock.
  h.runFor(2.0)
  assert.equal(h.clock.stats.scheduledSteps, scheduledAtPause,
    'no new steps may be scheduled while paused')
  assert.equal(h.voices.length, voicesAtPause, 'no new voices may be created while paused')
  assert.equal(h.clock.currentStep, pausedStep, 'LED position stays frozen while paused')

  // Resume: first scheduled boundary is the step AFTER the remembered one.
  h.clock.resume()
  const resumeGeneration = h.clock.generation // bumped by resume
  assert.equal(h.clock.playing, true)
  assert.equal(h.clock.currentStep, pausedStep)

  h.runFor(0.6)

  const segment = h.clock.stepHistory.filter(e => e.generation === resumeGeneration)
  assert.ok(segment.length >= 5, `expected a run of steps after resume, got ${segment.length}`)
  const steps = segment.map(e => e.step)
  assertConsecutiveModulo(steps, (pausedStep + 1) % 16)

  // Timing after resume follows the current tempo interval.
  for (let i = 1; i < segment.length; i += 1) {
    const delta = segment[i].time - segment[i - 1].time
    assert.ok(Math.abs(delta - STEP_120) < 1e-9,
      `resumed step interval ${delta} !== ${STEP_120}`)
  }
})

test('resume after rapid pause/resume bursts neither duplicates nor skips', (t) => {
  const h = createHarness({ tempo: 120 })
  t.after(() => h.clock.destroy())
  h.clock.start()
  h.runFor(0.4)

  for (let cycle = 0; cycle < 6; cycle += 1) {
    h.clock.pause()
    h.advance(0.05)
    h.clock.resume()
    h.advance(0.05)
  }
  h.runFor(0.8)

  // Exactly one live clock despite many toggles.
  assert.equal(activeStepClocks.size, 1)
  const all = h.clock.stepHistory
  assert.ok(all.length > 10)
  // Within each generation segment steps advance by exactly one mod 16.
  const byGen = new Map()
  for (const e of all) {
    if (!byGen.has(e.generation)) byGen.set(e.generation, [])
    byGen.get(e.generation).push(e.step)
  }
  for (const seq of byGen.values()) {
    for (let i = 1; i < seq.length; i += 1) {
      assert.equal(seq[i], (seq[i - 1] + 1) % 16,
        `step discontinuity inside segment: ${JSON.stringify(seq)}`)
    }
  }
})

test('tempo change re-anchors continuously with the new interval and cancels old voices', (t) => {
  const h = createHarness({ tempo: 120 })
  t.after(() => h.clock.destroy())
  h.clock.start()
  h.runFor(0.5)

  const stepAtChange = h.clock.currentStep
  const nowAtChange = h.now
  const genBefore = h.clock.generation
  const voicesBeforeChange = h.voices.length

  h.clock.setTempo(180)
  assert.equal(h.clock.tempo, 180)
  assert.equal(h.clock.stats.tempoChanges, 1)

  // Every still-pending (future-start) voice from the old grid is cancelled.
  for (const v of h.voices.slice(0, voicesBeforeChange)) {
    if (v.startTime > nowAtChange + 1e-4) {
      assert.ok(v.canceled, 'old-interval pending voice must be cancelled on tempo change')
    }
  }

  h.runFor(1.0)
  const fastDur = 60 / 180 / 4
  const segment = h.clock.stepHistory.filter(e => e.generation > genBefore)
  assert.ok(segment.length >= 6)
  assert.equal(segment[0].step, (stepAtChange + 1) % 16,
    'new grid must start at the step immediately after the audible one (no jump/backtrack)')
  assertConsecutiveModulo(segment.map(e => e.step), segment[0].step)
  for (let i = 1; i < segment.length; i += 1) {
    const delta = segment[i].time - segment[i - 1].time
    assert.ok(Math.abs(delta - fastDur) < 1e-9,
      `180bpm interval ${delta} !== ${fastDur}`)
  }

  // Change again to 90: continuity and the slower interval apply.
  const stepAtSecondChange = h.clock.currentStep
  const genBeforeSecond = h.clock.generation
  h.clock.setTempo(90)
  assert.equal(h.clock.tempo, 90)
  h.runFor(1.2)
  const slowDur = 60 / 90 / 4
  const slowSegment = h.clock.stepHistory.filter(e => e.generation > genBeforeSecond)
  assert.ok(slowSegment.length >= 5)
  assert.equal(slowSegment[0].step, (stepAtSecondChange + 1) % 16)
  assertConsecutiveModulo(slowSegment.map(e => e.step), slowSegment[0].step)
  for (let i = 1; i < slowSegment.length; i += 1) {
    const delta = slowSegment[i].time - slowSegment[i - 1].time
    assert.ok(Math.abs(delta - slowDur) < 1e-9,
      `90bpm interval ${delta} !== ${slowDur}`)
  }
})

test('tempo changes while paused only update the duration; they schedule nothing', (t) => {
  const h = createHarness({ tempo: 120 })
  t.after(() => h.clock.destroy())
  h.clock.start()
  h.runFor(0.3)
  h.clock.pause()

  const scheduled = h.clock.stats.scheduledSteps
  const requests = h.rafRequests
  h.clock.setTempo(200)
  h.clock.setTempo(140)
  h.clock.setTempo(90)

  assert.equal(h.clock.tempo, 90)
  assert.equal(h.clock.stats.scheduledSteps, scheduled)
  assert.equal(h.rafRequests, requests, 'tempo changes must not start another frame loop')
  assert.equal(h.clock.loopActive, true, 'the single loop stays alive while paused')

  h.runFor(1.0) // frames keep pumping but remain idle
  assert.equal(h.clock.stats.scheduledSteps, scheduled)

  h.clock.resume()
  const resumeGeneration = h.clock.generation
  h.runFor(0.5)
  const seg = h.clock.stepHistory.filter(e => e.generation === resumeGeneration)
  assert.ok(seg.length >= 3)
  const dur = 60 / 90 / 4
  for (let i = 1; i < seg.length; i += 1) {
    const delta = seg[i].time - seg[i - 1].time
    assert.ok(Math.abs(delta - dur) < 1e-9,
      `post-pause 90bpm interval ${delta} !== ${dur}`)
  }
})

test('destroy cancels pending voices and tears down the loop', (t) => {
  const h = createHarness({ tempo: 120 })
  t.after(() => h.clock.destroy())
  h.clock.start()
  h.runFor(0.25)
  const nowAtDestroy = h.now

  h.clock.destroy()

  assert.equal(h.clock.loopActive, false)
  assert.equal(h.clock.pendingVoiceCount, 0)
  for (const v of h.voices) {
    if (v.startTime > nowAtDestroy + 1e-4) {
      assert.ok(v.canceled, 'pending voices must be cancelled on destroy')
    }
  }
  assert.ok(!activeStepClocks.has(h.clock))
})

test('a failing scheduleStep callback does not kill the loop', (t) => {
  let calls = 0
  const clock = new StepClock({
    tempo: 120,
    getAudioTime: () => 0.1,
    requestFrame: (cb) => { clock._testFrame = cb; return 1 },
    cancelFrame: () => {},
    scheduleStep: () => {
      calls += 1
      if (calls === 1) throw new Error('boom')
      return null
    }
  })
  t.after(() => clock.destroy())
  clock.start()
  assert.doesNotThrow(() => clock.tick())
  assert.ok(clock.stats.frames >= 1)
  clock.destroy()
})
