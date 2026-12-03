import { assert, assertEquals } from '../deps.ts'
import {
  bytebeatDeltas,
  evaluateBytebeat,
  validateBytebeat,
} from '../src/bytebeat-utils.js'

Deno.test('validateBytebeat accepts plain expressions of t', () => {
  assert(validateBytebeat('t'))
  assert(validateBytebeat('t & t >> 8'))
  assert(validateBytebeat('t * (t >> 9 | t >> 13) & 15'))
})

Deno.test('validateBytebeat accepts expressions of t and tt', () => {
  assert(validateBytebeat('t & tt >> 8'))
  assert(validateBytebeat('(t % 255) / 128 - 1'))
})

Deno.test('validateBytebeat rejects syntax errors', () => {
  assertEquals(validateBytebeat('t &'), false)
  assertEquals(validateBytebeat('((t'), false)
  assertEquals(validateBytebeat('t t'), false)
})

Deno.test('validateBytebeat rejects runtime errors', () => {
  assertEquals(validateBytebeat('missingFn(t)'), false)
  assertEquals(validateBytebeat('null.x'), false)
})

Deno.test('validateBytebeat rejects non-number results', () => {
  assertEquals(validateBytebeat('"hello"'), false)
  assertEquals(validateBytebeat('undefined'), false)
  assertEquals(validateBytebeat('[t]'), false)
})

Deno.test('evaluateBytebeat binds t and tt parameters', () => {
  assertEquals(evaluateBytebeat('t * 2')(3), 6)
  assertEquals(evaluateBytebeat('tt')(0, 5), 5)
  assertEquals(evaluateBytebeat('t + tt')(2, 3), 5)
})

Deno.test('evaluateBytebeat exposes Math helpers and int()', () => {
  assertEquals(evaluateBytebeat('floor(1.9) + abs(-2)')(), 3)
  assertEquals(evaluateBytebeat('int("A")')(), 65)
})

Deno.test('bytebeatDeltas advances t at `frequency` per second', () => {
  const sampleRate = 48000
  const frequency = 8000
  const { tDelta } = bytebeatDeltas({ frequency, tempo: 120, sampleRate })
  // One second of samples must advance t by exactly `frequency`.
  assertEquals(tDelta * sampleRate, frequency)
})

Deno.test('bytebeatDeltas advances tt at 8192/120 per tempo unit', () => {
  const sampleRate = 48000
  const { ttDelta } = bytebeatDeltas({ frequency: 8000, tempo: 120, sampleRate })
  assertEquals(ttDelta * sampleRate, 8192)
  // Doubling the tempo doubles the tt advance per second.
  const faster = bytebeatDeltas({ frequency: 8000, tempo: 240, sampleRate })
  assertEquals(faster.ttDelta, ttDelta * 2)
})

Deno.test('bytebeatDeltas tracks the sample rate so t/tt stay consistent after a rate switch', () => {
  const slow = bytebeatDeltas({ frequency: 8000, tempo: 120, sampleRate: 8000 })
  const fast = bytebeatDeltas({ frequency: 8000, tempo: 120, sampleRate: 48000 })
  // Same musical advance per second regardless of the context sample rate.
  assertEquals(slow.tDelta * 8000, fast.tDelta * 48000)
  assertEquals(slow.ttDelta * 8000, fast.ttDelta * 48000)
})
