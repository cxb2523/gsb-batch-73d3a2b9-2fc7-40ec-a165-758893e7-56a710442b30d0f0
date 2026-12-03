//
// Voice - a single polyphonic synthesizer voice.
//
// Every held key owns exactly one Voice. A voice contains its own three
// oscillators, its own low-pass filter, its own VCA and its own
// ADSR + gate envelope sources, so two voices can never retune or retrigger
// each other. Voices are created by the VoiceManager, returned to the pool
// on note-off and recycled when the polyphony limit is reached.
//

import { Vco } from './vco';
import { Lpf } from './lpf';
import { Vca } from './vca';
import { Adsr } from './adsr';
import { Gate } from './gate';
import { ModType } from './mod-type';
import {
  OscillatorConfig,
  EnvelopeConfig,
  FilterConfig,
  FILTER_EG_MOD_GAIN,
  FILTER_LFO_MOD_GAIN
} from './synth-config';

/** Everything a Voice needs to start sounding a note. */
export interface VoiceNoteRequest {
  /** Keyboard note index (0..12) this voice is assigned to. */
  note: number;
  /** Resolved frequencies (Hz) for VCO 1..3. */
  frequencies: [number, number, number];
  /** Shared panel configuration for the three oscillator sections. */
  oscillators: [OscillatorConfig, OscillatorConfig, OscillatorConfig];
  /** Shared ADSR panel values (milliseconds / 0..1 sustain). */
  envelope: EnvelopeConfig;
  /** Shared filter panel values and current filter modulation mode. */
  filter: FilterConfig;
  /** Current VCA gating mode (ModType.gate or ModType.eg). */
  ampPatch: ModType;
}

export interface VoiceOptions {
  /** Node the voice's VCA output is connected to (defaults to destination). */
  output?: AudioNode;
  /** Shared global LFO output, routed to the filter / oscillator mod inputs. */
  lfoOutput?: AudioNode;
}

export class Voice {
  readonly vcos: [Vco, Vco, Vco];
  readonly lpf: Lpf;
  readonly vca: Vca;
  readonly adsr: Adsr;
  readonly gate: Gate;

  /** The keyboard note currently assigned to this voice (-1 when idle). */
  note: number = -1;

  private ampPatch: ModType = ModType.gate;
  private filterPatch: ModType = ModType.none;
  private readonly lfoOutput?: AudioNode;
  private disposed = false;

  constructor(private context: AudioContext, options: VoiceOptions = {}) {
    this.lfoOutput = options.lfoOutput;
    const output = options.output ? options.output : context.destination;

    this.vcos = [new Vco(context), new Vco(context), new Vco(context)];
    this.lpf = new Lpf(context);
    this.vca = new Vca(context);
    this.adsr = new Adsr(context);
    this.gate = new Gate(context);

    // Signal chain: 3 oscillators -> per-voice filter -> per-voice VCA -> bus.
    for (const vco of this.vcos) {
      vco.output.connect(this.lpf.input);
      // The shared LFO is permanently wired to the pitch-modulation input of
      // every oscillator; the per-VCO "lfo" toggle controls the mod gain.
      if (this.lfoOutput) {
        this.lfoOutput.connect(vco.modIn);
      }
    }
    this.lpf.output.connect(this.vca.input);
    this.vca.output.connect(output);
  }

  /**
   * Assign a note to this voice, apply all current panel settings and start
   * the envelopes. Safe to call on a freshly created or recycled voice.
   */
  noteOn(request: VoiceNoteRequest): void {
    this.note = request.note;

    this.vcos.forEach((vco, index) => {
      const config = request.oscillators[index];
      vco.type = config.type;
      vco.detune = config.detune;
      vco.gain = config.gain;
      vco.frequency = request.frequencies[index];
      vco.modIn.gain.value = config.lfoMod ? 1.0 : 0.0;
    });

    this.applyFilterParams(request.filter);
    this.applyEnvelope(request.envelope);

    // Re-establish modulation routing from the current global modes so a
    // recycled voice can never inherit an old patch.
    this.applyAmpPatch(request.ampPatch);
    this.applyFilterPatch(request.filter.patch);

    // Trigger the envelopes after routing is in place.
    this.adsr.triggerOn();
    this.gate.triggerOn();
  }

