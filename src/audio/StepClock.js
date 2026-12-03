/**
 * StepClock — a single, shared beat clock for the TR-101 sequencer.
 *
 * Design goals (see task TR-101):
 *  - Exactly one requestAnimationFrame scheduling loop per clock instance.
 *    `start()` is idempotent and play/pause/tempo changes never create loops.
 *  - Pause remembers the audible step position; resume continues from that
 *    position (the paused step is not reset to 0 and is not re-triggered).
 *  - Tempo changes re-anchor the grid on the current audible step with the
 *    new step duration, so the step index is monotonic and never jumps.
 *  - Voices already scheduled but not yet sounding are cancelled (their audio
 *    graph is disconnected and their sources stopped) on pause / tempo change,
 *    so old-interval notes can never overlap new-interval ones.
 *
 * The class is framework-agnostic: it only talks to the outside world through
 * the options injected in the constructor, which makes it unit-testable with a
 * fake audio clock and a manual frame pump.
 */

export const STEP_COUNT = 16;

/** How far ahead (seconds on the AudioContext clock) notes are scheduled. */
export const DEFAULT_LOOK_AHEAD = 0.12;

/**
 * Lead time used when re-anchoring the grid after pause/resume or a tempo
 * change. Keeps the first step of the new segment in the future so it is
 * scheduled exactly once and never with a negative/zero start time.
 */
export const REANCHOR_LEAD = 0.06;

/**
 * Registry of all live clock instances. The component creates exactly one
 * clock for its lifetime; tests (and the browser acceptance suite) can use
 * this to assert that repeated play/pause clicks never grow the number of
 * scheduler loops.
 */
export const activeStepClocks = new Set();

let nextClockId = 1;

const clampTempo = (tempo) => {
  const value = Number(tempo);
  if (!Number.isFinite(value)) return 120;
  // The UI knob is bounded to 60..220; the clock itself stays defensive.
  return Math.min(240, Math.max(40, value));
};

export class StepClock {
  /**
   * @param {object} options
   * @param {number} [options.stepCount=16]
   * @param {number} [options.lookAhead=0.12]
   * @param {number} [options.tempo=120] BPM (quarter note); a step is a 16th.
   * @param {boolean} [options.playing=true]
   * @param {() => number} [options.getAudioTime] AudioContext.currentTime.
   * @param {(step:number, time:number) => (NoteHandle|null)} [options.scheduleStep]
   *        Called for every step that falls inside the look-ahead window. The
   *        returned handle must expose `{ startTime, cancel() }`.
   * @param {(step:number) => void} [options.onCurrentStep] Called whenever the
   *        audible/playhead step (used for the LEDs) changes.
   * @param {(callback:FrameRequestCallback) => number} [options.requestFrame]
   * @param {(id:number) => void} [options.cancelFrame]
   */
  constructor(options = {}) {
    this.id = nextClockId += 1;
    this.stepCount = options.stepCount ?? STEP_COUNT;
    this.lookAhead = options.lookAhead ?? DEFAULT_LOOK_AHEAD;
    this.tempo = clampTempo(options.tempo ?? 120);
    this.playing = options.playing ?? true;

    this.getAudioTime = options.getAudioTime ?? (() => 0);
    this.scheduleStep = options.scheduleStep ?? (() => null);
    this.onCurrentStep = options.onCurrentStep ?? (() => {});
    this._requestFrame = options.requestFrame ?? ((cb) =>
      (typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(cb)
        : setTimeout(() => cb(performance.now()), 16)));
    this._cancelFrame = options.cancelFrame ?? ((id) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      else clearTimeout(id);
    });

    /**
     * `currentStep` is the remembered playhead position: the step that is
     * currently audible (or was audible when paused). It is the single source
     * of truth for the LEDs and for resume continuity.
     */
    this.currentStep = 0;

    /** Cursor: the next step index that will be handed to `scheduleStep`. */
    this._nextStep = 0;
    /** Audio-clock time at which `_nextStep` is scheduled to sound. */
    this._nextStepTime = 0;
    /** Step duration of the current run segment (seconds per 16th note). */
    this._stepDuration = this.secondsPerStep;

    /**
     * Ordered log of step boundaries scheduled in the current segment:
     * `{ step, time, handle }`, ascending by `time`. Used to derive the exact
     * audible step after re-anchoring and to cancel pending voices.
     */
    this._boundaries = [];

    /**
     * Bounded, plain-data history of every scheduled step boundary
     * (`{ step, time, generation }`). Exposed for diagnostics/automated tests
     * so continuity and interval spacing can be asserted deterministically.
     */
    this.stepHistory = [];
    this._stepHistoryLimit = 500;

