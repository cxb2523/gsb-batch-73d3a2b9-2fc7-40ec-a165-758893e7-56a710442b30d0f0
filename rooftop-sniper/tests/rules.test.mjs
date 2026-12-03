import test from 'node:test';
import assert from 'node:assert/strict';
import { missionOutcome } from '../src/mission/rules.js';

const base = {
  civHits: 0,
  hostilesRemaining: 3,
  timeLeft: 90,
  ammoLeft: 4,
  inFlight: 0,
  maxCivilianHits: 2,
};

test('a running mission with ammo and time left does not end', () => {
  assert.equal(missionOutcome(base), null);
});

test('civilian limit fails the mission', () => {
  const out = missionOutcome({ ...base, civHits: 2 });
  assert.equal(out.success, false);
  assert.equal(out.timeout, false);
  assert.match(out.reason, /civilians/);
});

test('clearing every hostile succeeds', () => {
  const out = missionOutcome({ ...base, hostilesRemaining: 0 });
  assert.equal(out.success, true);
});

test('running out of time fails', () => {
  const out = missionOutcome({ ...base, timeLeft: 0 });
  assert.equal(out.success, false);
  assert.equal(out.timeout, true);
});

test('out of ammunition only fails once nothing is in the air', () => {
  // The last round is still flying: the mission must not be called a loss yet.
  assert.equal(missionOutcome({ ...base, ammoLeft: 0, inFlight: 1 }), null);

  const out = missionOutcome({ ...base, ammoLeft: 0, inFlight: 0 });
  assert.equal(out.success, false);
  assert.match(out.reason, /Out of ammunition/);
});

test('the civilian failure takes priority over an empty magazine', () => {
  const out = missionOutcome({ ...base, civHits: 2, ammoLeft: 0 });
  assert.match(out.reason, /civilians/);
});
