<template>
  <div id="mainMachine">
    <div id="title">
      TR-101
      <span class="smaller">A synth drum machine</span>
    </div>
    <div id="controls">
      <machine-button
        color="#B7C6D8"
        data-testid="play-button"
        :pressed="playing"
        @click="pausePlay"
      >Play</machine-button>
      <machine-button data-testid="random-steps" @click="randomizeSteps">Random steps</machine-button>
      <machine-button data-testid="random-drums" @click="randomizeDrums">Random Drums</machine-button>
      <machine-button data-testid="clear-steps" @click="clearSteps">Clear all</machine-button>
      <span class="knobLabel">Tempo</span>
      <knob
        v-model="tempo"
        data-testid="tempo-knob"
        min="60"
        max="220"
        style="position: relative; top: 31px;"
      />
    </div>
    <led
      v-for="(step,i) in stepCount"
      :key="`stepCount-${i}`"
      :data-testid="`led-${i}`"
      :data-step="i"
      :active="i==currentStep"
    ></led>
    <div id="knobTitles">
      <li class="knobLabel">Gain</li>
      <li class="knobLabel">Pitch</li>
      <li class="knobLabel">Length</li>
      <li class="knobLabel">Env</li>
      <li class="knobLabel">Noise</li>
      <li class="knobLabel">Mute</li>
    </div>
    <div v-for="(inst,i) in instrumentCount" :key="i">
      <step-button
        v-for="(step,j) in stepCount"
        :key="`instrumentCount-${j}`"
        :value="pattern[i][j].active"
        :highlight="currentStep==j"
        :data-testid="`step-${i}-${j}`"
        :data-instrument="i"
        :data-step="j"
        @input="val => pattern[i][j].active = val"
      ></step-button>
      <knob v-model="instruments[i].gain" min="0" max="0.9" :data-testid="`gain-knob-${i}`"></knob>
      <knob v-model="instruments[i].freq" min="60" max="8800" :data-testid="`freq-knob-${i}`"></knob>
      <knob v-model="instruments[i].decay" min="0.05" max="0.9" :data-testid="`decay-knob-${i}`"></knob>
      <knob v-model="instruments[i].endPitch" min="0.01" max="1" :data-testid="`endpitch-knob-${i}`"></knob>
      <knob v-model="instruments[i].sineNoiseMix" min="0.01" max="1" :data-testid="`mix-knob-${i}`"></knob>
      <machine-button
        color="#D8BCB7"
        :pressed="mutes[i]"
        :data-testid="`mute-button-${i}`"
        :data-instrument="i"
        style="float: right;"
        @click="mutes[i] = !mutes[i]"
      >m</machine-button>
    </div>
    <span class="knobLabel">Presets:</span>
    <machine-button
      v-for="(preset,k) in presets"
      :key="`presets-${k}`"
      color="#D8BCB7"
      :data-testid="`preset-${preset.name}`"
      @click="loadPreset(preset)"
    >{{ preset.name }}</machine-button>
  </div>
</template>

<script>
import { markRaw } from 'vue'
import _ from 'lodash'
import StepButton from './StepButton.vue'
import Knob from './Knob.vue'
import Led from './Led.vue'
import MachineButton from './MachineButton.vue'
import presets from '../presets'
import StepClock, { activeStepClocks } from '../audio/StepClock'

// ---------------------------------------------------------------------------
// Shared audio context + noise buffer (page-level singletons).
// ---------------------------------------------------------------------------
let audioContext

if (window.AudioContext) {
  audioContext = new AudioContext()
} else {
  // eslint-disable-next-line no-undef, new-cap
  audioContext = new webkitAudioContext()
}

const bufferSize = 2 * audioContext.sampleRate
const noiseBuffer = audioContext.createBuffer(1, bufferSize, audioContext.sampleRate)
const output = noiseBuffer.getChannelData(0)

for (let i = 0; i < bufferSize; i += 1) {
  output[i] = Math.random() * 2 - 1
}

/**
 * Ring buffer of scheduled voices for diagnostics and automated tests.
 * Entries are plain data so they survive Vue reactivity untouched.
 */
