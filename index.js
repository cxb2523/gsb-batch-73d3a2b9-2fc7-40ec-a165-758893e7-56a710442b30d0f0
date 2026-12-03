'use strict';

function assert(v) {
  if (!v) {
    throw new Error('Assertion error');
  }
}

// It doesn't seem useful for these to be a settings
var INITIAL_LEVEL = 0;
var ATTACK_LEVEL = 1;

// Make attack nearly-linear (see gate() for the derivation)
var ATTACK_LINEARITY = 100;

function EnvGen(audioContext, targetParam) {
  // Support instantiating w/o new
  if (!(this instanceof EnvGen)) {
    return new EnvGen(audioContext, targetParam);
  }

  this._audioContext = audioContext;
  this._targetParam = targetParam;

  var _this = this;

  Object.defineProperty(this, 'mode', {
    get: function() { return _this._mode; },
    set: function(value) {
      if (_this.MODES.indexOf(value) < 0) {
        // Ignore invalid mode values (same as the original setter)
        return;
      }
      if (value === _this._mode) {
        // Re-assigning the current mode must not disturb a live chain
        return;
      }

      // A mode change must take effect immediately at the current audio time.
      // The previous chain was built with the old mode and may already contain
      // gates scheduled far in the future (e.g. an auto-gate off several
      // seconds ahead). The old setter faked a gate-off at
      // max(_lastGateTime, currentTime), which landed before/inside that
      // future chain and never removed the queued AudioParam automation.
      // Instead we cancel the whole affected chain at the current time and
      // rebuild it in the new mode, continuing from the envelope's current
      // value so the transition is continuous and no old-mode automation
      // survives on the parameter.
      _this._mode = value;
      _this._rebuildChainAt(audioContext.currentTime);
    }
  });

  Object.defineProperty(this, 'attackTime', {
    get: function() { return _this._attackTime; },
    set: function(value) {
      if ((typeof(value) === 'number') && !isNaN(value) && (value > 0)) {
        _this._attackTime = value;
      }
    }
  });

  Object.defineProperty(this, 'decayTime', {
    get: function() { return _this._decayTime; },
    set: function(value) {
      if ((typeof(value) === 'number') && !isNaN(value) && (value > 0)) {
        _this._decayTime = value;
      }
    }
  });

  Object.defineProperty(this, 'sustainLevel', {
    get: function() { return _this._sustainLevel; },
    set: function(value) {
      if ((typeof(value) === 'number') && !isNaN(value) && (value >= 0) && (value <= 1)) {
        _this._sustainLevel = value;
      }
    }
  });

  Object.defineProperty(this, 'releaseTime', {
    get: function() { return _this._releaseTime; },
    set: function(value) {
      if ((typeof(value) === 'number') && !isNaN(value) && (value > 0)) {
        _this._releaseTime = value;
      }
    }
  });

  // Default settings
  this._mode = 'ADSR';
  this._attackTime = 0.5;
  this._decayTime = 1;
  this._sustainLevel = 0.5;
  this._releaseTime = 1;

  this._targetParam.value = INITIAL_LEVEL;

  // In case there was preexisting automation on the target parameter, we reset it here to known state.
  this._targetParam.cancelScheduledValues(0);
  this._targetParam.setValueAtTime(INITIAL_LEVEL, 0);

  // All segments are exponential approaches to target values (setTargetAtTime)
  // Each segment has properties:
  //  beginTime
  //  beginValue
  //  targetValue
  //  timeConst: 1/abs(slope-of-log(value))
  // The _scheduledSegments array is kept in time-order, and always has at least one element.
  this._scheduledSegments = [{
    beginTime: 0,
    beginValue: INITIAL_LEVEL,
    targetValue: INITIAL_LEVEL,
    timeConst: 1, // doesn't matter what this is since beginValue === targetValue
  }];

  // Track info about last gate we received. _lastGateTime is the monotonic
  // baseline for the current chain epoch; it is reset whenever a chain is
  // cancelled/rebuilt at the current time.
  this._lastGateTime = audioContext.currentTime;
  this._lastGateState = false;

  // Ordered log of gate transitions accepted into the current chain epoch:
  // { time: Number (AudioContext time), on: Boolean }. It lets us determine
  // which gate state is actually in effect at an arbitrary time (important
  // when rebuilding a chain at "now" while future gates were pre-scheduled).
  this._gateEvents = [{ time: this._lastGateTime, on: false }];
}

EnvGen.prototype.MODES = ['AD', 'ASR', 'ADSR'];

