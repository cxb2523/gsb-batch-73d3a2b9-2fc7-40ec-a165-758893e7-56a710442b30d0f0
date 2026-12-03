import { describe, expect, it } from 'vitest';
import { checkSend, nextDepth, type MessageLike } from './policy';

const m = (from: string | null, to: string, depth: number, createdAt = 0): MessageLike => ({
  from,
  to,
  depth,
  createdAt,
});
const opts = { maxDepth: 3, pairPerMinute: 2, now: 100_000 };

describe('team loop protection', () => {
  it('user messages start at depth 0; replies go one deeper', () => {
    expect(nextDepth(null, [])).toBe(0);
    expect(nextDepth('a', [])).toBe(1);
    expect(nextDepth('b', [m('a', 'b', 1), m(null, 'b', 0)])).toBe(2);
  });
  it('a ping-pong chain is stopped at the max depth', () => {
    const msgs: MessageLike[] = [];
    let from = 'a';
    let to = 'b';
    let stopped: string | null = null;
    for (let i = 0; i < 10 && !stopped; i++) {
      const depth = nextDepth(from, msgs);
      stopped = checkSend(from, to, depth, msgs, { ...opts, pairPerMinute: 100 });
      if (!stopped) msgs.push(m(from, to, depth, i));
      [from, to] = [to, from];
    }
    expect(stopped).toMatch(/Loop protection/);
    expect(msgs.length).toBe(3);
  });
  it('rate-limits a pair per minute and forbids self-messages', () => {
    const recent = [m('a', 'b', 1, 90_000), m('a', 'b', 1, 95_000)];
    expect(checkSend('a', 'b', 1, recent, opts)).toMatch(/Rate limit/);
    expect(checkSend('a', 'c', 1, recent, opts)).toBeNull();
    expect(checkSend('a', 'a', 1, [], opts)).toMatch(/itself/);
    expect(checkSend(null, 'b', 0, recent, opts)).toBeNull(); // the user is never limited
  });
});
