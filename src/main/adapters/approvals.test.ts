import { describe, expect, it } from 'vitest';
import { configDisablesApprovals, flagsDisableApprovals, parseJsonc } from './approvals';

describe('approvals-off detection', () => {
  it('detects bypass flags', () => {
    expect(flagsDisableApprovals(['--model', 'x', '--auto'])).toMatch(/--auto/);
    expect(flagsDisableApprovals(['--dangerously-skip-permissions'])).toBeTruthy();
    expect(flagsDisableApprovals(['--continue'])).toBeNull();
  });
  it('reads OpenCode V1 and V2 permission shapes', () => {
    expect(configDisablesApprovals({ permission: 'allow' })).toBe(true);
    expect(configDisablesApprovals({ permission: { '*': 'allow' } })).toBe(true);
    expect(configDisablesApprovals({ permission: { '*': 'allow', bash: 'ask' } })).toBe(false);
    expect(configDisablesApprovals({ permissions: [{ action: '*', effect: 'allow' }] })).toBe(true);
    expect(configDisablesApprovals({ permissions: [{ action: 'shell', resource: 'git *', effect: 'allow' }] })).toBe(
      false,
    );
    expect(configDisablesApprovals({})).toBe(false);
  });
  it('parses JSONC with comments and trailing commas', () => {
    expect(parseJsonc('{\n // c\n "a": "http://x", /* b */ "b": [1,2,],\n}')).toEqual({ a: 'http://x', b: [1, 2] });
  });
});
