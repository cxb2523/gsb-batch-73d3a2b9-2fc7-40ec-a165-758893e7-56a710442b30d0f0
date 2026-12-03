import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {fetchAudioBuffer} from '@earwurm/helpers';
import {MockAudioBuffer, MockAudioContext, MockAudioNode} from '@earwurm/mocks';

import {Earwurm} from '../Earwurm';
import {Sound} from '../Sound';
import {Stack} from '../Stack';
import type {StackEventMap} from '../types';

// The lifecycle races in this suite are deterministic because the
// audio loader is replaced with a controllable deferred mock. The
// real helper (and its `linearRamp` / `scratchBuffer` exports) is
// preserved via `importOriginal`.
vi.mock('@earwurm/helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@earwurm/helpers')>();

  return {
    ...actual,
    fetchAudioBuffer: vi.fn(),
  };
});

const mockedFetchAudioBuffer = vi.mocked(fetchAudioBuffer);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];

  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return {promise, resolve, reject};
}

// The load chain crosses a handful of microtask boundaries after the
// deferred settles. Yielding repeatedly lets every continuation run.
async function flushMicrotasks(rounds = 12) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function createBuffer() {
  return new MockAudioBuffer({
    length: 1,
    numberOfChannels: 2,
    sampleRate: 44100,
  });
}

