/**
 * Browser-side scenarios for `offline-export.test.mjs`.
 *
 * Everything here runs inside Chromium (Web Audio API is not available in
 * Node). Each `runXxx` function returns a list of { name, ok, detail } checks.
 * All checks operate on the WAV header bytes and decoded samples, not on
 * implementation internals, so they verify the actual exported audio.
 */

const SAMPLE_RATE = 44100

function sec(n) { return Math.floor(n * SAMPLE_RATE) }

function makeSine(seconds, amplitude = 0.4, frequency = 330) {
  const length = Math.floor(SAMPLE_RATE * seconds)
  const buffer = new AudioBuffer({ length, numberOfChannels: 1, sampleRate: SAMPLE_RATE })
  const data = buffer.getChannelData(0)
  for (let i = 0; i < length; i++) data[i] = amplitude * Math.sin(2 * Math.PI * frequency * i / SAMPLE_RATE)
  return buffer
}

function makeMono(buffer) {
  const mono = new AudioBuffer({ length: buffer.length, numberOfChannels: 1, sampleRate: buffer.sampleRate })
  mono.getChannelData(0).set(buffer.getChannelData(0))
  return mono
}

async function fetchDecoded(ctx) {
  const res = await fetch('/test/assets/audio.mp3')
  const ab = await res.arrayBuffer()
  return ctx.decodeAudioData(ab)
}

async function parseWav(blob) {
  const buf = await blob.arrayBuffer()
  const dv = new DataView(buf)
  const riff = String.fromCharCode(...new Uint8Array(buf, 0, 4))
  const wave = String.fromCharCode(...new Uint8Array(buf, 8, 4))
  const channels = dv.getUint16(22, true)
  const sampleRate = dv.getUint32(24, true)
  const byteRate = dv.getUint32(28, true)
  const blockAlign = dv.getUint16(32, true)
  const bits = dv.getUint16(34, true)
  const dataSize = dv.getUint32(40, true)
  const frames = dataSize / (channels * bits / 8)
  const chans = []
  for (let ch = 0; ch < channels; ch++) chans.push(new Float32Array(frames))
  const stride = channels * 2
  for (let f = 0; f < frames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      chans[ch][f] = dv.getInt16(44 + f * stride + ch * 2, true) / 32768
    }
  }
  function rms(ch, from, to) {
    const a = chans[ch]
    let sum = 0, n = 0
    for (let i = Math.max(0, from); i < Math.min(to, a.length); i++) { sum += a[i] * a[i]; n++ }
    return n ? Math.sqrt(sum / n) : 0
  }
  function peak(ch, from, to) {
    const a = chans[ch]
    let max = 0
    for (let i = Math.max(0, from); i < Math.min(to, a.length); i++) max = Math.max(max, Math.abs(a[i]))
    return max
  }
  function maxDiff(a, b, from, to) {
    let max = 0
    for (let i = Math.max(0, from); i < Math.min(to, a.length, b.length); i++) max = Math.max(max, Math.abs(a[i] - b[i]))
    return max
  }
  return { riff, wave, channels, sampleRate, byteRate, blockAlign, bits, dataSize, frames, duration: frames / sampleRate, data: chans, rms, peak, maxDiff }
}

async function exportOnce(ctx) {
  const blob = await MA.exportOfflineAudio(ctx)
  return { blob, wav: await parseWav(blob) }
}

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail })
  return ok
}

