'use strict';

// Acceptance test for the auto-gate / EnvGen / scheduler coordination fix.
//
// Drives the real EnvGen (../index.js), EventScheduler (../demo/src/scheduler.js)
// and AutoGateSequencer (../demo/src/auto-gate.js) with an injectable fake
// AudioContext that records setValueAtTime / setTargetAtTime /
// cancelScheduledValues calls and a manual fake timer backend.
//
// Sequence (per the task acceptance P5 / checks A1-A6):
//   enable auto-gate -> change interval/duty -> switch mode -> stop -> restart
// and asserts:
//   - gate times are strictly increasing along the submitted sequence,
//   - after a mode switch no old-mode setTargetAtTime target survives and the
//     envelope is continuous from the current value,
//   - after stop there is no future gate/automation residue and no live timer,
//   - scheduler start/stop are idempotent and restart re-anchors at now,
//   - regressive raw gates are rejected without corrupting the chain.

const test = require('node:test');
const assert = require('node:assert/strict');

const EnvGen = require('../index');
const EventScheduler = require('../demo/src/scheduler');
const AutoGateSequencer = require('../demo/src/auto-gate');
const {
  FakeAudioParam,
  FakeAudioContext,
  createFakeTimers,
  liveEvents,
} = require('./helpers/fake-audio');

const EPS = 1e-9;

// Advance the fake clock in 50ms steps, firing the scheduler's single pending
// timer at each step (mirrors the real 50ms tick interval).
function pumpTo(ctx, timers, targetTime, step) {
  step = step || 0.05;
  let guard = 0;
  while (ctx.currentTime < targetTime - 1e-12) {
    ctx.currentTime = Math.min(targetTime, ctx.currentTime + step);
    const fired = timers.runOne();
    assert.ok(fired, 'expected a pending scheduler timer while pumping to ' + targetTime);
    guard += 1;
    assert.ok(guard < 10000, 'pumpTo safety limit exceeded');
  }
}

