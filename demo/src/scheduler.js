'use strict';

function EventScheduler(audioContext, options) {
  options = options || {};

  this.audioContext = audioContext;

  // Lifecycle state. start()/stop() are idempotent: calling start() while
  // already running is a no-op (it never stacks another timer chain), and
  // stop() fully resets the per-start closure state so the next start()
  // begins from the current AudioContext time with fresh buffers.
  this.running = false;
  this.timeoutID = null;

  // Callback invoked with each scheduling window:
  //   { begin, end, relativeBegin, relativeEnd, start }
  this._callback = null;

  // Optional notification invoked exactly once when a running scheduler is
  // stopped (either via stop(onStop) or start(cb, onStop)). The caller uses
  // it to revoke gates that were buffered but have not yet become due.
  this._onStop = null;

  // Timer backend injection (defaults to the global timers). This keeps the
  // scheduler deterministic and testable with a fake clock.
  this._setTimeout = options.setTimeout || (typeof setTimeout !== 'undefined' ? setTimeout : null);
  this._clearTimeout = options.clearTimeout || (typeof clearTimeout !== 'undefined' ? clearTimeout : null);

  this._delayMs = 1000 * 0.05; // tick interval, in milliseconds
  this._bufferDepth = 0.10;    // look-ahead window, in seconds

  // Per-start closure state (replaces the fresh closures that start() used
  // to allocate on every call). Null while stopped.
  this._state = null;

  // Public stop hook: if assigned (scheduler.onStop = fn), it is also called
  // when stop() transitions the scheduler from running to stopped.
  this.onStop = null;

  this._tickBound = this._tick.bind(this);
}

// Start the scheduler.
//
// callback(event) is called once immediately and then every TIMEOUT_DELAY ms.
// onStop, if supplied, is called when stop() is called (and also when the
// scheduler is otherwise stopped). Starting while already running is safe and
// does not create additional timers or closure state.
EventScheduler.prototype.start = function(callback, onStop) {
  if (typeof callback !== 'function') {
    throw new Error('EventScheduler.start requires a callback function');
  }

  // Idempotent start: never stack timer chains.
  if (this.running) {
    return this;
  }

  this._callback = callback;
  if (typeof onStop === 'function') {
    this._onStop = onStop;
  }

  this._state = {
    startTime: null,
    bufferedUntil: null,
    generation: (this._state && this._state.generation) || 0,
  };
  this._state.generation = (this._state.generation || 0) + 1;

  this.running = true;

  // Run the first tick immediately (same behavior as the original).
  this._tick();

  return this;
};

EventScheduler.prototype._scheduleNextTick = function() {
  var self = this;

  // Defensive: never leave more than one pending timer for this scheduler.
  if (this.timeoutID !== null && this._clearTimeout) {
    this._clearTimeout(this.timeoutID);
  }

  this.timeoutID = this._setTimeout(function() {
    self.timeoutID = null;
    self._tickBound();
  }, this._delayMs);
};

EventScheduler.prototype._tick = function() {
  // A stale/orphaned timer firing after stop must not run the callback or
  // reschedule itself.
  if (!this.running || !this._state) {
    return;
  }

  var state = this._state;
  var t = this.audioContext.currentTime;

  if (state.startTime === null) {
    state.startTime = t;
    state.bufferedUntil = t;
  }

  if (state.bufferedUntil < t) {
    console.log('FELL BEHIND BY', t - state.bufferedUntil);
  }

  var bufferUntil = t + this._bufferDepth;

  var event = {
    begin: state.bufferedUntil,
    end: bufferUntil,
    relativeBegin: state.bufferedUntil - state.startTime,
    relativeEnd: bufferUntil - state.startTime,
    start: state.startTime,
  };

  state.bufferedUntil = bufferUntil;

  // The callback may stop the scheduler synchronously; re-check running before
  // scheduling the next tick.
  if (this._callback) {
    this._callback(event);
  }

  if (this.running) {
    this._scheduleNextTick();
  }
};

// Stop the scheduler. Idempotent: calling stop() when not running is a no-op
// (and does not invoke stop notifications again). When stopping, the pending
// timer is cleared, all per-start state is reset, and the stop notification(s)
// fire so the caller can clean up buffered-but-undue gates.
EventScheduler.prototype.stop = function(stopCallback) {
  if (!this.running) {
    return this;
  }

  this.running = false;

  if (this.timeoutID !== null) {
    if (this._clearTimeout) {
      this._clearTimeout(this.timeoutID);
    }
    this.timeoutID = null;
  }

  // Gather stop listeners (the one-shot argument, the start()-registered
  // onStop, and the public scheduler.onStop hook), deduplicated by reference.
  var handlers = [];
  if (typeof stopCallback === 'function') {
    handlers.push(stopCallback);
  }
  if (typeof this._onStop === 'function') {
    handlers.push(this._onStop);
  }
  if (typeof this.onStop === 'function') {
    handlers.push(this.onStop);
  }
  handlers = handlers.filter(function(handler, idx) {
    return handlers.indexOf(handler) === idx;
  });

  // Reset closure/callback state so a later start() is a completely fresh run.
  this._callback = null;
  this._onStop = null;
  this._state = null;

  for (var i = 0; i < handlers.length; i++) {
    handlers[i]();
  }

  return this;
};

module.exports = EventScheduler;