/** Requirement 1: the WAV must use the real channel count, not forced stereo. */
window.runAcceptance = async function () {
  checks.length = 0
  {
    const ctx = MA.createOfflineAudioContext(6, 1)
    const a = MA.createAudio(makeSine(3), ctx)
    a.set({ db: 0 })
    a.start(0)
    const { wav } = await exportOnce(ctx)
    check('mono context renders a mono WAV', wav.riff === 'RIFF' && wav.wave === 'WAVE' && wav.channels === 1, { channels: wav.channels })
    check('mono WAV block align matches one channel', wav.blockAlign === 2 && wav.byteRate === wav.sampleRate * 2, { blockAlign: wav.blockAlign, byteRate: wav.byteRate })
    check('mono duration matches render length', Math.abs(wav.duration - 6) < 0.01, { duration: wav.duration })
    check('mono samples are non-silent', wav.rms(0, sec(1), sec(2)) > 0.1, { rms: wav.rms(0, sec(1), sec(2)) })
  }
  {
    // Stereo render must contain two genuinely different channels, proving the
    // writer interleaves both channels instead of copying channel 0.
    const ctx = MA.createOfflineAudioContext(6, 2)
    const a = MA.createAudio(makeSine(3, 0.5, 440), ctx)
    a.set({ db: 0, pan: -1 })
    const b = MA.createAudio(makeSine(3, 0.5, 660), ctx)
    b.set({ db: 0, pan: 1 })
    a.start(0)
    b.start(0)
    const { wav } = await exportOnce(ctx)
    check('stereo WAV reports 2 channels', wav.channels === 2, { channels: wav.channels })
    const diff = wav.maxDiff(wav.data[0], wav.data[1], 0, wav.frames)
    check('stereo channels are distinct', diff > 0.01, { maxDiff: diff })
  }

  // Requirement 2: per-instance parameters land on that instance's own chain.
  await (async () => {
    // Levels stay below full scale so 16-bit output never clips and A+B
    // superposition is exact.
    const ctxA = MA.createOfflineAudioContext(5, 1)
    const aA = MA.createAudio('/test/assets/audio.mp3', ctxA)
    aA.set({ db: -6, noiseReduction: false })
    await aA.load()
    aA.start(0)
    const resA = await exportOnce(ctxA)

    const ctxB = MA.createOfflineAudioContext(5, 1)
    const aB = MA.createAudio('/test/assets/audio.mp3', ctxB)
    aB.set({ db: -18, noiseReduction: false })
    await aB.load()
    aB.start(0)
    const resB = await exportOnce(ctxB)

    const ctxM = MA.createOfflineAudioContext(5, 1)
    const aM = MA.createAudio('/test/assets/audio.mp3', ctxM)
    aM.set({ db: -6, noiseReduction: false })
    await aM.load()
    aM.start(0)
    const bM = MA.createAudio('/test/assets/audio.mp3', ctxM)
    bM.set({ db: -18, noiseReduction: false })
    await bM.load()
    bM.start(0)
    const resM = await exportOnce(ctxM)

    const aRms = resA.wav.rms(0, sec(1), sec(4))
    const bRms = resB.wav.rms(0, sec(1), sec(4))
    check('each instance renders non-silent audio', aRms > 0.01 && bRms > 0.01, { aRms, bRms })

    const ratioDb = 20 * Math.log10(bRms / aRms)
    check('db set before load is applied to its own chain', Math.abs(ratioDb - (-12)) < 1, { measuredDb: ratioDb })

    const sum = new Float32Array(resA.wav.frames)
    let peakSum = 0
    for (let i = 0; i < sum.length; i++) {
      sum[i] = resA.wav.data[0][i] + resB.wav.data[0][i]
      peakSum = Math.max(peakSum, Math.abs(sum[i]))
    }
    check('test levels avoid clipping', peakSum < 0.99, { peakSum })
    const superpositionDiff = resM.wav.maxDiff(resM.wav.data[0], sum, 0, resM.wav.frames)
    check('mix equals A+B (per-instance chains do not crosstalk)', superpositionDiff < 0.001, { maxDiff: superpositionDiff })
  })()
  await (async () => {
    // Noise reduction on one instance must not unplug the other one: the
    // shared destination node must never be disconnected by a reconnect.
    const ctxA = MA.createOfflineAudioContext(5, 1)
    const aA = MA.createAudio('/test/assets/audio.mp3', ctxA)
    await aA.load()
    aA.set({ db: 0, noiseReduction: false })
    aA.start(0)
    const resA = await exportOnce(ctxA)

    const ctxM = MA.createOfflineAudioContext(5, 1)
    const plain = MA.createAudio('/test/assets/audio.mp3', ctxM)
    await plain.load()
    plain.set({ db: 0, noiseReduction: false })
    const nr = MA.createAudio('/test/assets/audio.mp3', ctxM)
    await nr.load()
    nr.set({ db: 0, noiseReduction: true })
    plain.start(0)
    nr.start(0)
    const resM = await exportOnce(ctxM)

    const plainRms = resA.wav.rms(0, sec(1), sec(4))
    const mixRms = resM.wav.rms(0, sec(1), sec(4))
    check('a noise-reducing sibling does not silence the other instance', mixRms > plainRms * 0.9, { plainRms, mixRms })
  })()
  await (async () => {
    // fadeIn / fadeOut are anchored to the offline timeline, not to the whole
    // decoded buffer duration.
    const ctx = MA.createOfflineAudioContext(6, 1)
    const a = MA.createAudio(makeSine(6, 0.5, 440), ctx)
    a.set({ db: 0, fadeIn: 2, fadeOut: 2 })
    a.start(0)
    const { wav } = await exportOnce(ctx)
    const midRms = wav.rms(0, sec(2), sec(4))
    const startRms = wav.rms(0, sec(0.05), sec(0.15))
    const endRms = wav.rms(0, sec(5.5), sec(6))
    check('fadeIn ramps up from the start', startRms < midRms * 0.1, { startRms, midRms })
    check('fadeOut is anchored to the offline timeline', endRms < midRms * 0.1, { midRms, endRms })
  })()
  await (async () => {
    // noiseReduction only affects the instance it is set on.
    const ctxA = MA.createOfflineAudioContext(6, 1)
    const mp3A = await fetchDecoded(ctxA)
    const aAlone = MA.createAudio(makeMono(mp3A), ctxA)
    aAlone.set({ db: 0, noiseReduction: false })
    aAlone.start(0)
    const resA = await exportOnce(ctxA)

    const ctxB = MA.createOfflineAudioContext(6, 1)
    const mp3B = await fetchDecoded(ctxB)
    const bAlone = MA.createAudio(makeMono(mp3B), ctxB)
    bAlone.set({ db: 0, noiseReduction: true })
    bAlone.start(0)
    const resB = await exportOnce(ctxB)

    const ctxM = MA.createOfflineAudioContext(6, 1)
    const mp3M = await fetchDecoded(ctxM)
    const aMix = MA.createAudio(makeMono(mp3M), ctxM)
    aMix.set({ db: 0, noiseReduction: false })
    const bMix = MA.createAudio(makeMono(mp3M), ctxM)
    bMix.set({ db: 0, noiseReduction: true })
    aMix.start(0)
    bMix.start(0)
    const resM = await exportOnce(ctxM)

    const rmsA = resA.wav.rms(0, 0, resA.wav.frames)
    const rmsB = resB.wav.rms(0, 0, resB.wav.frames)
    check('noiseReduction changes the instance it is set on', rmsB < rmsA * 0.9, { rmsA, rmsB })

    const sum = new Float32Array(resA.wav.frames)
    let peakSum = 0
    for (let i = 0; i < sum.length; i++) {
      sum[i] = resA.wav.data[0][i] + resB.wav.data[0][i]
      peakSum = Math.max(peakSum, Math.abs(sum[i]))
    }
    check('noiseReduction mix avoids clipping', peakSum < 0.99, { peakSum })
    const superpositionDiff = resM.wav.maxDiff(resM.wav.data[0], sum, 0, resM.wav.frames)
    check('noiseReduction does not leak onto the other instance', superpositionDiff < 0.001, { maxDiff: superpositionDiff })
  })()

  // Requirement 3: a not-yet-loaded instance may never silently render empty.
  {
    const ctx = MA.createOfflineAudioContext(6, 1)
    MA.createAudio('/test/assets/audio.mp3', ctx) // deliberately never loaded
    let thrown = null
    try { await MA.exportOfflineAudio(ctx) } catch (e) { thrown = String(e && e.message || e) }
    check('exporting an unloaded instance reports an error', !!thrown, { error: thrown })
    check('error message explains the cause', !!thrown && /load/i.test(thrown), { error: thrown })
  }
  {
    const ctx = MA.createOfflineAudioContext(6)
    const a = MA.createAudio('/test/assets/audio.mp3', ctx)
    a.set({ db: -20, fadeIn: 1 })
    const pending = a.load() // not awaited; export must wait for it
    a.start(0)
    const { wav } = await exportOnce(ctx)
    check('export waits for an in-flight load', wav.rms(0, sec(1), sec(2)) > 0.005, { rms: wav.rms(0, sec(1), sec(2)) })
    await pending
  }

  // Per-instance db set before start stays on its own instance.
  {
    const ctx = MA.createOfflineAudioContext(6, 1)
    const sine = makeSine(6, 0.5)
    const a = MA.createAudio(sine, ctx)
    a.set({ db: -20 })
    const b = MA.createAudio(sine, ctx)
    b.set({ db: 0 })
    a.start(0)
    b.start(0)
    const { wav } = await exportOnce(ctx)

    const ctxB = MA.createOfflineAudioContext(6, 1)
    const bSolo = MA.createAudio(sine, ctxB)
    bSolo.set({ db: 0 })
    bSolo.start(0)
    const solo = await exportOnce(ctxB)
    const gainDb = 20 * Math.log10(wav.rms(0, sec(3), sec(5)) / solo.wav.rms(0, sec(3), sec(5)))
    const expectedDb = 20 * Math.log10(1 + Math.pow(10, -20 / 20))
    check('per-instance db set before start stays on its own instance', Math.abs(gainDb - expectedDb) < 0.5, { gainDb, expectedDb })
  }

  // Requirement 4: resources released, repeat export does not stack nodes.
  {
    const ctx = MA.createOfflineAudioContext(6, 1)
    const a = MA.createAudio(makeSine(6, 0.5, 440), ctx)
    a.set({ db: 0 })
    a.start(0)
    const first = await exportOnce(ctx)
    let second = null
    let error = null
    try { second = await exportOnce(ctx) } catch (e) { error = String(e && e.message || e) }
    check('a second export of the same context does not throw', !error, { error })
    const repeatDiff = second ? second.wav.maxDiff(second.wav.data[0], first.wav.data[0], 0, first.wav.frames) : null
    check('a second export returns the same mix, no node stacking', !!second && repeatDiff === 0, { maxDiff: repeatDiff })
    check('the offline context is released after export', ctx.state === 'closed', { state: ctx.state })
  }

  return checks
}

