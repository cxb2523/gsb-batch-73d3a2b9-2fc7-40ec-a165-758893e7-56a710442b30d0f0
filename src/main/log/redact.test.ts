import { describe, expect, it } from 'vitest';
import { redact, redactValue, registerSecret } from './redact';

// Fake values assembled at runtime so the repo secret scanner never sees a literal token.
const fakeGh = 'ghp_' + 'A'.repeat(36);
const fakeSk = 'sk-' + 'b'.repeat(40);

describe('redact', () => {
  it('removes common key formats', () => {
    expect(redact(`token ${fakeGh} here`)).not.toContain(fakeGh);
    expect(redact(`key=${fakeSk}`)).not.toContain(fakeSk);
  });

  it('keeps the Bearer prefix but hides the value', () => {
    expect(redact('Authorization: Bearer abcdefghijklmnop')).toMatch(/Bearer \[REDACTED\]/);
  });

  it('redacts registered secrets verbatim', () => {
    registerSecret('my-very-private-value');
    expect(redact('x my-very-private-value y')).toBe('x [REDACTED] y');
  });

  it('blanks sensitive keys in objects', () => {
    expect(redactValue({ apiKey: 'zzz', nested: { authorization: 'q' }, ok: 'fine' })).toEqual({
      apiKey: '[REDACTED]',
      nested: { authorization: '[REDACTED]' },
      ok: 'fine',
    });
  });
});