// Schedule a segment with the target AudioParam, and add it to our internal tracking.
// It must start after our current last segment
EnvGen.prototype._appendSegment = function(beginTime, beginValue, targetValue, timeConst) {
  assert(beginTime >= this._scheduledSegments[this._scheduledSegments.length-1].beginTime); // sanity check

  // Set an anchor point for new segment to start from
  this._targetParam.setValueAtTime(beginValue, beginTime);

  // Schedule the new segment
  this._targetParam.setTargetAtTime(targetValue, beginTime, timeConst);

  this._scheduledSegments.push({
    beginTime: beginTime,
    beginValue: beginValue,
    targetValue: targetValue,
    timeConst: timeConst,
  });
};

// Find the index of the tracked segment that is active at the given time.
// Returns undefined if no segment covers the time.
EnvGen.prototype._activeSegmentIndexAt = function(time) {
  var segs = this._scheduledSegments;
  for (var i = 0; i < segs.length; i++) {
    if ((time >= segs[i].beginTime) && ((i === (segs.length-1) || (time < segs[i+1].beginTime)))) {
      return i;
    }
  }
  return undefined;
};

// Evaluate an exponential-approach segment at the given time. This mirrors the
// value curve produced by AudioParam.setTargetAtTime().
EnvGen.prototype._segmentValueAt = function(seg, time) {
  return seg.targetValue + (seg.beginValue - seg.targetValue) *
    Math.exp((seg.beginTime - time) / seg.timeConst);
};

// Compute the envelope value that the currently tracked chain would have at
// `time` (defaults to the AudioContext currentTime). This is the continuity
// anchor used when a chain is cancelled and rebuilt.
EnvGen.prototype.valueAtTime = function(time) {
  if (time === undefined) {
    time = this._audioContext.currentTime;
  }
  var activeIdx = this._activeSegmentIndexAt(time);
  if (activeIdx === undefined) {
    return this._scheduledSegments[0].beginValue;
  }
  return this._segmentValueAt(this._scheduledSegments[activeIdx], time);
};

// Determine the gate state (true = gate high/on) in effect at `time` based on
// the accepted gate-transition log of the current chain epoch. Transitions
// scheduled for the future are ignored.
EnvGen.prototype.gateStateAt = function(time) {
  if (time === undefined) {
    time = this._audioContext.currentTime;
  }
  var state = this._lastGateState;
  for (var i = 0; i < this._gateEvents.length; i++) {
    var ev = this._gateEvents[i];
    if (ev.time <= time) {
      state = ev.on;
    } else {
      break;
    }
  }
  return state;
};

// Schedule a segment that starts at the given time, which may be during or before previously scheduled segments
EnvGen.prototype._scheduleSegmentFromTime = function(time, targetValue, timeConst) {
  // Find what scheduled segment (if any) would be active at given time
  var activeIdx = this._activeSegmentIndexAt(time);
  assert(activeIdx !== undefined); // There must always be some active segment at any (current or future) time

  var activeSeg = this._scheduledSegments[activeIdx];

  // Determine the mid-segment value at the given time
  var interruptValue = this._segmentValueAt(activeSeg, time);

  // Truncate _scheduledSegments array to end at the active segment
  this._scheduledSegments.length = activeIdx+1;

  // Cancel all segments from the interrupt time onwward
  this._targetParam.cancelScheduledValues(time);

  // Append the new segment from the interrupted point
  this._appendSegment(time, interruptValue, targetValue, timeConst);
};

// Schedule a segment that starts when the last previously-scheduled segment reaches the given value threshold
EnvGen.prototype._scheduleSegmentFromValueThreshold = function(valueThreshold, targetValue, timeConst) {
  var lastSeg = this._scheduledSegments[this._scheduledSegments.length-1];

  // Determine the time that the last segment will hit the given value threshold
  var interruptTime = Math.abs(Math.log((lastSeg.targetValue - valueThreshold)/(lastSeg.targetValue - lastSeg.beginValue))*lastSeg.timeConst) + lastSeg.beginTime;

  // Append the new segment from the interrupt time
  this._appendSegment(interruptTime, valueThreshold, targetValue, timeConst);
};

// Cull segments from this._scheduledSegments end before beforeTime
EnvGen.prototype._cullScheduledSegments = function(beforeTime) {
  for (var i = 0; i < (this._scheduledSegments.length-1); i++) {
    // Because we only track beginTime (not endTime), we need to look one segment ahead
    if (beforeTime < this._scheduledSegments[i+1].beginTime) {
      break;
    }
  }
  // When we exit the loop, i will be the index of the segment that should be the first one remaining

  this._scheduledSegments = this._scheduledSegments.slice(i);

  assert(this._scheduledSegments.length > 0); // sanity check
  assert(this._scheduledSegments[0].beginTime <= beforeTime); // sanity check
};

