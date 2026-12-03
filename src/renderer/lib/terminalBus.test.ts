import { describe, expect, it } from 'vitest';
import { unseen } from './terminalBus';

describe('unseen', () => {
  const seed = { run: 1, end: 10 };
  it('drops chunks fully covered by the scrollback', () => {
    expect(unseen(seed, { run: 1, offset: 5, data: '12345' })).toBe('');
  });
  it('keeps only the new tail of an overlapping chunk', () => {
    expect(unseen(seed, { run: 1, offset: 8, data: 'abcd' })).toBe('cd');
  });
  it('keeps chunks after the scrollback', () => {
    expect(unseen(seed, { run: 1, offset: 10, data: 'xy' })).toBe('xy');
  });
  it('treats a new run as entirely new', () => {
    expect(unseen(seed, { run: 2, offset: 0, data: 'hello' })).toBe('hello');
  });
});
