/**
 * Ordered, coalescing render chain.
 *
 * The synth receives parameter updates from several independent sources
 * (knob drags, MIDI note on/off, the space bar, the on-screen play area).
 * Every source used to call the audio renderer directly, which let renders
 * overlap and let the gate and the frequency/ADSR values be read from
 * different parameter versions.
 *
 * `RenderScheduler` serializes those updates into one ordered chain with the
 * following guarantees:
 *
 * - At most one render invocation is in flight at any moment.
 * - Every `update` that arrives while a render is in flight is merged into a
 *   single follow-up render. The follow-up always renders the newest snapshot,
 *   so e.g. a gate-on update and the matching frequency update are never split
 *   across two graphs.
 * - Each render receives one immutable snapshot object, so all values read for
 *   a single graph (gate, frequency, ADSR) belong to the same parameter version.
 * - `dispose()` drops the queued follow-up and makes every later `update` /
 *   `requestRender` a no-op, so no render can reach a destroyed renderer.
 *
 * The class is framework- and timer-agnostic: it only chains promises returned
 * by the injected `render` function, which makes it trivial to test with a
 * controllable render double.
 */

export type RenderSchedulerRender<T> = (snapshot: T) => void | Promise<void>;

export class RenderScheduler<T> {
  private latestSnapshot: T;

  private readonly renderFn: RenderSchedulerRender<T>;

  private disposed = false;

  /** True while the current render invocation has not settled yet. */
  private inFlight = false;

  /**
   * True when at least one update arrived during the in-flight render and a
   * coalesced follow-up render must run once it settles. Repeated updates only
   * keep this flag set — they never queue more than one follow-up.
   */
  private followUpQueued = false;

  constructor(initialSnapshot: T, render: RenderSchedulerRender<T>) {
    this.latestSnapshot = initialSnapshot;
    this.renderFn = render;
  }

  /** The newest snapshot; this is what the next render will consume. */
  getSnapshot(): T {
    return this.latestSnapshot;
  }

  /** Whether the scheduler has been disposed and accepts no more renders. */
  isDisposed(): boolean {
    return this.disposed;
  }

  /** Whether a render is currently in flight. */
  isRenderInFlight(): boolean {
    return this.inFlight;
  }

  /** Whether a coalesced follow-up render is waiting for the current one. */
  hasQueuedFollowUp(): boolean {
    return this.followUpQueued;
  }

  /**
   * Atomically replace the whole parameter snapshot and request a render.
   *
   * The caller must pass a fresh, immutable snapshot (never mutate a snapshot
   * after handing it over): the in-flight render may still hold the previous
   * snapshot reference while this call replaces `latestSnapshot`.
   */
  update(snapshot: T): void {
    if (this.disposed) {
      return;
    }

    this.latestSnapshot = snapshot;
    this.requestRender();
  }

  /**
   * Request a render of the current snapshot without replacing it.
   *
   * While a render is in flight the request is coalesced into the single
   * follow-up slot; otherwise a new render chain starts immediately.
   */
  requestRender(): void {
    if (this.disposed) {
      return;
    }

    if (this.inFlight) {
      this.followUpQueued = true;
      return;
    }

    void this.runRender();
  }

  /**
   * Cancel the queued follow-up and detach the scheduler.
   *
   * The render currently in flight cannot be cancelled (the underlying audio
   * call may already be running), but its settled continuation will never
   * start another render and every subsequent update is ignored.
   */
  dispose(): void {
    this.disposed = true;
    this.followUpQueued = false;
  }

  private async runRender(): Promise<void> {
    this.inFlight = true;

    // Capture the snapshot for this exact render turn. Even if `update`
    // replaces `latestSnapshot` while `renderFn` is awaiting, this render keeps
    // building its graph from the one consistent version it started with.
    const snapshotForThisRender = this.latestSnapshot;

    try {
      await this.renderFn(snapshotForThisRender);
    } catch (error) {
      // A failed render (for example the AudioContext was interrupted) must not
      // break the ordered chain: the coalesced follow-up still gets its turn.
      this.handleRenderError(error);
    } finally {
      this.inFlight = false;
    }

    if (this.disposed) {
      return;
    }

    if (this.followUpQueued) {
      this.followUpQueued = false;
      void this.runRender();
    }
  }

  private handleRenderError(error: unknown): void {
    // Avoid crashing the UI event loop on a transient audio failure. Tests and
    // the component can observe failures through the rejected/settled chain if
    // needed; the scheduling invariants never depend on render success.
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('RenderScheduler: render failed', error);
    }
  }
}
