//
// Shared synthesizer parameter state.
//
// The UI panels edit these plain configuration objects. The engine copies
// the current values into every newly allocated Voice and pushes live
// updates to already-active voices, so all voices always share the same
// panel settings while owning independent audio nodes and envelopes.
//

import { ModType } from './mod-type';

/** Parameters for one of the three oscillator sections (VCO 1..3). */
export interface OscillatorConfig {
  type: OscillatorType;
  /** Octave knob value (1..7); note index = octave * 12 + key note. */
  octave: number;
  detune: number;
  /** Per-oscillator output level, 0..1. */
  gain: number;
  /** Whether the shared LFO is routed to this oscillator's pitch input. */
  lfoMod: boolean;
}

/** ADSR envelope times in milliseconds; sustain is a 0..1 level. */
export interface EnvelopeConfig {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}

/** Per-voice low-pass filter settings and modulation source routing. */
export interface FilterConfig {
  cutoff: number;
  peak: number;
  patch: ModType;
}

export const DEFAULT_OSCILLATOR_CONFIG: OscillatorConfig = {
  type: 'sawtooth',
  octave: 3,
  detune: 0,
  gain: 1,
  lfoMod: false
};

export const DEFAULT_ENVELOPE_CONFIG: EnvelopeConfig = {
  attack: 0,
  decay: 0,
  sustain: 1.0,
  release: 0
};

export const DEFAULT_FILTER_CONFIG: FilterConfig = {
  cutoff: 12000,
  peak: 0,
  patch: ModType.none
};

/** Maximum number of simultaneously sounding voices. */
export const DEFAULT_MAX_VOICES = 16;

/** Filter mod gain multiplier used when the EG drives the cutoff. */
export const FILTER_EG_MOD_GAIN = 1;

/** Filter mod gain multiplier used when the LFO drives the cutoff. */
export const FILTER_LFO_MOD_GAIN = 8;