// Build the phases that follow a gate-on transition at `time` using the
// current mode and envelope parameters. Extracted from gate() so chain
// rebuilds can reuse the exact same scheduling rules.
EnvGen.prototype._scheduleGateOnPhases = function(time) {
  // Schedule attack
  // To make an attack that reaches maximum level (1) in a finite amount of time,
  //  we aim to exponentially approach a value that is greater than 1, and then
  //  stop the attack when it reaches 1. This is how analog envgens work.
  var attackTargetLevel = 1/(1 - Math.exp(-this._attackTime/ATTACK_LINEARITY));
  this._scheduleSegmentFromTime(time, attackTargetLevel, ATTACK_LINEARITY);

  // Schedule whatever phase that comes after attack (decay or sustain)
  if ((this._mode === 'AD') || (this._mode === 'ADSR')) {
    // Determine target level to which we will decay
    var decayTargetLevel;
    if (this._mode === 'AD') {
      decayTargetLevel = INITIAL_LEVEL;
    } else {
      decayTargetLevel = this._sustainLevel;
    }

    // Schedule decay
    this._scheduleSegmentFromValueThreshold(ATTACK_LEVEL, decayTargetLevel, this._decayTime);
  } else if (this._mode === 'ASR') {
    // Schedule sustain
    this._scheduleSegmentFromValueThreshold(ATTACK_LEVEL, ATTACK_LEVEL, 1); // timeConst here doesn't really matter
  } else {
    assert(false); // invalid mode
  }
};

// Build the phases that follow a gate-off transition at `time` using the
// current mode. AD ignores gate-off (its attack/decay runs to completion).
EnvGen.prototype._scheduleGateOffPhases = function(time) {
  if (this._mode === 'AD') {
    // We ignore gate-off when in AD mode
  } else if ((this._mode === 'ASR') || (this._mode === 'ADSR')) {
    // Schedule release
    this._scheduleSegmentFromTime(time, INITIAL_LEVEL, this._releaseTime);
  } else {
    assert(false); // invalid mode
  }
};

// Cancel the automation chain at/after `time` and reset internal bookkeeping
// to a single flat anchor at the envelope's continuity value at `time`.
//
// This starts a new gate-chain epoch: the monotonic gate-time baseline and
// gate-event log are rooted at `time`, so subsequent gate() calls may use
// times >= `time` even if they are earlier than gates that were scheduled
// (and have now been revoked) in the previous epoch.
//
// Returns { time, value, gateOn }.
EnvGen.prototype.cancelPendingGates = function(time) {
  var ct = this._audioContext.currentTime;

  if (time === undefined) {
    time = ct;
  }
  if ((typeof time !== 'number') || isNaN(time)) {
    time = ct;
  }
  // Reconciliation always happens "now"; never anchor in the future.
  if (time > ct) {
    time = ct;
  }

  var continuityValue = this.valueAtTime(time);
  var gateOn = this.gateStateAt(time);

  // Remove all queued AudioParam automation from the switch point onward.
  this._targetParam.cancelScheduledValues(time);

  // Collapse the tracked model to the interrupt anchor.
  this._scheduledSegments = [{
    beginTime: time,
    beginValue: continuityValue,
    targetValue: continuityValue,
    timeConst: 1, // irrelevant while beginValue === targetValue
  }];

  // Root a fresh gate epoch at the reconciliation time.
  this._lastGateTime = time;
  this._lastGateState = gateOn;
  this._gateEvents = [{ time: time, on: gateOn }];

  // Leave the parameter at the known continuity value at `time`.
  this._targetParam.setValueAtTime(continuityValue, time);

  return { time: time, value: continuityValue, gateOn: gateOn };
};