    /** Handles of voices that are still pending (scheduled in the future). */
    this._pending = new Set();

    this._rafId = 0;
    this._loopActive = false;
    this._disposed = false;

    /**
     * Monotonic generation counter. Every discontinuity (pause, resume, tempo
     * change, destroy) bumps it; stale frame callbacks / async work can use it
     * to recognise they belong to a superseded segment.
     */
    this.generation = 0;

    this.stats = {
      frames: 0,
      scheduledSteps: 0,
      scheduledVoices: 0,
      canceledVoices: 0,
      pauseCount: 0,
      resumeCount: 0,
      tempoChanges: 0,
      reanchors: 0,
    };

    activeStepClocks.add(this);
  }

  get secondsPerStep() {
    // 16th notes: 60 seconds / BPM / 4.
    return 60 / this.tempo / 4;
  }

  get barDuration() {
    return this.secondsPerStep * this.stepCount;
  }

  /** Whether the single frame loop is currently scheduled/running. */
  get loopActive() {
    return this._loopActive;
  }

  /** Number of voice handles currently tracked as pending/not fully cleaned. */
  get pendingVoiceCount() {
    return this._pending.size;
  }

  /**
   * Start the one and only scheduling loop. Safe to call repeatedly: a second
   * call while the loop is alive is a no-op, so rapid play clicks can never
   * stack another loop.
   */
  start() {
    if (this._disposed || this._loopActive) return;
    this._loopActive = true;
    // Anchor the very first segment at step 0 with a small future lead.
    this._reanchor(0, this.getAudioTime() + REANCHOR_LEAD);
    this._rafId = this._requestFrame(this._frame);
  }

  /** Stop the loop and release every scheduled voice. */
  destroy() {
    if (this._disposed) return;
    this._disposed = true;
    this._loopActive = false;
    if (this._rafId) {
      try {
        this._cancelFrame(this._rafId);
      } catch {
        /* already gone */
      }
      this._rafId = 0;
    }
    this._cancelAllPending();
    this._boundaries.length = 0;
    activeStepClocks.delete(this);
  }

  /** Toggle playback. The frame loop itself is never created per toggle. */
  toggle() {
    if (this.playing) this.pause();
    else this.resume();
    return this.playing;
  }

  /** Pause: lock the audible step, silence pending voices, stop scheduling. */
  pause() {
    if (!this.playing || this._disposed) return false;
    this.playing = false;
    this.stats.pauseCount += 1;

    const now = this.getAudioTime();
    // Remember exactly which step is audible right now.
    this.currentStep = this._audibleStepAt(now, this.currentStep);
    this._emitCurrentStep();

    // Cancel notes the look-ahead already queued under the old timeline.
    this._cancelPendingAt(now);
    this._boundaries.length = 0;

    this.generation += 1;
    return true;
  }

  /**
   * Resume from the remembered step. The remembered step already sounded
   * before the pause, so the first new boundary is the following step; the
   * grid is anchored a short lead in the future to avoid burst scheduling.
   */
  resume() {
    if (this.playing || this._disposed) return false;
    this.playing = true;
    this.stats.resumeCount += 1;

    this._cancelAllPending(); // defensive: nothing should remain pending
    const now = this.getAudioTime();
    const nextStep = (this.currentStep + 1) % this.stepCount;
    this._reanchor(nextStep, now + REANCHOR_LEAD);
    this.generation += 1;
    return true;
  }

  /**
   * Change tempo. While playing, re-anchor the grid on the step that is
   * currently audible using the new interval; pending old-tempo voices are
   * cancelled. The step index therefore stays continuous (advances by one
   * from the audible step) and never jumps or goes backwards.
   */
  setTempo(value) {
    const next = clampTempo(value);
    const changed = next !== this.tempo;
    this.tempo = next;
    if (!changed || this._disposed) return false;
    this.stats.tempoChanges += 1;

    if (this.playing && this._loopActive) {
      const now = this.getAudioTime();
      this._cancelPendingAt(now);
      const audible = this._audibleStepAt(now, this.currentStep);
      this.currentStep = audible;
      this._emitCurrentStep();
      const nextStep = (audible + 1) % this.stepCount;
      this._reanchor(nextStep, now + REANCHOR_LEAD);
      this.generation += 1;
    }
    // While paused the new duration is simply picked up by the next resume;
    // no scheduling happens here and no loop is created.
    return true;
  }

  /**
   * Manually pump one scheduler frame (used by tests and optionally by a
   * host that drives the clock itself). The normal browser path uses the
   * injected requestAnimationFrame loop.
   */
  tick() {
    this._frame();
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /**
   * (Re)set the scheduling cursor for a new run segment.
   * @param {number} step index of the next step to schedule
   * @param {number} time audio-clock time at which it fires
   */
  _reanchor(step, time) {
    this._nextStep = ((step % this.stepCount) + this.stepCount) % this.stepCount;
    this._nextStepTime = time;
    this._stepDuration = this.secondsPerStep;
    this._boundaries.length = 0;
    this.stats.reanchors += 1;
  }

  _frame = () => {
    if (this._disposed) return;
    this._rafId = 0;
    this.stats.frames += 1;

    if (this.playing) {
      const now = this.getAudioTime();
      const horizon = now + this.lookAhead;

      // Schedule every step whose boundary falls inside the look-ahead window.
      // The while loop is bounded by the window, so a single frame can never
      // schedule a whole bar in a burst.
      let guard = 0;
      const maxPerFrame = this.stepCount * 2;
      while (this._nextStepTime < horizon && guard < maxPerFrame) {
        guard += 1;
        const step = this._nextStep;
        const time = this._nextStepTime;

        let handle = null;
        try {
          handle = this.scheduleStep(step, time) || null;
        } catch (error) {
          // A failing voice must not kill the shared loop.
          handle = null;
          if (typeof console !== 'undefined' && console.error) {
            console.error('[StepClock] scheduleStep failed:', error);
          }
        }

        const entry = { step, time, handle };
        this._boundaries.push(entry);
        this.stepHistory.push({ step, time, generation: this.generation });
        if (this.stepHistory.length > this._stepHistoryLimit) {
          this.stepHistory.shift();
        }
        if (handle && typeof handle.cancel === 'function') {
          handle.startTime = time;
          this._pending.add(handle);
          const originalCancel = handle.cancel.bind(handle);
          handle.cancel = () => {
            this._pending.delete(handle);
            return originalCancel();
          };
        }

        this.stats.scheduledSteps += 1;
        if (handle) this.stats.scheduledVoices += 1;

        // Advance the cursor with the segment's (possibly new) duration.
        this._nextStep = (step + 1) % this.stepCount;
        this._nextStepTime += this._stepDuration;
      }

      this._pruneBoundaries(now);
      this._updatePosition(now);
    }

    // The single self-perpetuating frame chain. Exactly one outstanding
    // request exists at any time because each frame schedules the next one.
    if (!this._disposed && this._loopActive) {
      this._rafId = this._requestFrame(this._frame);
    }
  };

  /** Drop boundary history far behind the playhead (keeps memory bounded). */
  _pruneBoundaries(now) {
    const cutoff = now - this.barDuration * 2;
    while (this._boundaries.length > 0 && this._boundaries[0].time < cutoff) {
      this._boundaries.shift();
    }
  }

  /**
   * Find the step whose boundary is the latest one at or before `now`.
   * Falls back to `fallback` when no boundary is due yet (e.g. the first
   * lead-in step is still in the future).
   */
  _audibleStepAt(now, fallback = 0) {
    let audible = fallback;
    for (const entry of this._boundaries) {
      if (entry.time <= now + 1e-6) audible = entry.step;
      else break; // boundaries are ascending by time
    }
    return audible;
  }

  _updatePosition(now) {
    const step = this._audibleStepAt(now, this.currentStep);
    if (step !== this.currentStep) {
      this.currentStep = step;
      this._emitCurrentStep();
    }
    // Sweep handles whose start time has passed out of the pending set; the
    // voice itself cleans up its audio nodes via its onended/dispose hook.
    for (const handle of Array.from(this._pending)) {
      if (Number.isFinite(handle.startTime) && handle.startTime <= now) {
        this._pending.delete(handle);
      }
    }
  }

  _emitCurrentStep() {
    try {
      this.onCurrentStep(this.currentStep);
    } catch (error) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[StepClock] onCurrentStep failed:', error);
      }
    }
  }

  /** Cancel every tracked voice that has not yet reached its start time. */
  _cancelPendingAt(now) {
    for (const handle of Array.from(this._pending)) {
      const start = Number.isFinite(handle.startTime) ? handle.startTime : Infinity;
      if (start > now + 1e-4) {
        this._cancelHandle(handle);
      } else {
        // Already sounding: let it ring out and release itself.
        this._pending.delete(handle);
      }
    }
  }

  _cancelAllPending() {
    for (const handle of Array.from(this._pending)) {
      this._cancelHandle(handle);
    }
    this._pending.clear();
  }

  _cancelHandle(handle) {
    if (!handle) return;
    this._pending.delete(handle);
    this.stats.canceledVoices += 1;
    try {
      if (typeof handle.cancel === 'function') handle.cancel();
    } catch {
      /* node may already be stopped/disconnected */
    }
  }
}

export default StepClock;
