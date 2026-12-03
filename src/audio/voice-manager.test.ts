//
// Polyphony acceptance tests for VoiceManager / Voice.
//
// All audio nodes are replaceable stubs (see test-utils/stub-audio), so the
// allocation, recycling and modulation routing logic is verified without a
// real AudioContext. These cover the four required scenarios:
//   1. multiple key presses create independent voices;
//   2. releasing one key reclaims only that voice;
//   3. overflow recycles the oldest voice FIFO after silencing it;
//   4. gate/EG and filter mode switches are consistent on every voice and
//      on voices created after the switch.
//

import { VoiceManager } from './voice-manager';
import { Voice } from './voice';
import { ModType } from './mod-type';
import {
  StubAudioContext,
  StubAudioNode,
  asAudioContext,
  makeNoteStart,
  inputsOf,
  stubNode,
  stubParam
} from './test-utils/stub-audio';

interface Harness {
  ctx: StubAudioContext;
  lfoOutput: StubAudioNode;
  manager: VoiceManager;
}

function setup(maxVoices: number = 8, onEvict?: (note: number, voice: Voice) => void): Harness {
  const ctx = new StubAudioContext();
  const lfoOutput = ctx.createGain();
  const manager = new VoiceManager(asAudioContext(ctx), {
    maxVoices,
    lfoOutput: lfoOutput as unknown as AudioNode,
    onEvict
  });
  return { ctx, lfoOutput, manager };
}

function isDrivenBy(param: AudioParam, source: unknown): boolean {
  return inputsOf(param).some(node => node === (source as StubAudioNode));
}

function expectAmpPatch(voice: Voice, mode: ModType): void {
  if (mode === ModType.gate) {
    expect(isDrivenBy(voice.vca.gain, voice.gate.output)).toBe(true);
    expect(isDrivenBy(voice.vca.gain, voice.adsr.output)).toBe(false);
  } else {
    expect(isDrivenBy(voice.vca.gain, voice.adsr.output)).toBe(true);
    expect(isDrivenBy(voice.vca.gain, voice.gate.output)).toBe(false);
  }
  expect(voice.getAmpPatch()).toBe(mode);
  expect(voice.vca.patch).toBe(mode);
}

function expectFilterPatch(voice: Voice, mode: ModType, lfoOutput: StubAudioNode): void {
  const modGain = voice.lpf.mod.gain;
  if (mode === ModType.none) {
    expect(isDrivenBy(modGain, voice.adsr.output)).toBe(false);
    expect(isDrivenBy(modGain, lfoOutput)).toBe(false);
    expect(modGain.value).toBe(1);
  } else if (mode === ModType.eg) {
    expect(isDrivenBy(modGain, voice.adsr.output)).toBe(true);
    expect(isDrivenBy(modGain, lfoOutput)).toBe(false);
    expect(modGain.value).toBe(1);
  } else {
    expect(isDrivenBy(modGain, lfoOutput)).toBe(true);
    expect(isDrivenBy(modGain, voice.adsr.output)).toBe(false);
    expect(modGain.value).toBe(8);
  }
  expect(voice.getFilterPatch()).toBe(mode);
  expect(voice.lpf.patch).toBe(mode);
}