const NOTE_LOG_LIMIT = 1000
const noteLog = []
let noteLogId = 0

function pushNoteEvent (event) {
  const entry = { id: (noteLogId += 1), ...event }
  noteLog.push(entry)
  if (noteLog.length > NOTE_LOG_LIMIT) noteLog.shift()
  return entry
}

export default {
  name: 'Machine',
  components: { StepButton, Knob, Led, MachineButton },
  data () {
    return {
      pattern: [],
      stepCount: 16,
      instruments: [],
      currentStep: 0,
      mutes: [],
      playing: true,
      tempo: 120,
      presets,
      // The single shared beat clock. markRaw keeps the framework-agnostic
      // scheduler out of Vue's deep reactivity (it owns its own collections).
      clock: null,
      audioReady: false
    }
  },
  computed: {
    instrumentCount () {
      return this.instruments.length
    }
  },
  watch: {
    // Every tempo change (knob drag, preset load) flows through the same clock.
    tempo (value) {
      if (this.clock) this.clock.setTempo(value)
    }
  },
  mounted () {
    this.loadPreset(this.presets[0])
    if (!window.AudioContext) this.playing = false // Safari fix (webkitAudioContext)

    this.installDebugApi()

    // The single frame loop lives for the whole component lifetime; the
    // clock's `playing` flag gates scheduling. Start it unconditionally so the
    // legacy webkitAudioContext-only path (where `playing` is flipped false
    // above) still has a live loop for the first Play click.
    this.clock.playing = this.playing
    this.resumeAudioContext()
    this.clock.start()
    this.audioReady = true
  },
  beforeUnmount () {
    if (this.clock) {
      this.clock.destroy()
      this.clock = null
    }
    if (typeof window !== 'undefined' && window.__TR101__ && window.__TR101__.machine === this) {
      window.__TR101__.destroyed = true
    }
  },
  created () {
    // Add some instruments.
    for (let i = 0; i < 4; i += 1) {
      this.instruments.push({
        freq: 100,
        gain: 0.2,
        decay: 0.01,
        endPitch: 0.01,
        sineNoiseMix: 0.01
      })
      this.mutes.push(false)
      this.randomizeDrums()
    }

    // Create empty patterns.
    for (let i = 0; i < this.instrumentCount; i += 1) {
      this.pattern.push([])
      for (let j = 0; j < this.stepCount; j += 1) {
        this.pattern[i].push({ active: false })
      }
    }

    // One shared beat clock for the whole component lifetime. Play/pause and
    // tempo changes never instantiate another loop.
    this.clock = markRaw(new StepClock({
      stepCount: this.stepCount,
      tempo: this.tempo,
      playing: this.playing,
      getAudioTime: () => (audioContext ? audioContext.currentTime : 0),
      scheduleStep: (step, time) => this.handleScheduledStep(step, time),
      onCurrentStep: (step) => {
        this.currentStep = step
      }
    }))
  },
  methods: {
    resumeAudioContext () {
      if (audioContext && audioContext.state === 'suspended') {
        audioContext.resume().catch(() => { /* gesture may be required */ })
      }
    },
    pausePlay () {
      // A user gesture is the right moment to unlock the AudioContext.
      this.resumeAudioContext()
      const nextPlaying = this.clock.toggle()
      this.playing = nextPlaying
      this.playUiClick()
      pushNoteEvent({ type: 'toggle', playing: nextPlaying, step: this.clock.currentStep })
    },
    loadPreset (preset) {
      const loadedPreset = _.cloneDeep(preset)
      this.pattern = loadedPreset.pattern
      this.tempo = loadedPreset.tempo
      this.instruments = loadedPreset.instruments
      for (let i = 0; i < this.mutes.length; i += 1) {
        this.mutes[i] = false
      }
      // Apply immediately (the tempo watcher also fires for changed values,
      // but setTempo is a no-op when the value is unchanged and the second
      // call can never re-anchor twice).
      if (this.clock) this.clock.setTempo(this.tempo)
    },
    randomizeSteps () {
      for (let i = 0; i < this.pattern.length; i += 1) {
        for (let j = 0; j < this.pattern[i].length; j += 1) {
          this.pattern[i][j].active = (Math.random() > 0.5)
        }
      }
    },
    randomizeDrums () {
      for (const inst of this.instruments) {
        inst.freq = Math.random() * 3000 + 100
        inst.decay = Math.random() * 0.8 + 0.01
        inst.endPitch = Math.random() * 0.8 + 0.01
        inst.sineNoiseMix = Math.random() * 1 + 0.01
      }
    },
    clearSteps () {
      for (let i = 0; i < this.pattern.length; i += 1) {
        for (let j = 0; j < this.pattern[i].length; j += 1) {
          this.pattern[i][j].active = false
        }
      }
      for (let i = 0; i < this.mutes.length; i += 1) {
        this.mutes[i] = false
      }
    },
    /**
     * Called by the clock once per scheduled 16th step. Schedules every active,
     * unmuted instrument on that step and returns a composite handle that
     * cancels all of the step's voices when the timeline is invalidated.
     */
    handleScheduledStep (step, startTime) {
      const handles = []
      for (let i = 0; i < this.instrumentCount; i += 1) {
        if (this.mutes[i]) continue
        const cell = this.pattern[i] && this.pattern[i][step]
        const instrument = this.instruments[i]
        if (!cell || !cell.active || !instrument) continue
        if (!(instrument.gain > 0)) continue // Gain knob at zero is silent.
        const handle = this.scheduleNote(instrument, startTime, { instrument: i, step })
        if (handle) handles.push(handle)
      }
      if (handles.length === 0) return null
      return {
        startTime,
        cancel () {
          for (const handle of handles) {
            try { handle.cancel() } catch { /* node already gone */ }
          }
        }
      }
    },
    scheduleNote (instrument, startTime, meta = {}) {
      const osc = audioContext.createOscillator()
      const mainGainNode = audioContext.createGain()
      const whiteNoise = audioContext.createBufferSource()

      const oscVol = audioContext.createGain()
      osc.connect(oscVol)
      oscVol.gain.setValueAtTime((1 - instrument.sineNoiseMix) * 2, startTime)
      oscVol.connect(mainGainNode)
      mainGainNode.connect(audioContext.destination)
      osc.start(startTime)
      osc.stop(startTime + instrument.decay)
      osc.frequency.setValueAtTime(instrument.freq, startTime)
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(instrument.freq * instrument.endPitch, 0.0001),
        startTime + instrument.decay
      )

      const noiseVol = audioContext.createGain()
      whiteNoise.buffer = noiseBuffer
      whiteNoise.loop = true
      whiteNoise.connect(noiseVol)
      noiseVol.gain.setValueAtTime(instrument.sineNoiseMix * 2, startTime)
      noiseVol.connect(mainGainNode)
      whiteNoise.start(startTime)
      whiteNoise.stop(startTime + instrument.decay)
      mainGainNode.gain.setValueAtTime(instrument.gain, startTime)
      mainGainNode.gain.exponentialRampToValueAtTime(0.01, startTime + instrument.decay)

      const entry = pushNoteEvent({
        type: 'note',
        step: meta.step,
        instrument: meta.instrument,
        startTime,
        generation: this.clock ? this.clock.generation : 0,
        canceled: false,
        ended: false
      })

      let disposed = false
      const nodes = [osc, oscVol, mainGainNode, whiteNoise, noiseVol]

      const cleanup = () => {
        if (disposed) return
        disposed = true
        entry.ended = true
        for (const node of nodes) {
          try { node.disconnect() } catch { /* already disconnected */ }
        }
        this._unregisterVoice(handle)
      }

      // Release the graph as soon as the sources finish (A6: no node leaks).
      try {
        osc.onended = cleanup
        whiteNoise.onended = cleanup
      } catch { /* older engines */ }

      const handle = {
        entry,
        startTime,
        cancel () {
          if (disposed) return
          entry.canceled = true
          // Disconnecting the master gain guarantees a pending voice can never
          // sound even if the source start has already been queued.
          try { mainGainNode.disconnect() } catch { /* noop */ }
          try { osc.stop() } catch { /* not started / already stopped */ }
          try { whiteNoise.stop() } catch { /* not started / already stopped */ }
          cleanup()
        }
      }
      this._registerVoice(handle)
      return handle
    },
    /** Short, fully cleaned-up UI click for the Play/Pause button. */
    playUiClick () {
      try {
        const now = audioContext.currentTime
        const osc = audioContext.createOscillator()
        const gain = audioContext.createGain()
        osc.type = 'square'
        gain.gain.setValueAtTime(0.06, now)
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05)
        osc.connect(gain)
        gain.connect(audioContext.destination)
        osc.start(now)
        osc.stop(now + 0.06)
        osc.onended = () => {
          try { osc.disconnect() } catch { /* noop */ }
          try { gain.disconnect() } catch { /* noop */ }
        }
      } catch { /* audio unavailable; toggling still works */ }
    },
    _registerVoice (handle) {
      if (!this._liveVoices) this._liveVoices = new Set()
      this._liveVoices.add(handle)
    },
    _unregisterVoice (handle) {
      if (this._liveVoices) this._liveVoices.delete(handle)
    },
    /**
     * Test/automation surface. Exposed as `window.__TR101__` so the browser
     * acceptance suite and any external verification can inspect the shared
     * clock deterministically. Intentionally read-mostly plus a few helpers
     * that exercise the same code paths as the UI.
     */
    installDebugApi () {
      const machine = this
      window.__TR101__ = {
        version: 2,
        machine,
        get clock () { return machine.clock },
        get audioContext () { return audioContext },
        get noteLog () { return noteLog },
        get activeClockCount () { return activeStepClocks.size },
        get liveVoiceCount () { return machine._liveVoices ? machine._liveVoices.size : 0 },
        getState () {
          const clock = machine.clock
          return {
            playing: machine.playing,
            currentStep: machine.currentStep,
            tempo: machine.tempo,
            mutes: machine.mutes.slice(),
            pattern: machine.pattern.map(row => row.map(cell => cell.active)),
            clockId: clock ? clock.id : null,
            loopActive: clock ? clock.loopActive : false,
            disposed: clock ? clock._disposed : true,
            generation: clock ? clock.generation : 0,
            pendingVoices: clock ? clock.pendingVoiceCount : 0,
            activeClockCount: activeStepClocks.size,
            liveVoiceCount: machine._liveVoices ? machine._liveVoices.size : 0,
            stats: clock ? { ...clock.stats } : null,
            stepHistory: clock ? clock.stepHistory.slice(-200) : []
          }
        },
        pause () { if (machine.playing) machine.pausePlay() },
        play () { if (!machine.playing) machine.pausePlay() },
        setTempo (value) {
          machine.tempo = value
          if (machine.clock) machine.clock.setTempo(value)
        },
        setStep (instrument, step, active) {
          if (machine.pattern[instrument] && machine.pattern[instrument][step]) {
            machine.pattern[instrument][step].active = !!active
          }
        },
        setAllSteps (active) {
          for (let i = 0; i < machine.pattern.length; i += 1) {
            for (let j = 0; j < machine.stepCount; j += 1) {
              machine.pattern[i][j].active = !!active
            }
          }
        },
        setInstrument (instrument, patch) {
          if (machine.instruments[instrument]) Object.assign(machine.instruments[instrument], patch)
        },
        resumeAudio () { return machine.resumeAudioContext() }
      }
    }
  }
}
</script>

<style scoped>
  #title{
    font-size: 30px;
    color: #555;
    font-weight: bold;
  }

  #title .smaller{
    font-size: 12px;
    font-weight: normal;
  }

  #mainMachine{
    margin: 0 auto;
    margin-top: 50px;
  }
  #knobTitles{
    display: inline-block;
    margin-left: 6px;
  }

  #controls{
    text-align: left;
  }

  .knobLabel{
    display: inline-block;
    font-size: 12px;
    margin: 0px 7px;
    color: #666;
  }
</style>