/** The acceptance recipe from the task: two audio.mp3 instances, different db. */
window.runMp3Mix = async function () {
  checks.length = 0

  const ctx = MA.createOfflineAudioContext(5, 1)
  const loud = MA.createAudio('/test/assets/audio.mp3', ctx)
  await loud.load()
  loud.set({ db: 0, fadeIn: 0, fadeOut: 0, noiseReduction: false })
  loud.start(0)

  const quiet = MA.createAudio('/test/assets/audio.mp3', ctx)
  await quiet.load()
  quiet.set({ db: -12, fadeIn: 0, fadeOut: 0, noiseReduction: false })
  quiet.start(0)

  const wav = await exportOnce_andSkip(ctx)
  check('mp3 mix: mono source stays mono', wav.channels === 1, { channels: wav.channels })
  check('mp3 mix: duration follows the offline length', Math.abs(wav.duration - 5) < 0.01, { duration: wav.duration })

  const ctxSolo = MA.createOfflineAudioContext(5, 1)
  const solo = MA.createAudio('/test/assets/audio.mp3', ctxSolo)
  await solo.load()
  solo.set({ db: 0, fadeIn: 0, fadeOut: 0, noiseReduction: false })
  solo.start(0)
  const soloWav = await exportOnce_andSkip(ctxSolo)

  const from = sec(1), to = sec(4)
  const mixRms = wav.rms(0, from, to)
  const soloRms = soloWav.rms(0, from, to)
  const gainDb = 20 * Math.log10(mixRms / soloRms)
  const expectedDb = 20 * Math.log10(1 + Math.pow(10, -12 / 20))
  check('mp3 mix: overlap amplitude matches the two db settings', Math.abs(gainDb - expectedDb) < 0.5, { mixRms, soloRms, gainDb, expectedDb })

  // A later-starting second instance contributes to the overlap only.
  const ctxOffset = MA.createOfflineAudioContext(5, 1)
  const first = MA.createAudio('/test/assets/audio.mp3', ctxOffset)
  await first.load()
  first.set({ db: 0 })
  first.start(0)
  const second = MA.createAudio('/test/assets/audio.mp3', ctxOffset)
  await second.load()
  second.set({ db: -6 })
  second.start(2)
  const offsetWav = await exportOnce_andSkip(ctxOffset)
  check('mp3 mix: a later-starting instance contributes to the overlap', offsetWav.rms(0, sec(2.5), sec(4.5)) > soloWav.rms(0, sec(2.5), sec(4.5)) * 1.001, {
    offsetMixRms: offsetWav.rms(0, sec(2.5), sec(4.5)),
    soloRms: soloWav.rms(0, sec(2.5), sec(4.5)),
  })
  check('mp3 mix: the late instance does not alter the solo lead-in', Math.abs(offsetWav.rms(0, sec(0.2), sec(1.8)) / soloWav.rms(0, sec(0.2), sec(1.8)) - 1) < 0.02, {
    leadInRatio: offsetWav.rms(0, sec(0.2), sec(1.8)) / soloWav.rms(0, sec(0.2), sec(1.8)),
  })

  return checks
}

