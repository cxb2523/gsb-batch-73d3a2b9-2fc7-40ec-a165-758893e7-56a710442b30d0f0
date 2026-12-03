//
//  Syntho - A Web based Synthesizer
//  by Michael Marner <michaelthis.20papercups.net>
//
//  Polyphonic engine facade.
//
//  The engine owns the single shared LFO and the shared panel parameter
//  state (three oscillator sections, one ADSR panel, one filter panel and
//  the global VCA/filter modulation modes). Key events are translated into
//  VoiceManager allocation calls; every held key gets its own Voice with
//  independent oscillators, filter and envelopes.
//

import { Lfo } from './lfo';
import { VoiceManager } from './voice-manager';
import { Voice } from './voice';
import { FrequencyMap } from './frequency-map';
import { ModType } from './mod-type';
import {
  OscillatorConfig,
  EnvelopeConfig,
  FilterConfig,
  DEFAULT_OSCILLATOR_CONFIG,
  DEFAULT_ENVELOPE_CONFIG,
  DEFAULT_FILTER_CONFIG,
  DEFAULT_MAX_VOICES
} from './synth-config';

export { ModType } from './mod-type';

export interface SynthoEngineOptions {
  maxVoices?: number;
}

export class SynthoEngine {
  /** Shared global LFO; its output is routed into every voice. */
  readonly lfo: Lfo;

  /** The polyphonic voice allocator used by every input path. */
  readonly manager: VoiceManager;

  /** One configuration per oscillator section (VCO 1..3 panels). */
  readonly oscillatorConfigs: [OscillatorConfig, OscillatorConfig, OscillatorConfig];

  /** Shared ADSR panel values applied to every voice. */
  envelopeConfig: EnvelopeConfig;

  /** Shared filter panel values; patch mirrors the manager's filter mode. */
  filterConfig: FilterConfig;

  readonly frequencyMap: FrequencyMap;

  /** Alias for the voice allocator. */
  get voiceManager(): VoiceManager {
    return this.manager;
  }

  /** Every voice unit created so far (active and pooled). */
  get voices(): readonly Voice[] {
    return this.manager.getAllVoices();
  }

  constructor(private context: AudioContext, options: SynthoEngineOptions = {}) {
    this.frequencyMap = new FrequencyMap();

    this.lfo = new Lfo(context);

    this.oscillatorConfigs = [
      { ...DEFAULT_OSCILLATOR_CONFIG },
      { ...DEFAULT_OSCILLATOR_CONFIG },
      { ...DEFAULT_OSCILLATOR_CONFIG }
    ];
    this.envelopeConfig = { ...DEFAULT_ENVELOPE_CONFIG };
    this.filterConfig = { ...DEFAULT_FILTER_CONFIG };

    this.manager = new VoiceManager(context, {
      maxVoices:
        options.maxVoices !== undefined ? options.maxVoices : DEFAULT_MAX_VOICES,
      lfoOutput: this.lfo.output
    });
    // Keep the manager's initial modes in sync with the panel defaults.
    this.manager.ampPatch = ModType.gate;
    this.manager.filterPatch = this.filterConfig.patch;
  }

  /**
   * Handle a key press from ANY input source (mouse keyboard or physical
   * keyboard). Resolves the note frequency for each oscillator section using
   * that section's octave and allocates/triggers an independent voice.
   */
  noteOn(note: number, frequencyMap?: FrequencyMap): void {
    const map = frequencyMap ? frequencyMap : this.frequencyMap;
    const frequencies = this.oscillatorConfigs.map(config =>
      map.getFrequency(map.getNoteIndex(config.octave, note))
    ) as [number, number, number];

    this.manager.noteOn(note, {
      frequencies,
      oscillators: this.oscillatorConfigs.map(config => ({ ...config })) as [
        OscillatorConfig,
        OscillatorConfig,
        OscillatorConfig
      ],
      envelope: { ...this.envelopeConfig },
      filter: { ...this.filterConfig }
    });
  }

  /** Release the voice belonging to one key; other held notes continue. */
  noteOff(note: number): void {
    this.manager.noteOff(note);
  }

  /** Switch the VCA gate/EG mode for all active and future voices. */
  patchVca(to: ModType): void {
    if (to !== ModType.gate && to !== ModType.eg) {
      return;
    }
    this.manager.setAmpPatch(to);
  }

  /** Switch the filter modulation mode (none/eg/lfo) for all voices. */
  patchFilter(to: ModType): void {
    if (to !== ModType.none && to !== ModType.eg && to !== ModType.lfo) {
      return;
    }
    this.filterConfig.patch = to;
    this.manager.setFilterPatch(to);
  }

  /** Update one oscillator section from its panel and propagate live. */
  updateOscillator(index: number, patch: Partial<OscillatorConfig>, frequencyMap?: FrequencyMap): void {
    const config = this.oscillatorConfigs[index];
    if (!config) {
      return;
    }
    const octaveChanged = patch.octave !== undefined && patch.octave !== config.octave;
    Object.assign(config, patch);

    this.manager.applyOscillatorConfig(index, config);

    // Retune held voices of this section when the octave knob moves.
    if (octaveChanged) {
      const map = frequencyMap ? frequencyMap : this.frequencyMap;
      for (const voice of this.manager.getActiveVoices()) {
        if (voice.note >= 0) {
          voice.setOscFrequency(
            index,
            map.getFrequency(map.getNoteIndex(config.octave, voice.note))
          );
        }
      }
    }
  }

  /** Update ADSR panel values and propagate them to all voices. */
  updateEnvelope(patch: Partial<EnvelopeConfig>): void {
    Object.assign(this.envelopeConfig, patch);
    this.manager.applyEnvelopeConfig(this.envelopeConfig);
  }

  /** Update filter cutoff/resonance panel values and propagate them. */
  updateFilter(patch: Partial<FilterConfig>): void {
    Object.assign(this.filterConfig, patch);
    this.manager.applyFilterConfig(this.filterConfig);
  }

  /**
   * Backwards-compatible single-gate trigger used by older integrations.
   * The polyphonic UI routes per-note events through noteOn/noteOff; this
   * remains as a global panic/gate helper.
   */
  trigger(value: number): void {
    if (value === 1) {
      // No specific note: make sure the audio context is running.
      this.manager.resume();
    } else {
      this.manager.allNotesOff();
    }
  }
}