describe('Stack / Earwurm load lifecycle', () => {
  const context = new MockAudioContext();
  const destination = new MockAudioNode();

  let manager: Earwurm | undefined;
  const stacks: Stack[] = [];

  beforeEach(() => {
    mockedFetchAudioBuffer.mockReset();
    mockedFetchAudioBuffer.mockImplementation(async () => createBuffer());
  });

  afterEach(() => {
    manager?.teardown();
    manager = undefined;

    stacks.splice(0).forEach((stack) => stack.teardown());
  });

  function createStack(id = 'LifecycleStack', path = 'https://example.com/audio.mp3') {
    const stack = new Stack(id, path, context as unknown as AudioContext, destination);
    stacks.push(stack);
    return stack;
  }

  describe('normal loading', () => {
    it('creates a Sound and emits the `queue` event once the load resolves', async () => {
      const stack = createStack('NormalStack');
      const spyQueue: StackEventMap['queue'] = vi.fn((_newKeys, _oldKeys) => {});

      stack.on('queue', spyQueue);

      const sound = await stack.prepare('SoundOne');

      expect(sound).toBeInstanceOf(Sound);
      expect(sound.id).toBe('SoundOne');
      expect(stack.keys).toStrictEqual(['SoundOne']);
      expect(stack.get('SoundOne')).toBe(sound);
      expect(stack.state).toBe('idle');

      expect(spyQueue).toHaveBeenCalledTimes(1);
      expect(spyQueue).toHaveBeenCalledWith(['SoundOne'], []);
    });
  });

  describe('teardown during loading', () => {
    it('discards the late result and never adds keys or emits `queue` / `state`', async () => {
      const stack = createStack('TeardownStack', 'https://example.com/late.mp3');

      const pendingLoad = createDeferred<MockAudioBuffer>();
      mockedFetchAudioBuffer.mockImplementation(async () => pendingLoad.promise);

      const stalePrepare = stack.prepare('LateSound');

      expect(stack.state).toBe('loading');
      expect(stack.keys).toStrictEqual([]);

      // The Stack is torn down while the request is still in flight.
      // `teardown()` also clears the Stack’s event listeners, so we
      // re-attach spies afterwards to observe any late emissions.
      stack.teardown();

      const spyQueueAfterTeardown: StackEventMap['queue'] = vi.fn(
        (_newKeys, _oldKeys) => {},
      );
      const spyStateAfterTeardown: StackEventMap['state'] = vi.fn(
        (_current) => {},
      );

      stack.on('queue', spyQueueAfterTeardown);
      stack.on('state', spyStateAfterTeardown);

      // The old request finally returns.
      pendingLoad.resolve(createBuffer());
      await flushMicrotasks();

      // No Sound may materialize from the invalidated load.
      expect(stack.keys).toStrictEqual([]);
      expect(stack.get('LateSound')).toBeUndefined();
      expect(stack.has('LateSound')).toBe(false);

      // The late resolution must not emit events or transition state.
      expect(spyQueueAfterTeardown).not.toHaveBeenCalled();
      expect(spyStateAfterTeardown).not.toHaveBeenCalled();
      expect(stack.state).toBe('loading');

      // The stale prepare settles without producing a Sound.
      await expect(stalePrepare).resolves.toBeUndefined();
    });

    it('does not emit an `error` for a load invalidated by teardown', async () => {
      const stack = createStack('TeardownErrorStack', 'https://example.com/fail.mp3');

      const pendingLoad = createDeferred<MockAudioBuffer>();
      mockedFetchAudioBuffer.mockImplementation(async () => pendingLoad.promise);

      const stalePrepare = stack.prepare('DoNotCreate');

      stack.teardown();

      const spyErrorAfterTeardown: StackEventMap['error'] = vi.fn(
        (_message) => {},
      );
      stack.on('error', spyErrorAfterTeardown);

      pendingLoad.reject(new Error('late network failure'));
      await flushMicrotasks();

      expect(spyErrorAfterTeardown).not.toHaveBeenCalled();
      expect(stack.keys).toStrictEqual([]);

      await expect(stalePrepare).resolves.toBeUndefined();
    });
  });

  describe('same-id path replacement', () => {
    const stackId = 'ReplacedId';
    const oldPath = 'https://example.com/old-path.mp3';
    const newPath = 'https://example.com/new-path.mp3';

    it('discards the old load and leaves the new Stack fully usable', async () => {
      manager = new Earwurm();

      const oldLoad = createDeferred<MockAudioBuffer>();
      const newLoad = createDeferred<MockAudioBuffer>();

      mockedFetchAudioBuffer.mockImplementation(async (path: string) => {
        if (path === oldPath) return oldLoad.promise;
        if (path === newPath) return newLoad.promise;
        return createBuffer();
      });

      manager.add({id: stackId, path: oldPath});

      const oldStack = manager.get(stackId);
      expect(oldStack).toBeInstanceOf(Stack);
      expect(oldStack?.path).toBe(oldPath);

      // Start a load against the old path, then replace the same id
      // with a new audio path before the old request settles.
      const staleOldPrepare = oldStack!.prepare('OldSound');

      manager.add({id: stackId, path: newPath});

      const newStack = manager.get(stackId);

      expect(newStack).not.toBe(oldStack);
      expect(newStack?.path).toBe(newPath);
      expect(manager.keys).toStrictEqual([stackId]);

      // The replacement tears the old Stack down (clearing its
      // listeners); re-attach a queue spy to catch a late emission.
      const oldQueueSpy: StackEventMap['queue'] = vi.fn(
        (_newKeys, _oldKeys) => {},
      );
      oldStack!.on('queue', oldQueueSpy);

      // The old request returns after replacement...
      oldLoad.resolve(createBuffer());
      await flushMicrotasks();

      // ...its result is discarded: the detached old Stack stays empty.
      expect(oldStack?.keys).toStrictEqual([]);
      expect(oldStack?.get('OldSound')).toBeUndefined();
      expect(oldQueueSpy).not.toHaveBeenCalled();
      await expect(staleOldPrepare).resolves.toBeUndefined();

      // The new Stack loads against the new path and works normally.
      const newPrepare = newStack!.prepare('NewSound');

      // The new loader was invoked with the new path and the shared
      // AudioContext / request config.
      expect(mockedFetchAudioBuffer).toHaveBeenLastCalledWith(
        newPath,
        expect.any(MockAudioContext),
        undefined,
      );

      newLoad.resolve(createBuffer());

      const newSound = await newPrepare;

      expect(newSound).toBeInstanceOf(Sound);
      expect(newSound.id).toBe('NewSound');
      expect(newStack?.keys).toStrictEqual(['NewSound']);
      expect(newStack?.get('NewSound')).toBe(newSound);
      expect(manager.get(stackId)).toBe(newStack);
      expect(manager.keys).toStrictEqual([stackId]);
    });

    it('stops and cleans the playing old Stack before swapping in the new one', async () => {
      manager = new Earwurm();

      mockedFetchAudioBuffer.mockResolvedValue(createBuffer());

      manager.add({id: stackId, path: oldPath});

      const oldStack = manager.get(stackId)!;
      const oldSound = await oldStack.prepare('PlayingOldSound');

      const spyOldSoundStop = vi.spyOn(oldSound, 'stop');

      oldSound.play();
      expect(oldStack.state).toBe('playing');
      expect(oldStack.keys).toStrictEqual(['PlayingOldSound']);

      // Replace the path for the same id.
      manager.add({id: stackId, path: newPath});

      // The playing old Sound was stopped during the replacement...
      expect(spyOldSoundStop).toHaveBeenCalledTimes(1);
      // ...and the old Stack queue / keys were cleaned up.
      expect(oldStack.keys).toStrictEqual([]);
      expect(oldStack.state).toBe('idle');

      // The replacement Stack is live and independent.
      const newStack = manager.get(stackId);
      expect(newStack).not.toBe(oldStack);
      expect(newStack?.path).toBe(newPath);
      expect(manager.keys).toStrictEqual([stackId]);

      const newSound = await newStack!.prepare('FreshNewSound');
      expect(newSound).toBeInstanceOf(Sound);
      expect(newStack?.keys).toStrictEqual(['FreshNewSound']);
    });
  });

  describe('load failure', () => {
    it('emits the existing `error` payload and falls back to a silent buffer', async () => {
      const stackId = 'LoadFailureStack';
      const path = 'fake/path/does/not/exist.mp3';
      const stack = createStack(stackId, path);

      const spyError: StackEventMap['error'] = vi.fn((_message) => {});
      stack.on('error', spyError);

      mockedFetchAudioBuffer.mockRejectedValueOnce(new Error('mock network failure'));

      const fallbackSound = await stack.prepare('FallbackSound');

      expect(spyError).toHaveBeenCalledTimes(1);
      expect(spyError).toHaveBeenCalledWith({
        id: stackId,
        message: [
          `Failed to load: ${path}`,
          expect.stringContaining('mock network failure'),
        ],
      });

      // The failed load still produces a Sound backed by the silent
      // scratch buffer (1 channel, 1 frame, 22050 Hz).
      expect(fallbackSound).toBeInstanceOf(Sound);
      expect(fallbackSound.id).toBe('FallbackSound');
      expect({...fallbackSound.buffer}).toStrictEqual({
        duration: 0,
        length: 1,
        numberOfChannels: 1,
        sampleRate: 22050,
      });
      expect(stack.keys).toStrictEqual(['FallbackSound']);
    });
  });
});
