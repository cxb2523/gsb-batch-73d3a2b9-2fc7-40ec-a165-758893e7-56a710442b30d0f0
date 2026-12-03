'use strict';

// AutoGateSequencer
//
// Owns the repeating gate pattern used by the demo's "Schedule gate" control
// and coordinates the EventScheduler look-ahead ticks with the EnvGen gate
// chain. It is framework/DOM free so the exact demo sequence (enable -> change
// interval/duty -> switch mode -> stop -> restart) can be exercised in Node
// with a fake AudioContext and a fake/injected scheduler.
//
// Timing model
// ------------
// The pattern has period `spacing` seconds; the gate is high for
// `duty * spacing` seconds and low for the remainder. Instead of scheduling
// whole on/off pairs (including off times up to a full period in the future)
// in one tick, the sequencer keeps a cursor at the NEXT transition and only
// submits transitions whose time falls inside the scheduler's look-ahead
// window (`event.end`, ~currentTime + 0.1s). Every submitted gate time is
// strictly greater than the previously submitted one within a run.
//
// Whenever spacing/duty/mode changes, or the sequencer is stopped/restarted,
// the not-yet-effective gates already handed to the EnvGen are revoked through
// an EnvGen-visible coordination API (rebuildChainAt / stopGateChain), so no
// old-pattern or old-mode automation remains on the AudioParam. A restart
// always re-anchors the pattern at the current AudioContext time; old counts
// are never reused.

function positiveNumber(value, fallback) {
  var n = parseFloat(value);
  if (typeof n === 'number' && !isNaN(n) && n > 0) {
    return n;
  }
  return fallback;
}

function dutyFraction(value, fallback) {
  var d = parseFloat(value);
  if (typeof d === 'number' && !isNaN(d) && d > 0 && d < 1) {
    return d;
  }
  return fallback;
}

function AutoGateSequencer(options) {
  // Support instantiating w/o new
  if (!(this instanceof AutoGateSequencer)) {
    return new AutoGateSequencer(options);
  }

  options = options || {};

  if (!options.audioContext) {
    throw new Error('AutoGateSequencer requires an audioContext');
  }
  if (!options.env) {
    throw new Error('AutoGateSequencer requires an EnvGen instance (env)');
  }
  if (!options.scheduler) {
    throw new Error('AutoGateSequencer requires an EventScheduler instance (scheduler)');
  }

  this.audioContext = options.audioContext;
  this.env = options.env;
  this.scheduler = options.scheduler;

  // Pattern parameters (seconds / fraction of period).
  this.spacing = positiveNumber(options.spacing, 2.0);
  this.duty = dutyFraction(options.duty, 0.5);

  // First gate-on is scheduled this far after the (re)start currentTime.
  this.startLead = (typeof options.startLead === 'number' && options.startLead > 0)
    ? options.startLead
    : 0.01;

  this._running = false;

  // Cursor for the next transition to submit:
  //   _cursorTime: AudioContext time of the next transition
  //   _cursorOn:   gate state at that transition (true = on/high)
  this._cursorTime = null;
  this._cursorOn = null;

  // Monotonic log of every gate transition actually submitted to the EnvGen:
  // { generation, time, on }. Entries of a single generation are strictly
  // increasing in time; a new generation starts after a reconciliation that
  // cancels the previous epoch's unexecuted gates.
  this.gateLog = [];
  this.generation = 0;

  this._onTickBound = this._onTick.bind(this);
  this._onSchedulerStopBound = this._onSchedulerStop.bind(this);
}

AutoGateSequencer.prototype.isRunning = function() {
  return this._running;
};

// Start (or restart) the auto gate pattern. Idempotent while already running.
// The pattern always starts from the current AudioContext time with a fresh
// cycle; any previous cursor/count is discarded.
AutoGateSequencer.prototype.start = function() {
  if (this._running) {
    return this;
  }

  this._running = true;
  this.generation += 1;

  var now = this.audioContext.currentTime;

  // Fresh cycle: first transition is gate-on a small lead in the future.
  this._cursorTime = now + this.startLead;
  this._cursorOn = true;

  // The scheduler calls back with look-ahead windows and notifies us on stop
  // so we can revoke buffered-but-undue gates.
  this.scheduler.start(this._onTickBound, this._onSchedulerStopBound);

  return this;
};

// Stop the pattern. The scheduler's stop notification performs the EnvGen
// cleanup (stopGateChain) synchronously. Idempotent.
AutoGateSequencer.prototype.stop = function() {
  if (!this._running) {
    return this;
  }

  this._running = false;
  this.scheduler.stop(); // -> _onSchedulerStopBound -> _revokePendingGates
  return this;
};

