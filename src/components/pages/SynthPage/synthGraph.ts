import {el} from '@elemaudio/core';
import type WebAudioRenderer from '@elemaudio/web-renderer';

/**
 * The single, immutable parameter version used to build one synth audio graph.
 *
 * Every interaction (knob drag, MIDI note, space bar, touch/click area) produces
 * a fresh full snapshot and hands it to the `RenderScheduler`. Because a render
 * reads only the snapshot it was given, the gate and the frequency/ADSR values
 * can never come from different parameter versions.
 */
export type SynthParams = {
  /** Gate state fed to `el.adsr`: `0` = closed (release), `1` = open (attack/sustain). */
  gate: number;
  /** Oscillator frequency in Hz (knob range stays 20–20000). */
  freq: number;
  /** ADSR attack time in seconds. */
  attack: number;
  /** ADSR decay time in seconds. */
  decay: number;
  /** ADSR sustain level (0–1). */
  sustain: number;
  /** ADSR release time in seconds. */
  release: number;
};

export const gateClosed = 0;
export const gateOpen = 1;

/**
 * Defaults mirror the original `useElConst` initial values in `SynthPage`.
 * Parameter ranges are owned by the knobs (`KnobFrequency` 20–20000,
 * `KnobAdr`/`KnobPercentage` ranges) and are intentionally unchanged.
 */
export const defaultSynthParams: SynthParams = {
  gate: gateClosed,
  freq: 440,
  attack: 0.001,
  decay: 0.6,
  sustain: 0.7,
  release: 0.6,
};

/**
 * Stable Elementary const/meter keys. Reusing the same keys across renders
 * lets the renderer diff and update the tracked constants instead of treating
 * every graph as unrelated.
 */
export const synthParamKeys = {
  gate: 'gate',
  freq: 'freq',
  attack: 'attack',
  decay: 'decay',
  sustain: 'sustain',
  release: 'release',
  meterLeft: 'meter:left',
  meterRight: 'meter:right',
} as const;

/**
 * Builds the complete synth graph from one consistent `params` snapshot and
 * submits it to the Elementary renderer.
 *
 * This is the only place the audio graph is constructed; the render scheduler
 * guarantees it is called serially with the newest coalesced snapshot.
 */
export function renderSynthGraph(
  core: WebAudioRenderer,
  params: SynthParams,
): void {
  const gate = el.const({key: synthParamKeys.gate, value: params.gate});
  const freq = el.const({key: synthParamKeys.freq, value: params.freq});
  const attack = el.const({key: synthParamKeys.attack, value: params.attack});
  const decay = el.const({key: synthParamKeys.decay, value: params.decay});
  const sustain = el.const({
    key: synthParamKeys.sustain,
    value: params.sustain,
  });
  const release = el.const({
    key: synthParamKeys.release,
    value: params.release,
  });

  const envelope = el.adsr(attack, decay, sustain, release, gate);
  const sine = el.cycle(freq);
  const output = el.mul(envelope, sine);

  core.render(
    el.meter({name: synthParamKeys.meterLeft}, output),
    el.meter({name: synthParamKeys.meterRight}, output),
  );
}