describe('VoiceManager polyphonic allocation', () => {
  test('multiple key presses produce independent voices with separate nodes', () => {
    const { ctx, manager } = setup(8);

    manager.noteOn(0, makeNoteStart(65.41));
    manager.noteOn(4, makeNoteStart(146.83));

    expect(manager.activeVoiceCount).toBe(2);
    expect(manager.getActiveNotes()).toEqual([0, 4]);
    expect(manager.createdVoiceCount).toBe(2);

    const v0 = manager.getVoice(0) as Voice;
    const v4 = manager.getVoice(4) as Voice;
    expect(v0).not.toBe(v4);
    expect(manager.getActiveVoices()[0]).toBe(v0);
    expect(manager.getActiveVoices()[1]).toBe(v4);

    // Each voice has its own oscillator / filter / VCA / envelope units.
    expect(v0.vcos[0]).not.toBe(v4.vcos[0]);
    expect((v0.vcos[0] as unknown as { oscillator: unknown }).oscillator)
      .not.toBe((v4.vcos[0] as unknown as { oscillator: unknown }).oscillator);
    expect(v0.lpf).not.toBe(v4.lpf);
    expect(v0.vca).not.toBe(v4.vca);
    expect(v0.adsr).not.toBe(v4.adsr);
    expect(v0.gate).not.toBe(v4.gate);

    // Frequencies are applied per voice and do not overwrite each other.
    expect(v0.vcos[0].frequency).toBeCloseTo(65.41, 2);
    expect(v4.vcos[0].frequency).toBeCloseTo(146.83, 2);
    expect(v0.vcos[2].frequency).toBeCloseTo(65.41, 2);
    expect(v4.vcos[2].frequency).toBeCloseTo(146.83, 2);

    // Each voice's signal chain closes into its own filter/VCA and the bus.
    expect(stubNode(v0.vcos[0].output).connections.has(v0.lpf.input)).toBe(true);
    expect(stubNode(v4.vcos[0].output).connections.has(v4.lpf.input)).toBe(true);
    expect(stubNode(v0.lpf.output).connections.has(v0.vca.input)).toBe(true);
    expect(stubNode(v4.lpf.output).connections.has(v4.vca.input)).toBe(true);
    expect(stubNode(v0.vca.output).connections.has(ctx.destination)).toBe(true);
    expect(stubNode(v4.vca.output).connections.has(ctx.destination)).toBe(true);

    // Both voices triggered their own gate (offset ramped/set to 1).
    expect(v0.gate.output.offset.value).toBe(1);
    expect(v4.gate.output.offset.value).toBe(1);
    expect(v0.adsr.output).not.toBe(v4.adsr.output);
  });

  test('releasing one key releases only that voice and recycles it to the pool', () => {
    const { manager } = setup(8);

    manager.noteOn(0, makeNoteStart(65));
    manager.noteOn(4, makeNoteStart(147));
    manager.noteOn(7, makeNoteStart(220));

    const v0 = manager.getVoice(0) as Voice;
    const v4 = manager.getVoice(4) as Voice;
    const v7 = manager.getVoice(7) as Voice;

    manager.noteOff(4);

    // Only note 4 is gone; notes 0 and 7 keep their voices.
    expect(manager.activeVoiceCount).toBe(2);
    expect(manager.getActiveNotes()).toEqual([0, 7]);
    expect(manager.getVoice(4)).toBeUndefined();
    expect(manager.getVoice(0)).toBe(v0);
    expect(manager.getVoice(7)).toBe(v7);

    // Only the released voice ran its release envelope.
    expect(stubParam(v4.adsr.output.offset).calls.some(c => c.method === 'cancelAndHoldAtTime')).toBe(true);
    expect(
      stubParam(v4.gate.output.offset).calls.some(c => c.method === 'setValueAtTime' && c.args[0] === 0)
    ).toBe(true);
    expect(stubParam(v0.adsr.output.offset).calls.some(c => c.method === 'cancelAndHoldAtTime')).toBe(false);
    expect(stubParam(v7.adsr.output.offset).calls.some(c => c.method === 'cancelAndHoldAtTime')).toBe(false);
    // The held voices' gates remain open.
    expect(v0.gate.output.offset.value).toBe(1);
    expect(v7.gate.output.offset.value).toBe(1);

    // The released unit is idle in the pool and is reused for the next key.
    manager.noteOn(9, makeNoteStart(330));
    expect(manager.getVoice(9)).toBe(v4);
    expect(v4.note).toBe(9);
    expect(v4.vcos[0].frequency).toBeCloseTo(330, 1);
    expect(manager.activeVoiceCount).toBe(3);
    expect(manager.createdVoiceCount).toBe(3);
  });

  test('repeating the same key retriggers the same voice instead of allocating twice', () => {
    const { manager } = setup(4);
    manager.noteOn(0, makeNoteStart(100));
    const voice = manager.getVoice(0) as Voice;

    manager.noteOn(0, makeNoteStart(200));

    expect(manager.activeVoiceCount).toBe(1);
    expect(manager.getVoice(0)).toBe(voice);
    expect(voice.vcos[0].frequency).toBeCloseTo(200, 1);
  });

  test('overflow recycles the oldest voice FIFO after silencing it', () => {
    const onEvict = jest.fn();
    const { manager } = setup(3, onEvict);

    manager.noteOn(0, makeNoteStart(65));
    manager.noteOn(2, makeNoteStart(82));
    manager.noteOn(4, makeNoteStart(98));

    const oldest = manager.getAllVoices()[0];
    const silenceSpy = jest.spyOn(oldest, 'silence');

    manager.noteOn(7, makeNoteStart(246));

    // Oldest note (0) was evicted; the remaining order is [2, 4, 7].
    expect(manager.getActiveNotes()).toEqual([2, 4, 7]);
    expect(manager.evictionLog).toEqual([0]);
    expect(onEvict).toHaveBeenCalledTimes(1);
    expect(onEvict).toHaveBeenCalledWith(0, oldest);

    // The evicted unit is the one reused for note 7, and the pool cap held.
    expect(manager.getVoice(7)).toBe(oldest);
    expect(manager.createdVoiceCount).toBe(3);
    expect(oldest.note).toBe(7);
    expect(oldest.vcos[0].frequency).toBeCloseTo(246, 1);

    // silence() ran before the recycled voice was re-triggered.
    expect(silenceSpy).toHaveBeenCalledTimes(1);
    const gateCalls = stubParam(oldest.gate.output.offset).calls;
    const lastZero = gateCalls
      .map((c, i) => ({ c, i }))
      .filter(entry => entry.c.method === 'setValueAtTime' && entry.c.args[0] === 0)
      .pop();
    expect(lastZero).toBeDefined();
    const retriggerAfterSilence = gateCalls
      .slice((lastZero as { i: number }).i + 1)
      .some(c => c.method === 'setValueAtTime' && c.args[0] === 1);
    expect(retriggerAfterSilence).toBe(true);
  });

  test('eviction is strictly FIFO across repeated overflow', () => {
    const { manager } = setup(2);

    manager.noteOn(0, makeNoteStart());
    manager.noteOn(1, makeNoteStart());
    manager.noteOn(2, makeNoteStart()); // evicts note 0
    manager.noteOn(3, makeNoteStart()); // evicts note 1

    expect(manager.evictionLog).toEqual([0, 1]);
    expect(manager.getActiveNotes()).toEqual([2, 3]);
    expect(manager.createdVoiceCount).toBe(2);
    expect(manager.activeVoiceCount).toBe(2);
  });

  test('a late key-up for an evicted note does not release the recycled voice', () => {
    const { manager } = setup(2);

    manager.noteOn(0, makeNoteStart());
    manager.noteOn(1, makeNoteStart());
    manager.noteOn(2, makeNoteStart()); // note 0 evicted; its voice now serves note 2

    const recycled = manager.getVoice(2) as Voice;
    expect(manager.getVoice(0)).toBeUndefined();

    // The physical key for note 0 is released only now.
    manager.noteOff(0);

    // Notes 1 and 2 remain held; the stale release did not touch anything.
    expect(manager.getActiveNotes()).toEqual([1, 2]);
    expect(manager.activeVoiceCount).toBe(2);
    expect(manager.getVoice(2)).toBe(recycled);
    // The recycled voice was not sent a release by the stale key-up.
    expect(recycled.gate.output.offset.value).toBe(1);
  });
});

