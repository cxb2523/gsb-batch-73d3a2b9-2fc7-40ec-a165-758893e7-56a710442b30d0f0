'use strict';

// Injectable fake Web Audio pieces for acceptance testing.
//
// FakeAudioParam records every automation call exactly as the prompt requires
// (setValueAtTime / setTargetAtTime / cancelScheduledValues) and can replay
// the call log into the live automation-event timeline using the same
// cancellation rule as the Web Audio API: cancelScheduledValues(t) removes
// scheduled events whose time is >= t.

function FakeAudioParam(name) {
  this.name = name || 'gain';
  this.value = 0;
  // Raw, append-only record of every automation call:
  //   { method, time, value }
  //   { method, time, target, timeConstant }
  //   { method: 'cancelScheduledValues', time }
  this.calls = [];
}

FakeAudioParam.prototype.setValueAtTime = function(value, time) {
  this.calls.push({ method: 'setValueAtTime', value: value, time: time });
};

FakeAudioParam.prototype.setTargetAtTime = function(target, time, timeConstant) {
  this.calls.push({
    method: 'setTargetAtTime',
    target: target,
    time: time,
    timeConstant: timeConstant,
  });
};

FakeAudioParam.prototype.cancelScheduledValues = function(time) {
  this.calls.push({ method: 'cancelScheduledValues', time: time });
};

// Replay the raw call log and return the automation events that are still
// live after honoring every cancelScheduledValues() call.
function liveEvents(param) {
  var events = [];
  param.calls.forEach(function(call) {
    if (call.method === 'cancelScheduledValues') {
      events = events.filter(function(ev) {
        return ev.time < call.time;
      });
    } else {
      events.push(call);
    }
  });
  return events;
}

// Return raw automation calls recorded at/after the given call-log index.
function callsSince(param, index) {
  return param.calls.slice(index);
}

function FakeAudioContext(startTime) {
  this._currentTime = (startTime === undefined) ? 0 : startTime;
  this.sampleRate = 44100;
  this.destination = {};
  // All gain params created through createGain(), in creation order.
  this.gainParams = [];
}

Object.defineProperty(FakeAudioContext.prototype, 'currentTime', {
  get: function() { return this._currentTime; },
  set: function(t) { this._currentTime = t; },
  configurable: true,
  enumerable: true,
});

FakeAudioContext.prototype.advance = function(dt) {
  this._currentTime += dt;
  return this._currentTime;
};

FakeAudioContext.prototype.createGain = function() {
  var param = new FakeAudioParam('gain');
  this.gainParams.push(param);
  return {
    gain: param,
    connect: function() { return this; },
  };
};

FakeAudioContext.prototype.createBuffer = function(channels, length) {
  return {
    numberOfChannels: channels,
    length: length,
    sampleRate: this.sampleRate,
    getChannelData: function() { return new Float32Array(length); },
  };
};

FakeAudioContext.prototype.createBufferSource = function() {
  return {
    buffer: null,
    loop: false,
    start: function() {},
    stop: function() {},
    connect: function() { return this; },
  };
};

FakeAudioContext.prototype.createOscillator = function() {
  return {
    frequency: { value: 440 },
    type: 'sine',
    start: function() {},
    stop: function() {},
    connect: function() { return this; },
  };
};

FakeAudioContext.prototype.createScriptProcessor = function() {
  return {
    onaudioprocess: null,
    connect: function() { return this; },
    disconnect: function() {},
  };
};

// Deterministic manual timer backend for EventScheduler tests.
function createFakeTimers() {
  var pending = new Map();
  var nextId = 1;

  return {
    setTimeout: function(fn) {
      var id = nextId++;
      pending.set(id, { fn: fn });
      return id;
    },
    clearTimeout: function(id) {
      pending.delete(id);
    },
    size: function() {
      return pending.size;
    },
    ids: function() {
      return Array.prototype.slice.call(pending.keys());
    },
    // Fire the oldest pending timer once. The scheduler reschedules a single
    // chain, so after each tick there is again exactly one pending timer.
    runOne: function() {
      var firstKey = pending.keys().next().value;
      if (firstKey === undefined) {
        return false;
      }
      var item = pending.get(firstKey);
      pending.delete(firstKey);
      item.fn();
      return true;
    },
    runAll: function() {
      var count = 0;
      while (this.runOne()) {
        count++;
        if (count > 100000) {
          throw new Error('fake timer runAll exceeded safety limit');
        }
      }
      return count;
    },
  };
}

module.exports = {
  FakeAudioParam: FakeAudioParam,
  FakeAudioContext: FakeAudioContext,
  createFakeTimers: createFakeTimers,
  liveEvents: liveEvents,
  callsSince: callsSince,
};
