import {afterEach, describe, expect, it, vi} from 'vitest';
import {RenderScheduler} from './renderScheduler';
import {
  defaultSynthParams,
  gateClosed,
  gateOpen,
  type SynthParams,
} from './synthGraph';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

/** A manually controllable promise so a render can be kept "in flight". */
function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return {promise, resolve};
}

/**
 * Wait for one event-loop turn. The scheduler chain is pure promise chaining,
 * so after a deferred resolves every continuation (including the coalesced
 * follow-up render) runs as microtasks before this timer callback fires.
 */
const flushMicrotasks = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

function createParams(overrides: Partial<SynthParams> = {}): SynthParams {
  return {...defaultSynthParams, ...overrides};
}

describe('RenderScheduler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the initial snapshot on the first update', () => {
    const render = vi.fn(() => undefined);
    const scheduler = new RenderScheduler(defaultSynthParams, render);

    const snapshot = createParams({gate: gateOpen, freq: 440});
    scheduler.update(snapshot);

    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(snapshot);
    expect(scheduler.getSnapshot()).toBe(snapshot);
  });

  it('coalesces many updates during one in-flight render into one follow-up', async () => {
    const inFlightRender = createDeferred<void>();
    const renderedSnapshots: SynthParams[] = [];

    // The first render stays pending until the test releases it; the follow-up
    // render settles immediately.
    const render = vi.fn(async (snapshot: SynthParams) => {
      renderedSnapshots.push(snapshot);
      return renderedSnapshots.length === 1
        ? inFlightRender.promise
        : Promise.resolve();
    });

    const scheduler = new RenderScheduler(defaultSynthParams, render);

    const first = createParams({gate: gateClosed, freq: 440});
    scheduler.update(first);
    expect(render).toHaveBeenCalledTimes(1);
    expect(scheduler.isRenderInFlight()).toBe(true);
    expect(scheduler.hasQueuedFollowUp()).toBe(false);

    // Rapid knob/MIDI/keyboard updates while render #1 is still in flight.
    const second = createParams({gate: gateOpen, freq: 440});
    const third = createParams({gate: gateOpen, freq: 659.25});
    const fourth = createParams({gate: gateOpen, freq: 880});
    scheduler.update(second);
    scheduler.update(third);
    scheduler.update(fourth);

    // All in-flight updates merged into a single pending follow-up...
    expect(render).toHaveBeenCalledTimes(1);
    expect(scheduler.hasQueuedFollowUp()).toBe(true);

    // ...releasing the in-flight render runs exactly one coalesced follow-up,
    // carrying the newest snapshot (the intermediate ones are never rendered).
    inFlightRender.resolve();
    await flushMicrotasks();

    expect(render).toHaveBeenCalledTimes(2);

    expect(renderedSnapshots).toEqual([first, fourth]);
    expect(renderedSnapshots[1]).toBe(fourth);
    expect(scheduler.hasQueuedFollowUp()).toBe(false);
    expect(scheduler.isRenderInFlight()).toBe(false);
    expect(scheduler.isDisposed()).toBe(false);
  });

  it('cancels the queued render and stops rendering after dispose', async () => {
    const inFlightRender = createDeferred<void>();
    const renderedSnapshots: SynthParams[] = [];
    const render = vi.fn(async (snapshot: SynthParams) => {
      renderedSnapshots.push(snapshot);
      return inFlightRender.promise;
    });

    const scheduler = new RenderScheduler(defaultSynthParams, render);

    const first = createParams({gate: gateOpen, freq: 440});
    const queued = createParams({gate: gateOpen, freq: 880});
    scheduler.update(first);
    scheduler.update(queued);

    expect(render).toHaveBeenCalledTimes(1);
    expect(scheduler.hasQueuedFollowUp()).toBe(true);

    // Component unmount / AudioContext close: cancel queued work and detach.
    scheduler.dispose();

    expect(scheduler.isDisposed()).toBe(true);
    expect(scheduler.hasQueuedFollowUp()).toBe(false);

    // Events arriving after unmount must never reach the renderer.
    const afterDispose = createParams({gate: gateClosed, freq: 220});
    scheduler.update(afterDispose);
    scheduler.requestRender();
    expect(render).toHaveBeenCalledTimes(1);

    // The in-flight render settles; its continuation must drop the queued turn.
    inFlightRender.resolve();
    await flushMicrotasks();

    expect(render).toHaveBeenCalledTimes(1);
    expect(renderedSnapshots).toEqual([first]);

    // Further updates long after disposal stay no-ops.
    scheduler.update(createParams({gate: gateOpen, freq: 1760}));
    await flushMicrotasks();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('never starts a render after dispose while idle', () => {
    const render = vi.fn(() => undefined);
    const scheduler = new RenderScheduler(defaultSynthParams, render);

    scheduler.dispose();
    scheduler.update(createParams({gate: gateOpen, freq: 440}));
    scheduler.requestRender();

    expect(render).not.toHaveBeenCalled();
  });

  it('keeps gate and frequency paired from one snapshot across press and release', async () => {
    const renderedSnapshots: SynthParams[] = [];
    const render = vi.fn(async (snapshot: SynthParams) => {
      renderedSnapshots.push(snapshot);
    });
    const scheduler = new RenderScheduler(
      createParams({gate: gateClosed, freq: 440}),
      render,
    );

    // Space pressed: gate opens together with the current frequency in ONE
    // atomic snapshot update.
    const press = createParams({gate: gateOpen, freq: 440});
    scheduler.update(press);

    // Space released: gate closes, frequency unchanged, again one snapshot.
    const release = createParams({gate: gateClosed, freq: 440});
    scheduler.update(release);

    await flushMicrotasks();

    expect(render).toHaveBeenCalledTimes(2);
    expect(renderedSnapshots[0]).toBe(press);
    expect(renderedSnapshots[1]).toBe(release);
    expect(renderedSnapshots[0]).toMatchObject({gate: gateOpen, freq: 440});
    expect(renderedSnapshots[1]).toMatchObject({gate: gateClosed, freq: 440});
  });

  it('pairs the MIDI note frequency with gate-on under coalescing', async () => {
    const inFlightRender = createDeferred<void>();
    const renderedSnapshots: SynthParams[] = [];
    const render = vi.fn(async (snapshot: SynthParams) => {
      renderedSnapshots.push(snapshot);
      return renderedSnapshots.length === 1
        ? inFlightRender.promise
        : Promise.resolve();
    });

    const scheduler = new RenderScheduler(
      createParams({gate: gateClosed, freq: 440}),
      render,
    );

    // First MIDI note (A4) triggers the initial render and opens the gate.
    const noteA4 = createParams({gate: gateOpen, freq: 440});
    scheduler.update(noteA4);

    // Rapid MIDI note events while the graph render is in flight. Each event
    // is a complete {gate, freq, ADSR} snapshot, so freq and gate never split.
    const noteC5 = createParams({gate: gateOpen, freq: 523.251});
    const noteA5 = createParams({gate: gateOpen, freq: 880});
    scheduler.update(noteC5);
    scheduler.update(noteA5);

    inFlightRender.resolve();
    await flushMicrotasks();

    expect(render).toHaveBeenCalledTimes(2);

    expect(renderedSnapshots).toHaveLength(2);
    expect(renderedSnapshots[0]).toBe(noteA4);
    expect(renderedSnapshots[0]).toMatchObject({gate: gateOpen, freq: 440});
    // The single follow-up is the latest paired version: gate open + A5 freq.
    expect(renderedSnapshots[1]).toBe(noteA5);
    expect(renderedSnapshots[1]).toMatchObject({gate: gateOpen, freq: 880});
  });

  it('never runs two renders concurrently and always uses the latest snapshot', async () => {
    const gates: Array<Deferred<void>> = [];
    let activeRenders = 0;
    let maxConcurrentRenders = 0;

    const render = vi.fn(async (_snapshot: SynthParams) => {
      activeRenders += 1;
      maxConcurrentRenders = Math.max(maxConcurrentRenders, activeRenders);
      const gate = createDeferred<void>();
      gates.push(gate);
      return gate.promise.finally(() => {
        activeRenders -= 1;
      });
    });

    const scheduler = new RenderScheduler(defaultSynthParams, render);

    // Three updates while the first render is in flight: the 2nd and 3rd merge
    // into the single follow-up slot.
    scheduler.update(createParams({freq: 110}));
    scheduler.update(createParams({freq: 220}));
    scheduler.update(createParams({freq: 330}));

    expect(render).toHaveBeenCalledTimes(1);
    expect(maxConcurrentRenders).toBe(1);

    gates[0]!.resolve();
    await flushMicrotasks();

    expect(render).toHaveBeenCalledTimes(2);

    // The coalesced follow-up renders the newest of the merged updates.
    expect(render.mock.calls[1]?.[0]).toMatchObject({freq: 330});
    expect(maxConcurrentRenders).toBe(1);

    // Let the follow-up settle; nothing else was queued.
    gates[1]!.resolve();
    await flushMicrotasks();
    expect(render).toHaveBeenCalledTimes(2);
    expect(maxConcurrentRenders).toBe(1);
  });

  it('continues the ordered chain when a render rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const render = vi
      .fn()
      .mockRejectedValueOnce(new Error('audio graph failed'))
      .mockResolvedValueOnce(undefined);

    const scheduler = new RenderScheduler(defaultSynthParams, render);

    scheduler.update(createParams({gate: gateOpen, freq: 440}));
    await flushMicrotasks();
    expect(render).toHaveBeenCalledTimes(1);

    scheduler.update(createParams({gate: gateOpen, freq: 880}));
    await flushMicrotasks();
    expect(render).toHaveBeenCalledTimes(2);

    expect(scheduler.isRenderInFlight()).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});