describe('VoiceManager modulation mode switching', () => {
  test('VCA gate/EG switch migrates every active voice with no stale source', () => {
    const { manager } = setup(8);

    manager.noteOn(0, makeNoteStart());
    manager.noteOn(1, makeNoteStart());
    manager.noteOn(2, makeNoteStart());

    manager.getActiveVoices().forEach(v => expectAmpPatch(v, ModType.gate));

    manager.setAmpPatch(ModType.eg);
    expect(manager.ampPatch).toBe(ModType.eg);
    manager.getActiveVoices().forEach(v => expectAmpPatch(v, ModType.eg));

    manager.setAmpPatch(ModType.gate);
    manager.getActiveVoices().forEach(v => expectAmpPatch(v, ModType.gate));
  });

  test('filter none/eg/lfo switch migrates every active voice and resets gain', () => {
    const { lfoOutput, manager } = setup(8);

    manager.noteOn(0, makeNoteStart());
    manager.noteOn(1, makeNoteStart());

    manager.setFilterPatch(ModType.eg);
    manager.getActiveVoices().forEach(v => expectFilterPatch(v, ModType.eg, lfoOutput));

    manager.setFilterPatch(ModType.lfo);
    manager.getActiveVoices().forEach(v => expectFilterPatch(v, ModType.lfo, lfoOutput));

    manager.setFilterPatch(ModType.none);
    manager.getActiveVoices().forEach(v => expectFilterPatch(v, ModType.none, lfoOutput));
  });

  test('voices created after a switch follow the current mode; later switches migrate them', () => {
    const { lfoOutput, manager } = setup(8);

    // Switch BEFORE any note exists: the next voice must use the new modes.
    manager.setAmpPatch(ModType.eg);
    manager.setFilterPatch(ModType.lfo);

    manager.noteOn(0, makeNoteStart());
    const v0 = manager.getVoice(0) as Voice;
    expectAmpPatch(v0, ModType.eg);
    expectFilterPatch(v0, ModType.lfo, lfoOutput);

    // Switch again, then press a new key.
    manager.setAmpPatch(ModType.gate);
    manager.setFilterPatch(ModType.eg);

    manager.noteOn(5, makeNoteStart());
    const v5 = manager.getVoice(5) as Voice;
    expectAmpPatch(v5, ModType.gate);
    expectFilterPatch(v5, ModType.eg, lfoOutput);

    // The earlier voice was migrated by the broadcast switch too.
    expectAmpPatch(v0, ModType.gate);
    expectFilterPatch(v0, ModType.eg, lfoOutput);
  });

  test('mode switches also re-patch idle pooled voices before recycling', () => {
    const { lfoOutput, manager } = setup(4);

    manager.noteOn(0, makeNoteStart());
    manager.noteOn(1, makeNoteStart());
    manager.noteOff(1); // second voice is now idle in the pool

    manager.setAmpPatch(ModType.eg);
    manager.setFilterPatch(ModType.eg);

    manager.getAllVoices().forEach(v => {
      expectAmpPatch(v, ModType.eg);
      expectFilterPatch(v, ModType.eg, lfoOutput);
    });

    // The idle unit is recycled for a new note and keeps the current modes.
    const idleVoice = manager.getAllVoices()[1];
    manager.noteOn(7, makeNoteStart());
    expect(manager.getVoice(7)).toBe(idleVoice);
    expectAmpPatch(idleVoice, ModType.eg);
    expectFilterPatch(idleVoice, ModType.eg, lfoOutput);
  });

  test('first note on a suspended context resumes the context once', () => {
    const ctx = new StubAudioContext();
    ctx.state = 'suspended';
    const resumeSpy = jest.spyOn(ctx, 'resume');
    const manager = new VoiceManager(asAudioContext(ctx), { maxVoices: 4 });

    manager.noteOn(0, makeNoteStart());
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe('running');

    manager.noteOn(1, makeNoteStart());
    expect(resumeSpy).toHaveBeenCalledTimes(1);
  });
});