  /**
   * Release the voice for its current note. The ADSR runs its release tail
   * (or the gate closes immediately in gate mode); the voice stays in the
   * pool and may be reallocated.
   */
  noteOff(): void {
    this.adsr.triggerOff();
    this.gate.triggerOff();
  }

  /**
   * Immediately force the voice silent. Used before a recycled voice is
   * handed to a new note when the polyphony limit is exceeded: no scheduled
   * release tail or held gate may keep the evicted voice audible.
   */
  silence(): void {
    const now = this.context.currentTime;
    this.adsr.output.offset.cancelScheduledValues(now);
    this.adsr.output.offset.setValueAtTime(0, now);
    this.gate.output.offset.cancelScheduledValues(now);
    this.gate.output.offset.setValueAtTime(0, now);
    this.note = -1;
  }

  /**
   * Switch the VCA modulation source for this voice. Both candidate sources
   * are detached first, so after the call the VCA gain is patched to exactly
   * the requested source and no voice can remain attached to the old one.
   */
  applyAmpPatch(mode: ModType): void {
    if (mode !== ModType.gate && mode !== ModType.eg) {
      return;
    }
    // Detach every possible source from the VCA gain parameter.
    this.gate.output.disconnect(this.vca.gain);
    this.adsr.output.disconnect(this.vca.gain);

    if (mode === ModType.gate) {
      this.gate.output.connect(this.vca.gain);
    } else {
      this.adsr.output.connect(this.vca.gain);
    }
    this.ampPatch = mode;
    this.vca.patch = mode;
  }

  /** Current VCA routing mode. */
  getAmpPatch(): ModType {
    return this.ampPatch;
  }

  /**
   * Switch the filter modulation source for this voice. As with the VCA,
   * all candidate sources are disconnected before the new one is connected.
   */
  applyFilterPatch(mode: ModType): void {
    const lfoOutput = this.lfoOutput;
    // Detach every possible modulation source from the filter mod gain param.
    this.adsr.output.disconnect(this.lpf.mod.gain);
    if (lfoOutput) {
      lfoOutput.disconnect(this.lpf.mod.gain);
    }

    switch (mode) {
      case ModType.eg:
        this.lpf.mod.gain.value = FILTER_EG_MOD_GAIN;
        this.adsr.output.connect(this.lpf.mod.gain);
        break;
      case ModType.lfo:
        this.lpf.mod.gain.value = FILTER_LFO_MOD_GAIN;
        if (lfoOutput) {
          lfoOutput.connect(this.lpf.mod.gain);
        }
        break;
      case ModType.none:
      default:
        // Fixed cutoff: mod gain is unity and no mod source is attached.
        this.lpf.mod.gain.value = 1;
        break;
    }
    this.filterPatch = mode;
    this.lpf.patch = mode;
  }

  /** Current filter routing mode. */
  getFilterPatch(): ModType {
    return this.filterPatch;
  }

  /** Push a live oscillator configuration update (type/detune/level/LFO). */
  applyOscConfig(index: number, config: OscillatorConfig): void {
    const vco = this.vcos[index];
    if (!vco) {
      return;
    }
    vco.type = config.type;
    vco.detune = config.detune;
    vco.gain = config.gain;
    vco.modIn.gain.value = config.lfoMod ? 1.0 : 0.0;
  }

  /** Retune one oscillator (used when the octave knob moves on held notes). */
  setOscFrequency(index: number, frequency: number): void {
    const vco = this.vcos[index];
    if (vco) {
      vco.frequency = frequency;
    }
  }

  /** Push live ADSR panel values; they take effect on the next ramp. */
  applyEnvelope(config: EnvelopeConfig): void {
    this.adsr.attack = config.attack;
    this.adsr.decay = config.decay;
    this.adsr.sustain = config.sustain;
    this.adsr.release = config.release;
  }

  /** Push live cutoff/resonance panel values. */
  applyFilterParams(config: FilterConfig): void {
    this.lpf.cutOff = config.cutoff;
    this.lpf.peak = config.peak;
  }

  /** Stop all oscillators and disconnect the voice's nodes. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.silence();
    for (const vco of this.vcos) {
      try {
        vco.stop();
      } catch {
        // A stub or already-stopped oscillator may reject stop(); ignore.
      }
      vco.output.disconnect();
    }
    this.lpf.output.disconnect();
    this.vca.output.disconnect();
  }
}