async function exportOnce_andSkip(ctx) {
  const blob = await MA.exportOfflineAudio(ctx)
  return parseWav(blob)
}

window.runStartBeforeLoad = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio('/test/assets/audio.mp3', ctx)
  a.set({ db: 0 })
  a.start(0) // buffer is still null here
  await a.load()
  const wav = await exportOnce_andSkip(ctx)
  check('start before load still produces audio', wav.rms(0, sec(1), sec(2)) > 0.05, { rms: wav.rms(0, sec(1), sec(2)) })
  return checks
}

window.runBufferInput = async function () {
  checks.length = 0
  const buf = makeSine(4)
  const ctxRef = MA.createOfflineAudioContext(4, 1)
  const ref = MA.createAudio(buf, ctxRef)
  ref.set({ db: 0 })
  ref.start(0)
  const refWav = await exportOnce_andSkip(ctxRef)

  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio(buf, ctx)
  a.set({ db: -6 })
  a.start(0)
  const wav = await exportOnce_andSkip(ctx)
  check('AudioBuffer input renders without load()', wav.rms(0, sec(1), sec(2)) > 0.05, { rms: wav.rms(0, sec(1), sec(2)) })
  const ratio = wav.rms(0, sec(1), sec(2)) / refWav.rms(0, sec(1), sec(2))
  check('AudioBuffer input honours db', Math.abs(ratio - Math.pow(10, -6 / 20)) < 0.01, { ratio, expectedRatio: Math.pow(10, -6 / 20) })
  return checks
}

