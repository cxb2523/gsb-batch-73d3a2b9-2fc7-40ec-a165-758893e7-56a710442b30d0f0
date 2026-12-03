/**
 * Local, browser-free acceptance tests for:
 *   1. PeriodicWave reuse per BaseAudioContext
 *   2. Cross-context isolation
 *   3. Regeneration after the context closes (statechange -> closed)
 *   4. Demo key release cleanup
 *   5. Timbre switch while a key is held
 *
 * Run with: npm run test:acceptance
 *
 * A tiny Web Audio fixture stands in for the browser implementation. It
 * records the PeriodicWave instances so the tests can assert on identity.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customOscillators, customOscillatorTypes } from '../lib';
import { DemoVoiceController } from './voice';
import type { ReverbNode } from 'soundbank-reverb';

/* ------------------------------------------------------------------ */
/* Minimal Web Audio fixture                                           */
/* ------------------------------------------------------------------ */

type Connectable = {
  connectedTo: Set<unknown>;
  connect(target: unknown): unknown;
  disconnect(target?: unknown): void;
};

class FakeNode implements Connectable {
  connectedTo = new Set<unknown>();

  connect(target: any): any {
    this.connectedTo.add(target);
    return target;
  }

  disconnect(target?: unknown): void {
    if (target === undefined) {
      this.connectedTo.clear();
    } else {
      this.connectedTo.delete(target);
    }
  }
}

class FakeAudioParam {
  value = 0;
}

class FakePeriodicWave {
  constructor(
    readonly real: Float32Array,
    readonly imag: Float32Array,
  ) {}
}

class FakeOscillator extends FakeNode {
  readonly frequency = new FakeAudioParam();
  periodicWave: FakePeriodicWave | null = null;
  startCalls = 0;
  stopCalls = 0;

  setPeriodicWave(wave: FakePeriodicWave): void {
    this.periodicWave = wave;
  }

  start(): void {
    this.startCalls += 1;
  }

  stop(): void {
    this.stopCalls += 1;
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeAudioParam();
}

class FakeBaseContext {
  state: AudioContextState = 'running';
  destination = new FakeNode();
  readonly createdPeriodicWaves: FakePeriodicWave[] = [];
  readonly oscillators: FakeOscillator[] = [];
  protected readonly listeners = new Map<string, Array<() => void>>();

  createOscillator(): FakeOscillator {
    const oscillator = new FakeOscillator();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain(): FakeGain {
    return new FakeGain();
  }

  createPeriodicWave(real: Float32Array, imag: Float32Array): FakePeriodicWave {
    const wave = new FakePeriodicWave(real, imag);
    this.createdPeriodicWaves.push(wave);
    return wave;
  }

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type);
    if (!list) {
      return;
    }
    const index = list.indexOf(listener);
    if (index >= 0) {
      list.splice(index, 1);
    }
  }

  close(): Promise<void> {
    this.state = 'closed';
    this.emit('statechange');
    return Promise.resolve();
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener();
    }
  }
}

const asContext = (context: FakeBaseContext): BaseAudioContext =>
  context as unknown as BaseAudioContext;

/** Reverb fixture: mirrors the connect/disconnect surface the demo uses. */
function createFakeReverb(context: BaseAudioContext): ReverbNode {
  const node = new FakeNode() as unknown as ReverbNode & FakeNode;
  node.connectedTo = new Set();
  Object.defineProperties(node, {
    wet: { value: new FakeAudioParam() },
    dry: { value: new FakeAudioParam() },
    time: { value: 0, writable: true },
  });
  return node as unknown as ReverbNode;
}

/* ------------------------------------------------------------------ */
/* 1 & 2: reuse and cross-context isolation                            */
/* ------------------------------------------------------------------ */

test('reuses one PeriodicWave per type on the same context', () => {
  const context = new FakeBaseContext();
  const ctx = asContext(context);

  const first = customOscillators.sine(ctx);
  const second = customOscillators.sine(ctx);

  assert.notEqual(first, second, 'each call creates a new oscillator');
  assert.equal(context.createdPeriodicWaves.length, 1, 'one wave created');
  assert.equal(
    (first as unknown as FakeOscillator).periodicWave,
    (second as unknown as FakeOscillator).periodicWave,
    'both oscillators share the same PeriodicWave instance',
  );

  for (const type of customOscillatorTypes) {
    customOscillators[type](ctx);
  }
  // One extra wave per distinct type, no duplicates overall.
  assert.equal(
    context.createdPeriodicWaves.length,
    customOscillatorTypes.length,
  );
});

