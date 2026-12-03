import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightTrack } from '../src/mission/flight.js';

// A round that will land `t` seconds after it was fired.
const round = (t) => ({ t, timeLeft: t, point: { y: 0 } });

test('advance while running consumes flight time and returns landed rounds', () => {
  const flight = new FlightTrack();
  const a = flight.launch(round(0.5));
  const b = flight.launch(round(1.0));

  assert.deepEqual(flight.advance(0.2, true), []);
  assert.equal(flight.length, 2);
  assert.equal(a.timeLeft, 0.3);

  assert.deepEqual(flight.advance(0.4, true), [a]);
  assert.equal(flight.length, 1);
  assert.equal(b.timeLeft, 0.4);
});

test('advance while not running freezes flight time and lands nothing', () => {
  const flight = new FlightTrack();
  const a = flight.launch(round(0.25));

  // A long tick while paused must not consume any of the remaining flight.
  assert.deepEqual(flight.advance(10, false), []);
  assert.equal(flight.length, 1);
  assert.equal(a.timeLeft, 0.25);

  // After resuming, it needs only the remaining time to land.
  assert.deepEqual(flight.advance(0.2, true), []);
  assert.deepEqual(flight.advance(0.1, true), [a]);
});

test('purge drops rounds without settling them', () => {
  const flight = new FlightTrack();
  flight.launch(round(2));
  flight.purge();
  assert.equal(flight.length, 0);
  assert.deepEqual(flight.advance(5, true), []);
});

test('reset starts a new epoch and rejects rounds from the previous mission', () => {
  const flight = new FlightTrack();
  const old = flight.launch(round(1));
  assert.equal(flight.belongs(old), true);

  flight.reset();
  assert.equal(flight.length, 0);
  assert.equal(flight.belongs(old), false);

  const fresh = flight.launch(round(1));
  assert.equal(flight.belongs(fresh), true);
  assert.equal(flight.belongs(old), false);
});

test('a slow tick can land several rounds at once', () => {
  const flight = new FlightTrack();
  const a = flight.launch(round(0.1));
  const b = flight.launch(round(0.2));
  const c = flight.launch(round(0.6));

  assert.deepEqual(flight.advance(0.3, true), [a, b]);
  assert.equal(flight.length, 1);
  assert.deepEqual(flight.advance(0.5, true), [c]);
});