window.runLoadFailure = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio('/test/assets/does-not-exist.mp3', ctx)
  a.start(0)
  let loadError = null
  try { await a.load() } catch (e) { loadError = String(e && e.message || e) }
  let exportError = null
  try { await MA.exportOfflineAudio(ctx) } catch (e) { exportError = String(e && e.message || e) }
  check('failed load rejects the load promise', !!loadError, { loadError })
  check('failed load makes the export report an error', !!exportError, { exportError })
  return checks
}

window.runAutoStart = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio('/test/assets/audio.mp3', ctx)
  await a.load()
  a.set({ db: 0 })
  // no a.start()
  const wav = await exportOnce_andSkip(ctx)
  check('loaded-but-not-started instance is still mixed in', wav.rms(0, sec(1), sec(2)) > 0.05, { rms: wav.rms(0, sec(1), sec(2)) })
  return checks
}

window.runEmptyContext = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(2, 1)
  const wav = await exportOnce_andSkip(ctx)
  check('empty context exports a valid mono WAV', wav.channels === 1 && Math.abs(wav.duration - 2) < 0.01, { channels: wav.channels, duration: wav.duration })
  check('empty context output is silent', wav.peak(0, 0, wav.frames) === 0, { peak: wav.peak(0, 0, wav.frames) })
  return checks
}

window.runPublicApi = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio('/test/assets/audio.mp3', ctx)
  await a.load()
  check('load builds the chain', Array.isArray(a.processors) && a.processors.length > 0, { count: a.processors.length })
  a.set({ db: -6, pan: 0.2, playbackRate: 1 })
  check('get returns the values that were set', a.get('db') === -6 && Math.abs(a.get('pan') - 0.2) < 1e-6, { db: a.get('db'), pan: a.get('pan') })
  a.start(0)
  const wav = await exportOnce_andSkip(ctx)
  check('render produced audio', wav.rms(0, sec(1), sec(2)) > 0.01, { rms: wav.rms(0, sec(1), sec(2)) })
  return checks
}

window.runReleaseIsolation = async function () {
  checks.length = 0
  const ctx = MA.createOfflineAudioContext(4, 1)
  const a = MA.createAudio('/test/assets/audio.mp3', ctx)
  await a.load()
  a.set({ db: 0 })
  a.start(0)
  const wav = await exportOnce_andSkip(ctx)
  check('export succeeded', wav.rms(0, sec(1), sec(2)) > 0.01, { rms: wav.rms(0, sec(1), sec(2)) })
  check('context closed', ctx.state === 'closed', { state: ctx.state })

  // A fresh context after a previous export must keep working.
  const ctx2 = MA.createOfflineAudioContext(4, 1)
  const b = MA.createAudio('/test/assets/audio.mp3', ctx2)
  await b.load()
  b.set({ db: -6 })
  b.start(0)
  const wav2 = await exportOnce_andSkip(ctx2)
  check('a second, independent context still renders', wav2.rms(0, sec(1), sec(2)) > 0.01, { rms: wav2.rms(0, sec(1), sec(2)) })
  return checks
}