// Change the pattern period in seconds. Invalid values are ignored (matching
// the demo input's validation). While running, the pending gate chain is
// rearranged immediately for the new period.
AutoGateSequencer.prototype.setSpacing = function(seconds) {
  var next = positiveNumber(seconds, null);
  if (next === null) {
    return this;
  }
  this.spacing = next;
  if (this._running) {
    this._reconcilePattern();
  }
  return this;
};

// Change the duty cycle as a fraction in (0, 1).
AutoGateSequencer.prototype.setDuty = function(fraction) {
  var next = dutyFraction(fraction, null);
  if (next === null) {
    return this;
  }
  this.duty = next;
  if (this._running) {
    this._reconcilePattern();
  }
  return this;
};

// Change the duty cycle as a percentage in (0, 100) (the demo input unit).
AutoGateSequencer.prototype.setDutyPercent = function(percent) {
  return this.setDuty(0.01 * parseFloat(percent));
};

// Switch the envelope mode. Assigning env.mode runs the EnvGen setter, which
// cancels and rebuilds the gate chain immediately in the new mode, continuing
// from the current value with no old-mode automation residue. The sequencer
// then re-anchors its transition cursor so future pattern boundaries follow
// the rebuilt chain.
AutoGateSequencer.prototype.setMode = function(mode) {
  if (this.env.MODES && this.env.MODES.indexOf(mode) < 0) {
    return this;
  }
  if (this.env.mode === mode) {
    return this;
  }

  this.env.mode = mode; // EnvGen setter performs cancel + rebuild now

  if (this._running) {
    this.generation += 1;
    var now = this.audioContext.currentTime;
    var stateOn = this.env.gateStateAt(now);
    this._anchorCursor(now, stateOn);
  }

  return this;
};

// Scheduler window callback. Submits all pattern transitions whose time falls
// inside the look-ahead window, advancing the cursor through the alternating
// on/off timeline using the current spacing/duty.
AutoGateSequencer.prototype._onTick = function(event) {
  if (!this._running || this._cursorTime === null) {
    return;
  }

  // Guard against pathological tiny spacings producing many transitions in
  // one window; the real inputs are bounded by the UI (min 0.001s) and the
  // loop normally submits at most a handful.
  var maxTransitionsPerTick = 100000;
  var submitted = 0;

  while ((this._cursorTime < event.end) && (submitted < maxTransitionsPerTick)) {
    var t = this._cursorTime;
    var on = this._cursorOn;

    this._submit(on, t);
    submitted += 1;

    if (on) {
      // High phase ends after duty * spacing.
      this._cursorOn = false;
      this._cursorTime = t + this.duty * this.spacing;
    } else {
      // Low phase fills the remainder of the period.
      this._cursorOn = true;
      this._cursorTime = t + (1 - this.duty) * this.spacing;
    }
  }
};

// Public entry for deterministic tests that drive windows directly.
AutoGateSequencer.prototype.tick = function(event) {
  this._onTick(event);
};

AutoGateSequencer.prototype._submit = function(on, time) {
  this.env.gate(on, time);
  this.gateLog.push({ generation: this.generation, time: time, on: on });
};

// Re-anchor the cursor after a parameter change. The EnvGen chain has just
// been rebuilt at `now` expressing `stateOn`; schedule the next pattern
// boundary at the end of the current phase under the new parameters.
AutoGateSequencer.prototype._anchorCursor = function(now, stateOn) {
  if (stateOn) {
    this._cursorOn = false;
    this._cursorTime = now + this.duty * this.spacing;
  } else {
    this._cursorOn = true;
    this._cursorTime = now + (1 - this.duty) * this.spacing;
  }
};

// Revoke the previously submitted-but-unexecuted gate chain and rebuild the
// current phase at the current time using the new spacing/duty.
AutoGateSequencer.prototype._reconcilePattern = function() {
  var now = this.audioContext.currentTime;

  this.generation += 1;

  // rebuildChainAt cancels queued AudioParam automation at `now`, resets the
  // EnvGen gate epoch, and rebuilds the active phase in the current mode from
  // the continuity value. Its returned gateOn is the state in effect at now.
  var recon = this.env.rebuildChainAt(now);

  this._anchorCursor(now, recon.gateOn);
};

// Scheduler stop notification: clean up buffered but not yet due gates that
// are still present in the EnvGen/AudioParam.
AutoGateSequencer.prototype._onSchedulerStop = function() {
  this._running = false;
  this._cursorTime = null;
  this._cursorOn = null;

  if (this.env && typeof this.env.stopGateChain === 'function') {
    this.env.stopGateChain(this.audioContext.currentTime);
  }
};

module.exports = AutoGateSequencer;