test('does not share PeriodicWave instances across contexts', () => {
  const contextA = new FakeBaseContext();
  const contextB = new FakeBaseContext();

  const fromA = customOscillators.sine(
    asContext(contextA),
  ) as unknown as FakeOscillator;
  const fromB = customOscillators.sine(
    asContext(contextB),
  ) as unknown as FakeOscillator;

  assert.notEqual(fromA.periodicWave, fromB.periodicWave);
  assert.equal(contextA.createdPeriodicWaves.length, 1);
  assert.equal(contextB.createdPeriodicWaves.length, 1);
});

/* ------------------------------------------------------------------ */
/* 3: cache invalidation when the context closes                       */
/* ------------------------------------------------------------------ */

test('regenerates the PeriodicWave after the context is closed', async () => {
  const context = new FakeBaseContext();
  const ctx = asContext(context);

  const before = customOscillators.sine(ctx) as unknown as FakeOscillator;
  assert.equal(context.createdPeriodicWaves.length, 1);

  await context.close();
  assert.equal(context.state, 'closed');

  const after = customOscillators.sine(ctx) as unknown as FakeOscillator;

  assert.equal(context.createdPeriodicWaves.length, 2, 'wave regenerated');
  assert.notEqual(before.periodicWave, after.periodicWave);
});

test('a statechange to closed clears the cache even without close()', () => {
  const context = new FakeBaseContext();
  const ctx = asContext(context);

  customOscillators.sine(ctx);
  assert.equal(context.createdPeriodicWaves.length, 1);

  // Emit the event the way the browser would, without invoking the test
  // fixture's close() helper.
  context.state = 'closed';
  context.emit('statechange');

  // The listener removed itself, so a later statechange must not throw even
  // if the context were to emit again.
  context.emit('statechange');

  const after = customOscillators.sine(ctx) as unknown as FakeOscillator;
  assert.equal(context.createdPeriodicWaves.length, 2, 'wave regenerated');
});

/* ------------------------------------------------------------------ */
/* 4: demo key release cleanup                                         */
/* ------------------------------------------------------------------ */

test('key release stops the oscillator and disconnects the graph', () => {
  const context = new FakeBaseContext();
  const controller = new DemoVoiceController(
    asContext(context),
    'sine',
    createFakeReverb,
  );

  controller.press(440);
  const voice = controller.getCurrentVoice();
  assert.ok(voice, 'a voice is sounding');

  const oscillator = voice.oscillator as unknown as FakeOscillator;
  const gain = voice.gain as unknown as FakeNode;
  const reverb = voice.reverb as unknown as FakeNode;

  assert.equal(oscillator.startCalls, 1);
  assert.equal(oscillator.connectedTo.has(gain), true);
  assert.equal(gain.connectedTo.has(reverb), true);

  controller.release();

  assert.equal(oscillator.stopCalls, 1, 'oscillator stopped');
  assert.equal(
    oscillator.connectedTo.has(gain),
    false,
    'oscillator detached from gain',
  );
  assert.equal(
    gain.connectedTo.has(reverb),
    false,
    'gain detached from reverb',
  );
  assert.equal(controller.getCurrentVoice(), null, 'references cleared');
});

test('releasing twice is a no-op', () => {
  const context = new FakeBaseContext();
  const controller = new DemoVoiceController(
    asContext(context),
    'sine',
    createFakeReverb,
  );

  controller.press(440);
  controller.release();
  const oscillator = context.oscillators[0] as unknown as FakeOscillator;

  controller.release();
  assert.equal(oscillator.stopCalls, 1);
});

/* ------------------------------------------------------------------ */
/* 5: switching timbre while a key is held                             */
/* ------------------------------------------------------------------ */

test('switching timbre while held stops the old oscillator and plays the new type', () => {
  const context = new FakeBaseContext();
  const controller = new DemoVoiceController(
    asContext(context),
    'sine',
    createFakeReverb,
  );

  controller.press(440);
  const oldVoice = controller.getCurrentVoice();
  assert.ok(oldVoice);
  const oldOscillator = oldVoice.oscillator as unknown as FakeOscillator;

  controller.setType('organ');

  assert.equal(oldOscillator.stopCalls, 1, 'old oscillator stopped');
  assert.equal(controller.getCurrentVoice(), null);

  controller.press(440);
  const newVoice = controller.getCurrentVoice();
  assert.ok(newVoice);
  const newOscillator = newVoice.oscillator as unknown as FakeOscillator;

  assert.equal(newOscillator.stopCalls, 0);
  assert.equal(context.oscillators.length, 2);
  // Different timbre => different PeriodicWave instance.
  assert.notEqual(oldOscillator.periodicWave, newOscillator.periodicWave);
});