// Cancel the chain at `time` and immediately rebuild the phase appropriate to
// the current mode and the gate state in effect at `time`, continuing from the
// envelope's current value. This is the coordination entry point used by the
// mode setter and by the auto-gate sequencer when interval/duty changes.
//
// Returns { time, value, gateOn }.
EnvGen.prototype._rebuildChainAt = function(time) {
  var ct = this._audioContext.currentTime;

  if (time === undefined) {
    time = ct;
  }
  if ((typeof time !== 'number') || isNaN(time)) {
    time = ct;
  }
  if (time > ct) {
    time = ct;
  }

  // Snapshot continuity and effective gate state from the OLD chain before
  // tearing it down (the value math is independent of the mode).
  var continuityValue = this.valueAtTime(time);
  var gateOn = this.gateStateAt(time);

  // Cancel all old-mode/stale automation at and after the switch point.
  this._targetParam.cancelScheduledValues(time);

  // Reset the tracked segment model to the interrupt anchor. The phase
  // schedulers below re-anchor the AudioParam at the continuity value via
  // _scheduleSegmentFromTime() -> _appendSegment().
  this._scheduledSegments = [{
    beginTime: time,
    beginValue: continuityValue,
    targetValue: continuityValue,
    timeConst: 1,
  }];

  // New gate epoch rooted at the switch time.
  this._lastGateTime = time;
  this._lastGateState = gateOn;
  this._gateEvents = [{ time: time, on: gateOn }];

  // Rebuild the active phase in the (possibly new) mode from the continuity
  // value. Every scheduled segment is freshly emitted on the target param, so
  // no automation from the previous mode/chain remains in the live timeline.
  if (gateOn) {
    this._scheduleGateOnPhases(time);
  } else if (this._mode === 'AD') {
    // AD has no release phase; a switched-in AD envelope still completes its
    // decay back to zero rather than holding the interrupted value.
    this._scheduleSegmentFromTime(time, INITIAL_LEVEL, this._decayTime);
  } else {
    this._scheduleGateOffPhases(time);
  }

  return { time: time, value: continuityValue, gateOn: gateOn };
};

// Public alias for the demo/sequencer coordination layer.
EnvGen.prototype.rebuildChainAt = function(time) {
  return this._rebuildChainAt(time);
};

// Revoke every pending (not-yet-effective) gate chain and bring the envelope
// smoothly back to INITIAL_LEVEL from its current value. Used when auto-gating
// is stopped so that no future gates/automation linger and the envelope can
// never get stuck in a sustain segment.
//
// After this call the tracked chain consists of a single release segment
// beginning at `time` and the AudioParam timeline has no events after `time`
// (the release curve itself starts at `time`).
EnvGen.prototype.stopGateChain = function(time) {
  var ct = this._audioContext.currentTime;

  if (time === undefined) {
    time = ct;
  }
  if ((typeof time !== 'number') || isNaN(time)) {
    time = ct;
  }
  if (time > ct) {
    time = ct;
  }

  var continuityValue = this.valueAtTime(time);

  // Remove all queued gate automation from the stop point onward.
  this._targetParam.cancelScheduledValues(time);

  // Track a single release segment from the continuity value to zero.
  this._scheduledSegments = [{
    beginTime: time,
    beginValue: continuityValue,
    targetValue: INITIAL_LEVEL,
    timeConst: this._releaseTime,
  }];

  // Emit the anchor and the release curve.
  this._targetParam.setValueAtTime(continuityValue, time);
  this._targetParam.setTargetAtTime(INITIAL_LEVEL, time, this._releaseTime);

  // The gate is now considered released in the new epoch.
  this._lastGateTime = time;
  this._lastGateState = false;
  this._gateEvents = [{ time: time, on: false }];

  return { time: time, value: continuityValue };
};

EnvGen.prototype.gate = function(on, time) {
  // Note the current AudioContext time
  var ct = this._audioContext.currentTime;

  // Default time parameter to current time
  time = (time === undefined) ? ct : time;

  // Gates can only have times >= the times of previously supplied gates in
  // the current chain epoch. If we receive a bad one, log a warning and ignore
  // it so the already-scheduled chain is not disturbed.
  if (time < this._lastGateTime) {
    console.warn('Received gate with time earlier than a previous gate');
    return;
  }
  this._lastGateTime = time;
  this._lastGateState = on;
  this._gateEvents.push({ time: time, on: on });

  // Cull scheduled segments that we are tracking that are now in the past
  this._cullScheduledSegments(ct);

  if (on) {
    this._scheduleGateOnPhases(time);
  } else {
    this._scheduleGateOffPhases(time);
  }
};

EnvGen.prototype.gateOn = function(time) {
  this.gate(true, time);
};

EnvGen.prototype.gateOff = function(time) {
  this.gate(false, time);
};

// Convenience aliases for coordinators that revoke not-yet-effective gates.
EnvGen.prototype.cancelGates = EnvGen.prototype.cancelPendingGates;
EnvGen.prototype.cancelScheduledGates = EnvGen.prototype.cancelPendingGates;

module.exports = EnvGen;