function makeHarness(options) {
  options = options || {};
  const ctx = new FakeAudioContext(options.startTime || 0);
  const param = new FakeAudioParam('env-gain');
  const env = new EnvGen(ctx, param);
  const timers = createFakeTimers();
  const scheduler = new EventScheduler(ctx, {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  // Spy on every gate() call the coordinator makes (records the exact times
  // handed to the EnvGen). The mode setter / reconciliation rebuild internally
  // through segment primitives and therefore do not appear here.
  const gateCalls = [];
  const realGate = env.gate.bind(env);
  env.gate = function(on, time) {
    gateCalls.push({ on: on, time: time });
    return realGate(on, time);
  };

  let stopChainCalls = 0;
  const realStopChain = env.stopGateChain.bind(env);
  env.stopGateChain = function(time) {
    stopChainCalls += 1;
    return realStopChain(time);
  };

  const auto = new AutoGateSequencer({
    audioContext: ctx,
    env: env,
    scheduler: scheduler,
    spacing: options.spacing || 2.0,
    duty: options.duty || 0.5,
  });

  return { ctx, param, env, timers, scheduler, auto, gateCalls, getStopChainCalls: () => stopChainCalls };
}

test('A1/A2/A3/A6: full sequence enable -> params -> mode -> stop -> restart', () => {
  const h = makeHarness();
  const { ctx, param, env, timers, scheduler, auto, gateCalls } = h;

  // ---- 1. Enable auto-gate at currentTime = 0 -----------------------------
  auto.start();
  assert.equal(auto.isRunning(), true);
  assert.equal(scheduler.running, true);
  assert.equal(timers.size(), 1, 'exactly one scheduler timer chain after start');
  assert.deepEqual(gateCalls, [{ on: true, time: 0.01 }], 'first gate-on is led 10ms into the future');

  // Pump to t=0.95. The first cycle's off (on@0.01 + 0.5*2.0 = 1.01) only
  // enters the 0.1s look-ahead window at the t=0.95 tick.
  pumpTo(ctx, timers, 0.95);
  assert.deepEqual(
    gateCalls.map(g => [g.on, Number(g.time.toFixed(6))]),
    [[true, 0.01], [false, 1.01]],
    'default 2s / 50% pattern schedules one on/off pair'
  );
  const tChangeParams = ctx.currentTime; // ~0.95
  const valueBeforeParamChange = env.valueAtTime(tChangeParams);
  assert.ok(valueBeforeParamChange > 0 && valueBeforeParamChange < 1);

  // ---- 2. Change interval (2.0 -> 0.5) and duty (50% -> 80%) --------------
  auto.setSpacing(0.5);
  auto.setDutyPercent(80); // exercises the demo's percent input path
  assert.ok(Math.abs(auto.spacing - 0.5) < EPS);
  assert.ok(Math.abs(auto.duty - 0.8) < EPS);

  // Parameter reconciliation cancels/rebuilds at "now" but does not emit gate
  // calls itself; the pre-change gate log is untouched.
  assert.equal(gateCalls.length, 2);
  assert.ok(
    param.calls.some(c => c.method === 'cancelScheduledValues' && Math.abs(c.time - tChangeParams) < EPS),
    'parameter change must cancel queued automation at currentTime'
  );
  // Continuity anchor emitted by the rebuild matches the pre-change value.
  const paramAnchor = param.calls
    .filter(c => c.method === 'setValueAtTime' && Math.abs(c.time - tChangeParams) < EPS)
    .pop();
  assert.ok(paramAnchor, 'rebuild emits a continuity setValueAtTime at the change time');
  assert.ok(Math.abs(paramAnchor.value - valueBeforeParamChange) < 1e-9,
    'parameter-change rebuild continues from the current envelope value');

  // Pump to t=1.30; the reconciled cursor off is at ~0.95 + 0.8*0.5 = 1.35 and
  // is submitted by the t=1.30 tick (window end ~1.40).
  pumpTo(ctx, timers, 1.30);
  const tModeSwitch = ctx.currentTime;
  const valueBeforeModeSwitch = env.valueAtTime(tModeSwitch);
  const lastGateBeforeMode = gateCalls[gateCalls.length - 1];
  assert.ok(Math.abs(lastGateBeforeMode.time - (tChangeParams + 0.4)) < 1e-9 ||
            lastGateBeforeMode.time > tChangeParams,
    'new-pattern boundary submitted after reconciliation');

  // ---- 3. Switch mode ADSR -> AD while a future gate is queued ------------
  const callMark = param.calls.length;
  auto.setMode('AD');

  assert.equal(env.mode, 'AD', 'mode change is immediate');
  const modeCalls = param.calls.slice(callMark);
  assert.ok(
    modeCalls.some(c => c.method === 'cancelScheduledValues' && Math.abs(c.time - tModeSwitch) < EPS),
    'mode switch cancels the old chain at currentTime'
  );

  // Continuity: the AD rebuild anchors exactly at the pre-switch value.
  const modeAnchor = modeCalls.find(
    c => c.method === 'setValueAtTime' && Math.abs(c.time - tModeSwitch) < EPS
  );
  assert.ok(modeAnchor, 'mode rebuild emits a continuity anchor at the switch time');
  assert.ok(Math.abs(modeAnchor.value - valueBeforeModeSwitch) < 1e-9,
    `mode switch must be continuous: anchor=${modeAnchor.value} before=${valueBeforeModeSwitch}`);

  // No old-mode (ADSR sustain target 0.5) setTargetAtTime target is emitted
  // by the rebuild; the AD chain only targets the attack overshoot and 0.
  const staleSustainTargets = modeCalls.filter(
    c => c.method === 'setTargetAtTime' && Math.abs(c.target - env.sustainLevel) < 1e-12
  );
  assert.equal(staleSustainTargets.length, 0, 'no old ADSR sustain automation after switching to AD');

  const tracked = env._scheduledSegments;
  assert.ok(tracked.length >= 2);
  assert.equal(tracked[tracked.length - 1].targetValue, 0,
    'rebuilt AD chain ends in decay to INITIAL_LEVEL (0)');
  assert.ok(!tracked.some(s => Math.abs(s.targetValue - 0.5) < 1e-12),
    'tracked segments contain no old sustain target');

  // Replaying the call log with cancel semantics leaves the old *future* chain
  // revoked. Note an old setTarget event whose begin time is before the switch
  // (a phase already running) remains in the raw replay list but is superseded
  // at the switch by the new setValue anchor — exactly the library's standard
  // interrupt pattern. What must not survive is any live event at/after the
  // switch carrying an old-mode target.
  const liveAfterMode = liveEvents(param);
  const futureLiveAfterMode = liveAfterMode.filter(e => e.time >= tModeSwitch - EPS);
  assert.ok(
    !futureLiveAfterMode.some(e => e.method === 'setTargetAtTime' && Math.abs(e.target - 0.5) < 1e-12),
    'effective automation at/after the mode switch has no ADSR sustain target'
  );
  assert.ok(
    futureLiveAfterMode.some(e => e.method === 'setTargetAtTime' && e.target === 0),
    'new AD decay-to-zero is present in the effective future timeline'
  );

  // The controller re-anchored its cursor from the current gate state (on).
  assert.equal(auto._cursorOn, false);
  assert.ok(auto._cursorTime > tModeSwitch);

  // Pump to t=2.0, exercising AD-mode boundaries (off in AD is ignored by the
  // envelope but the pattern still advances; the on re-triggers continuity).
  pumpTo(ctx, timers, 2.0);

  // ---- 4. Stop auto-gate --------------------------------------------------
  const tStop = ctx.currentTime;
  const gateCountAtStop = gateCalls.length;
  auto.stop();

  assert.equal(auto.isRunning(), false);
  assert.equal(scheduler.running, false);
  assert.equal(scheduler.timeoutID, null);
  assert.equal(timers.size(), 0, 'stop clears the pending scheduler timer');
  assert.equal(auto._cursorTime, null, 'sequencer cursor cleared on stop');
  assert.equal(h.getStopChainCalls(), 1, 'scheduler stop notification revokes the EnvGen chain');

  // No gate calls after stop (nothing can tick: the timer is gone).
  assert.equal(gateCalls.length, gateCountAtStop);

  // EnvGen chain collapsed to a single release segment starting at the stop time.
  assert.equal(env._scheduledSegments.length, 1);
  assert.ok(Math.abs(env._scheduledSegments[0].beginTime - tStop) < EPS);
  assert.equal(env._scheduledSegments[0].targetValue, 0);

  // No future automation residue in the effective AudioParam timeline.
  const liveAfterStop = liveEvents(param);
  assert.ok(liveAfterStop.every(e => e.time <= tStop + EPS),
    'no automation event with time after stop remains');
  assert.ok(
    param.calls.some(c => c.method === 'cancelScheduledValues' && Math.abs(c.time - tStop) < EPS),
    'stop issued cancelScheduledValues at the stop time'
  );

  // Simulate time passing while stopped, then ensure no deferred gates appear.
  ctx.currentTime = tStop + 1.0;
  assert.equal(gateCalls.length, gateCountAtStop);

  // ---- 5. Restart from the new currentTime (no old counts) ---------------
  ctx.currentTime = 2.5;
  const restartGateIndex = gateCalls.length;
  auto.start();

  assert.equal(auto.isRunning(), true);
  assert.equal(scheduler.running, true);
  assert.equal(timers.size(), 1, 'restart has exactly one timer chain');

  const firstRestartGate = gateCalls[restartGateIndex];
  assert.equal(firstRestartGate.on, true);
  assert.ok(Math.abs(firstRestartGate.time - (2.5 + 0.01)) < 1e-12,
    `restart first gate anchored at new currentTime+lead, got ${firstRestartGate.time}`);

  // Pump through several new cycles with the updated 0.5s / 80% parameters.
  pumpTo(ctx, timers, 3.0);

  // ---- Global invariant: every submitted gate time is strictly increasing -
  for (let i = 1; i < gateCalls.length; i++) {
    assert.ok(gateCalls[i].time > gateCalls[i - 1].time,
      `gate time regression at #${i}: ${gateCalls[i - 1].time} -> ${gateCalls[i].time}`);
  }

  // New cadence after restart: high phase = 0.8*0.5 = 0.4s, low gap = 0.2*0.5 = 0.1s.
  const postRestart = gateCalls.slice(restartGateIndex);
  assert.deepEqual(postRestart.map(g => g.on), [true, false, true]);
  assert.ok(Math.abs((postRestart[1].time - postRestart[0].time) - 0.4) < 1e-9,
    'duty cycle takes effect after restart');
  assert.ok(Math.abs((postRestart[2].time - postRestart[1].time) - 0.1) < 1e-9,
    'interval period takes effect after restart');

  // Clean shutdown of the fake chain.
  auto.stop();
  assert.equal(timers.size(), 0);
});

test('A1 focused: parameter changes rearrange pending gates to new spacing/duty', () => {
  const h = makeHarness({ spacing: 2.0, duty: 0.5 });
  const { ctx, timers, auto, gateCalls } = h;

  auto.start();
  pumpTo(ctx, timers, 0.95);
  assert.equal(gateCalls.length, 2); // on@0.01, off@1.01 under old 2s period

  // Change to a fast 0.5s period / 80% duty while the old off is still queued.
  auto.setSpacing(0.5);
  auto.setDuty(0.8);
  pumpTo(ctx, timers, 4.0);

  // Global monotonicity across the reconciliation boundary.
  for (let i = 1; i < gateCalls.length; i++) {
    assert.ok(gateCalls[i].time > gateCalls[i - 1].time, 'strictly increasing gate times');
  }

  // Extract on-transition times after the change (the reconciled generation).
  const onTimes = gateCalls.filter(g => g.on).map(g => g.time);
  // Pre-change on is 0.01; post-change ons start at 1.45, 1.95, 2.45, ...
  const postOns = onTimes.filter(t => t > 1.0);
  assert.ok(postOns.length >= 4, 'expected several new-period ons, got ' + postOns.length);
  for (let i = 1; i < postOns.length; i++) {
    assert.ok(Math.abs((postOns[i] - postOns[i - 1]) - 0.5) < 1e-9,
      `new spacing 0.5s effective between ons: ${postOns[i - 1]} -> ${postOns[i]}`);
  }

  // Verify duty ratios on complete post-change high/low intervals.
  const post = gateCalls.filter(g => g.time > 0.95);
  for (let i = 0; i + 2 < post.length; i += 2) {
    if (post[i].on === true && post[i + 1].on === false && post[i + 2].on === true) {
      const high = post[i + 1].time - post[i].time;
      const low = post[i + 2].time - post[i + 1].time;
      assert.ok(Math.abs(high - 0.4) < 1e-9, `high phase 0.4s, got ${high}`);
      assert.ok(Math.abs(low - 0.1) < 1e-9, `low phase 0.1s, got ${low}`);
    }
  }

  auto.stop();
});

test('A4: scheduler start is idempotent, stop resets state and notifies, restart re-anchors', () => {
  const ctx = { currentTime: 0 };
  const timers = createFakeTimers();
  const scheduler = new EventScheduler(ctx, {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  let ticks = 0;
  const callback = () => { ticks += 1; };
  let stopNotifications = 0;
  const onStop = () => { stopNotifications += 1; };

  scheduler.start(callback, onStop);
  scheduler.start(callback, onStop); // must not stack a second chain
  scheduler.start(callback);        // third start also a no-op

  assert.equal(ticks, 1, 'immediate first tick only');
  assert.equal(timers.size(), 1, 'exactly one pending timer despite repeated start');
  assert.equal(scheduler.running, true);

  assert.equal(timers.runOne(), true);
  assert.equal(ticks, 2, 'scheduled tick fires');
  assert.equal(timers.size(), 1, 'chain reschedules exactly one timer');

  scheduler.stop(); // registered onStop notification
  assert.equal(scheduler.running, false);
  assert.equal(scheduler.timeoutID, null);
  assert.equal(timers.size(), 0);
  assert.equal(stopNotifications, 1, 'stop notified the caller once');
  assert.equal(scheduler._state, null, 'per-start closure state reset');

  scheduler.stop(); // idempotent
  assert.equal(stopNotifications, 1, 'repeat stop does not notify again');

  // Restart after time advanced: first event window is based on new currentTime.
  ctx.currentTime = 10;
  let firstEvent = null;
  scheduler.start((event) => { firstEvent = event; });
  assert.ok(firstEvent, 'restart runs an immediate tick');
  assert.equal(firstEvent.start, 10);
  assert.equal(firstEvent.begin, 10);
  assert.ok(Math.abs(firstEvent.end - 10.1) < EPS);
  assert.equal(timers.size(), 1, 'restart has one timer chain');

  let oneShot = 0;
  scheduler.stop(() => { oneShot += 1; });
  assert.equal(oneShot, 1);
  assert.equal(timers.size(), 0);
});

test('A5: regressive gate time is warned/ignored and does not corrupt the chain', () => {
  const ctx = new FakeAudioContext(0);
  const param = new FakeAudioParam();
  const env = new EnvGen(ctx, param);

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => { warnings.push(String(message)); };
  try {
    env.gateOn(0.5);
    assert.equal(env._lastGateTime, 0.5);

    env.gateOff(0.2); // earlier than the previous gate -> must be rejected
    assert.ok(warnings.some(w => /earlier than a previous gate/.test(w)),
      'expected a warning for regressive gate');
    assert.equal(env._lastGateTime, 0.5, 'monotonic baseline unchanged');
    assert.equal(env._gateEvents.length, 2, 'rejected gate not added to the log');

    // The chain remains usable: a later gate is accepted and scheduled.
    env.gateOff(0.6);
    assert.equal(env._lastGateTime, 0.6);
    assert.equal(env._gateEvents.length, 3);

    // Mode switch on top of the intact chain still works.
    env.mode = 'AD';
    assert.equal(env.mode, 'AD');
    assert.ok(param.calls.some(c => c.method === 'cancelScheduledValues'));
  } finally {
    console.warn = originalWarn;
  }
});

test('A2 direct: mode setter cancels a far-future queued chain and rebuilds continuously', () => {
  const ctx = new FakeAudioContext(0);
  const param = new FakeAudioParam();
  const env = new EnvGen(ctx, param);

  // Reproduce the original bug shape: eager pair with a far-future off.
  env.gate(true, 0.1);
  env.gate(false, 2.0);

  // Switch mode at now=0.5 while the off at 2.0 (and ADSR decay) is queued.
  ctx.currentTime = 0.5;
  const valueBefore = env.valueAtTime(0.5);
  const mark = param.calls.length;

  env.mode = 'AD';

  const newCalls = param.calls.slice(mark);
  assert.ok(newCalls.some(c => c.method === 'cancelScheduledValues' && c.time === 0.5));

  const anchor = newCalls.find(c => c.method === 'setValueAtTime' && c.time === 0.5);
  assert.ok(anchor, 'continuity anchor emitted at switch time');
  assert.ok(Math.abs(anchor.value - valueBefore) < 1e-9,
    `continuous value: anchor=${anchor.value} before=${valueBefore}`);

  // Only AD-mode targets (attack overshoot and 0) are emitted after the switch.
  const targets = newCalls.filter(c => c.method === 'setTargetAtTime').map(c => c.target);
  assert.ok(targets.some(t => t === 0), 'AD decay to zero scheduled');
  assert.ok(!targets.some(t => Math.abs(t - 0.5) < 1e-12), 'no ADSR sustain target');

  // The cancelled far-future release at t=2.0 is gone from the live timeline.
  const live = liveEvents(param);
  assert.ok(!live.some(e => e.time >= 2.0), 'far-future old gate automation cancelled');
  assert.ok(!live.some(e => e.method === 'setTargetAtTime' && Math.abs(e.target - 0.5) < 1e-12),
    'old ADSR decay-to-sustain event removed by cancellation');
});

test('controller: param edits while stopped apply on next start from currentTime', () => {
  const h = makeHarness();
  const { ctx, timers, auto, gateCalls } = h;

  // Change parameters before ever starting: values are stored but no chain.
  auto.setSpacing(0.25);
  auto.setDutyPercent(40);
  assert.equal(gateCalls.length, 0);
  assert.equal(timers.size(), 0);

  ctx.currentTime = 5;
  auto.start();
  assert.equal(timers.size(), 1);
  assert.equal(gateCalls.length, 1);
  assert.equal(gateCalls[0].on, true);
  assert.ok(Math.abs(gateCalls[0].time - 5.01) < 1e-12, 'start anchored at current time');

  // Pump enough to observe the first off under 0.25s / 40%.
  pumpTo(ctx, timers, 5.3);
  const times = gateCalls.map(g => g.time);
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] > times[i - 1], 'strict increase');
  }
  // First off = 5.01 + 0.4*0.25 = 5.11
  const firstOff = gateCalls.find(g => g.on === false);
  assert.ok(firstOff, 'off transition scheduled');
  assert.ok(Math.abs(firstOff.time - 5.11) < 1e-9, `duty/spacing applied on fresh start: ${firstOff.time}`);

  auto.stop();
  assert.equal(timers.size(), 0);
});

test('controller: rapid start/stop/start never stacks timer chains', () => {
  const h = makeHarness();
  const { ctx, timers, auto, scheduler } = h;

  for (let cycle = 0; cycle < 5; cycle++) {
    ctx.currentTime = cycle * 10;
    auto.start();
    auto.start(); // idempotent
    assert.equal(timers.size(), 1, `one timer during run ${cycle}`);
    assert.equal(scheduler.running, true);
    auto.stop();
    auto.stop(); // idempotent
    assert.equal(timers.size(), 0, `no timer after stop ${cycle}`);
    assert.equal(scheduler.running, false);
  }

  // Final restart still works and anchors at the latest clock.
  ctx.currentTime = 99;
  auto.start();
  assert.equal(timers.size(), 1);
  assert.ok(Math.abs(auto.gateLog[auto.gateLog.length - 1].time - 99.01) < 1e-12);
  auto.stop();
});

test('controller: mode switch while stopped rebuilds immediately and restart is clean', () => {
  const h = makeHarness();
  const { ctx, env, param, auto } = h;

  ctx.currentTime = 1;
  auto.start();
  auto.stop();
  const callsAfterStop = param.calls.length;

  // Switching mode while the sequencer is stopped still affects the EnvGen now.
  ctx.currentTime = 2;
  auto.setMode('ASR');
  assert.equal(env.mode, 'ASR');
  const newCalls = param.calls.slice(callsAfterStop);
  assert.ok(newCalls.some(c => c.method === 'cancelScheduledValues' && c.time === 2));

  // Restart begins a fresh pattern regardless of the stopped mode switch.
  ctx.currentTime = 3;
  auto.start();
  const last = auto.gateLog[auto.gateLog.length - 1];
  assert.equal(last.on, true);
  assert.ok(Math.abs(last.time - 3.01) < 1e-12);
  auto.stop();
});

test('legacy API: gateOn/gateOff defaults and repeated same-time gates still work', () => {
  const ctx = new FakeAudioContext(0.25);
  const param = new FakeAudioParam();
  const env = new EnvGen(ctx, param);

  env.gateOn(); // defaults to currentTime 0.25
  assert.equal(env._lastGateTime, 0.25);
  env.gateOn(0.25); // repeated on at the same time is allowed
  env.gateOff();    // default currentTime again (equal baseline allowed)
  assert.equal(env._lastGateTime, 0.25);

  const setTargets = param.calls.filter(c => c.method === 'setTargetAtTime');
  assert.ok(setTargets.length >= 2, 'attack and release segments scheduled');
  assert.ok(param.calls.some(c => c.method === 'cancelScheduledValues'));
});
