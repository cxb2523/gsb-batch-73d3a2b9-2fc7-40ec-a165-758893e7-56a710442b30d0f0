import { describe, expect, it } from 'vitest';
import { effectivePermission, parseGithubSource } from './skills';

describe('parseGithubSource', () => {
  it('parses URLs and shorthand', () => {
    expect(parseGithubSource('https://github.com/acme/skills/tree/main/pdf-tools')).toEqual({
      owner: 'acme',
      repo: 'skills',
      ref: 'main',
      path: 'pdf-tools',
    });
    expect(parseGithubSource('acme/skills')).toEqual({ owner: 'acme', repo: 'skills', ref: null, path: '' });
    expect(parseGithubSource('github.com/acme/skills/blob/v2/a/b/SKILL.md')).toEqual({
      owner: 'acme',
      repo: 'skills',
      ref: 'v2',
      path: 'a/b',
    });
  });
  it('rejects junk and traversal', () => {
    expect(() => parseGithubSource('not a url')).toThrow();
    expect(() => parseGithubSource('acme/skills/../../etc')).toThrow();
    expect(() => parseGithubSource('acme/skills/tree/$(rm)/x')).toThrow();
  });
});

describe('effectivePermission', () => {
  const rule = (pattern: string, permission: 'allow' | 'ask' | 'deny', projectId: string | null = null) => ({
    id: pattern,
    projectId,
    agent: null,
    pattern,
    permission,
  });
  it('last matching rule wins, project after global', () => {
    const rules = [rule('*', 'allow'), rule('internal-*', 'deny'), rule('internal-ok', 'ask', 'p1')];
    expect(effectivePermission(rules, 'pdf')).toBe('allow');
    expect(effectivePermission(rules, 'internal-x')).toBe('deny');
    expect(effectivePermission(rules, 'internal-ok')).toBe('ask');
    expect(effectivePermission([], 'x')).toBeNull();
  });
});
