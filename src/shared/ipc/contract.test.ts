import { describe, expect, it } from 'vitest';
import { EVENT_NAMES, invokeContract } from './contract';

describe('ipc contract', () => {
  it('uses namespaced channel names', () => {
    for (const c of [...Object.keys(invokeContract), ...EVENT_NAMES]) expect(c).toMatch(/^[a-z]+:[a-zA-Z]+$/);
  });

  it('rejects unknown settings keys and bad values', () => {
    const s = invokeContract['settings:set'].req;
    expect(s.safeParse({ theme: 'dark' }).success).toBe(true);
    expect(s.safeParse({ theme: 'neon' }).success).toBe(false);
    expect(s.safeParse({ evil: 1 }).success).toBe(false);
    expect(s.safeParse({ accent: 'red' }).success).toBe(false);
  });
});
