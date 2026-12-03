import { describe, expect, it } from 'vitest';
import { attribute, conflictFor, type Touch } from './attribution';

describe('attribute', () => {
  it('one active session is certain', () => {
    expect(
      attribute(10_000, [
        { id: 'a', status: 'working', lastActivity: 9_000 },
        { id: 'b', status: 'idle', lastActivity: 0 },
      ]),
    ).toEqual({ ids: ['a'], certain: true });
  });
  it('several active sessions are all attributed, uncertain', () => {
    expect(
      attribute(10_000, [
        { id: 'a', status: 'working', lastActivity: 7_000 },
        { id: 'b', status: 'idle', lastActivity: 5_000 },
      ]),
    ).toEqual({ ids: ['a', 'b'], certain: false });
  });
  it('prefers the session whose recent output names the file', () => {
    const text: Record<string, string> = { a: 'Edit src/app.ts', b: 'Running tests…' };
    expect(
      attribute(
        10_000,
        [
          { id: 'a', status: 'working', lastActivity: 9_900 },
          { id: 'b', status: 'working', lastActivity: 9_950 },
        ],
        { path: 'src/app.ts', recentText: (id) => text[id]! },
      ),
    ).toEqual({ ids: ['a'], certain: true });
  });
  it('falls back to the session that printed right around the write', () => {
    expect(
      attribute(10_000, [
        { id: 'a', status: 'working', lastActivity: 9_800 },
        { id: 'b', status: 'working', lastActivity: 4_000 },
      ]),
    ).toEqual({ ids: ['a'], certain: true });
  });
  it('no active session means a manual edit', () => {
    expect(attribute(100_000, [{ id: 'a', status: 'idle', lastActivity: 0 }])).toEqual({ ids: [], certain: false });
  });
});

describe('conflictFor', () => {
  const t = (sessionId: string, firstTs: number, lastTs = firstTs, certain = true): Touch => ({
    sessionId,
    firstTs,
    lastTs,
    certain,
  });
  const opts = { claimsEnabled: false, windowMs: 30 * 60_000 };

  it('flags two sessions editing the same file', () => {
    expect(conflictFor('b', true, 2000, [t('a', 1000)], opts)).toEqual({ kind: 'overlap', others: ['a'] });
  });
  it('ignores the same session and uncertain touches', () => {
    expect(conflictFor('a', true, 2000, [t('a', 1000)], opts)).toBeNull();
    expect(conflictFor('b', false, 2000, [t('a', 1000)], opts)).toBeNull();
    expect(conflictFor('b', true, 2000, [t('a', 1000, 1000, false)], opts)).toBeNull();
  });
  it('ignores stale touches outside the window', () => {
    expect(conflictFor('b', true, 60 * 60_000, [t('a', 0)], opts)).toBeNull();
  });
  it('with claims on, the first toucher owns the file', () => {
    expect(conflictFor('b', false, 2000, [t('a', 1000, 1000, false)], { ...opts, claimsEnabled: true })).toEqual({
      kind: 'claim',
      others: ['a'],
    });
  });
});
