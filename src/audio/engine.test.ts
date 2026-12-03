//
// SynthoEngine integration tests with stub audio nodes.
// Verifies the facade translates panel state and key events into the same
// VoiceManager allocation path used by both UI inputs.
//

import { SynthoEngine } from './engine';
import { Voice } from './voice';
import { ModType } from './mod-type';
import {
  StubAudioContext,
  asAudioContext,
  inputsOf
} from './test-utils/stub-audio';

describe('SynthoEngine polyphonic facade', () => {
  let ctx: StubAudioContext;
  let engine: SynthoEngine;

  beforeEach(() => {
    ctx = new StubAudioContext();
    engine = new SynthoEngine(asAudioContext(ctx), { maxVoices: 4 });
  });

  test('noteOn resolves frequencies from each oscillator octave and creates voices', () => {
    engine.noteOn(0); // default octave 3 -> MIDI 36 -> C2
    engine.noteOn(12); // octave 3 -> MIDI 48 -> C3

    expect(engine.manager.activeVoiceCount).toBe(2);

    const v0 = engine.manager.getVoice(0) as Voice;
    const v12 = engine.manager.getVoice(12) as Voice;

    expect(v0.vcos[0].frequency).toBeCloseTo(65.406391, 4);
    expect(v0.vcos[2].frequency).toBeCloseTo(65.406391, 4);
    expect(v12.vcos[0].frequency).toBeCloseTo(130.812783, 4);
  });

  test('noteOff releases only the named note', () => {
    engine.noteOn(0);
    engine.noteOn(4);

    engine.noteOff(0);

    expect(engine.manager.getActiveNotes()).toEqual([4]);
    expect(engine.manager.getVoice(0)).toBeUndefined();
    expect(engine.manager.getVoice(4)).toBeDefined();
  });

  test('panel edits propagate live to all active voices', () => {
    engine.noteOn(0);
    const voice = engine.manager.getVoice(0) as Voice;

    engine.updateEnvelope({ attack: 123, release: 456 });
    expect(voice.adsr.attack).toBe(123);
    expect(voice.adsr.release).toBe(456);
    // Unchanged envelope fields keep defaults.
    expect(voice.adsr.sustain).toBe(1);

    engine.updateFilter({ cutoff: 3333, peak: 7 });
    expect(voice.lpf.cutOff).toBe(3333);
    expect(voice.lpf.peak).toBe(7);

    engine.updateOscillator(0, {
      detune: 12,
      gain: 0.5,
      type: 'square',
      lfoMod: true
    });
    expect(voice.vcos[0].detune).toBe(12);
    expect(voice.vcos[0].gain).toBeCloseTo(0.5);
    expect(voice.vcos[0].type).toBe('square');
    expect(voice.vcos[0].modIn.gain.value).toBe(1);

    // The other two oscillator sections are unaffected.
    expect(voice.vcos[1].detune).toBe(0);
    expect(voice.vcos[1].type).toBe('sawtooth');
    expect(voice.vcos[2].modIn.gain.value).toBe(0);
  });

  test('moving an octave knob retunes only that oscillator section on held voices', () => {
    engine.noteOn(0); // note 0 at octave 3 -> MIDI 36
    const voice = engine.manager.getVoice(0) as Voice;

    engine.updateOscillator(0, { octave: 5 }); // -> MIDI 60 -> C5

    expect(engine.oscillatorConfigs[0].octave).toBe(5);
    expect(voice.vcos[0].frequency).toBeCloseTo(261.625565, 3);
    // Sections 1 and 2 still use octave 3.
    expect(voice.vcos[1].frequency).toBeCloseTo(65.406391, 3);
    expect(voice.vcos[2].frequency).toBeCloseTo(65.406391, 3);
  });

  test('VCA and filter mode switches broadcast through the engine and shape new voices', () => {
    engine.noteOn(0);
    engine.noteOn(1);

    engine.patchVca(ModType.eg);
    engine.patchFilter(ModType.lfo);

    expect(engine.manager.ampPatch).toBe(ModType.eg);
    expect(engine.filterConfig.patch).toBe(ModType.lfo);

    engine.manager.getActiveVoices().forEach(voice => {
      expect(inputsOf(voice.vca.gain)).toContain(voice.adsr.output);
      expect(inputsOf(voice.vca.gain)).not.toContain(voice.gate.output);
      expect(inputsOf(voice.lpf.mod.gain)).toContain(engine.lfo.output);
      expect(inputsOf(voice.lpf.mod.gain)).not.toContain(voice.adsr.output);
    });

    // A note pressed after the switch follows the current modes.
    engine.noteOn(2);
    const v2 = engine.manager.getVoice(2) as Voice;
    expect(inputsOf(v2.vca.gain)).toContain(v2.adsr.output);
    expect(inputsOf(v2.vca.gain)).not.toContain(v2.gate.output);
    expect(inputsOf(v2.lpf.mod.gain)).toContain(engine.lfo.output);
  });

  test('engine.noteOn resumes a suspended context', () => {
    const suspended = new StubAudioContext();
    suspended.state = 'suspended';
    const resumeSpy = jest.spyOn(suspended, 'resume');
    const suspendedEngine = new SynthoEngine(asAudioContext(suspended));

    suspendedEngine.noteOn(0);

    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(suspended.state).toBe('running');
    expect(suspendedEngine.manager.activeVoiceCount).toBe(1);
  });
});
