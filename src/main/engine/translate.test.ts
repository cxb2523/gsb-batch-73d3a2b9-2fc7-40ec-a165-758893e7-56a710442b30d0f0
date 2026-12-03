import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@shared/types';
import {
  applyDelta,
  applyMessage,
  applyPart,
  errorText,
  toMessages,
  toPart,
  toPermission,
  toolVerb,
} from './translate';

// Shapes recorded from a live `opencode serve` (1.19.6) session.
const user = {
  info: {
    id: 'msg_u',
    role: 'user',
    sessionID: 'ses_1',
    time: { created: 1 },
    agent: 'build',
    model: { providerID: 'opencode', modelID: 'big-pickle' },
  },
  parts: [{ type: 'text', text: 'Reply with pong', messageID: 'msg_u', sessionID: 'ses_1', id: 'prt_u1' }],
};
const asst = {
  info: {
    id: 'msg_a',
    role: 'assistant',
    sessionID: 'ses_1',
    time: { created: 2, completed: 5 },
    providerID: 'opencode',
    modelID: 'big-pickle',
    tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0,
  },
  parts: [
    { type: 'step-start', id: 'prt_s', messageID: 'msg_a', sessionID: 'ses_1' },
    { type: 'text', text: 'pong', id: 'prt_t', messageID: 'msg_a', sessionID: 'ses_1', time: { start: 3, end: 4 } },
    {
      type: 'tool',
      tool: 'read',
      callID: 'c1',
      id: 'prt_r',
      messageID: 'msg_a',
      sessionID: 'ses_1',
      state: {
        status: 'completed',
        input: { filePath: 'a.py' },
        output: 'x',
        title: 'a.py',
        metadata: {},
        time: { start: 3, end: 4 },
      },
    },
  ],
};

describe('OpenCode → chat translation', () => {
  it('converts history', () => {
    const m = toMessages([user, asst] as never);
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant']);
    expect(m[0]!.parts[0]!.text).toBe('Reply with pong');
    expect(m[1]!).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle', tokens: { input: 10, output: 2 } });
    expect(m[1]!.parts.find((p) => p.type === 'tool')!.tool).toMatchObject({
      name: 'read',
      status: 'completed',
      title: 'a.py',
    });
  });

  it('streams deltas into parts and upserts updates', () => {
    const msgs: ChatMessage[] = [];
    applyMessage(msgs, { id: 'msg_a', role: 'assistant', createdAt: 2 });
    applyPart(msgs, toPart({ type: 'text', text: '', id: 'prt_t', messageID: 'msg_a' })!);
    applyDelta(msgs, 'msg_a', 'prt_t', 'text', 'po');
    applyDelta(msgs, 'msg_a', 'prt_t', 'text', 'ng');
    expect(msgs[0]!.parts[0]!.text).toBe('pong');
    applyPart(msgs, toPart({ type: 'text', text: 'pong!', id: 'prt_t', messageID: 'msg_a' })!);
    expect(msgs[0]!.parts).toHaveLength(1);
    expect(msgs[0]!.parts[0]!.text).toBe('pong!');
  });

  it('hides synthetic text and maps errors and permissions', () => {
    expect(toPart({ type: 'text', text: 'x', synthetic: true, id: 'p', messageID: 'm' })).toBeNull();
    expect(
      errorText({ name: 'ProviderAuthError', data: { providerID: 'anthropic', message: 'invalid x-api-key' } }),
    ).toMatch(/anthropic: invalid x-api-key/);
    expect(errorText({ name: 'MessageAbortedError', data: {} })).toBe('Stopped.');
    expect(
      toPermission({
        id: 'per_1',
        permission: 'bash',
        patterns: ['npm test'],
        metadata: { command: 'npm test' },
        always: [],
        tool: { messageID: 'm', callID: 'c' },
      }),
    ).toEqual({
      id: 'per_1',
      permission: 'bash',
      patterns: ['npm test'],
      title: 'npm test',
      callId: 'c',
    });
  });

  it('labels tools for status pills', () => {
    expect(toolVerb('read')).toBe('Reading');
    expect(toolVerb('grep')).toBe('Searching');
    expect(toolVerb('edit')).toBe('Editing');
    expect(toolVerb('bash')).toBe('Running');
    expect(toolVerb('todowrite')).toBe('Planning');
  });
});

describe('toRetry', () => {
  it('calls out a free-tier usage limit (payload from opencode 1.19.6)', async () => {
    const { toRetry } = await import('./translate');
    const r = toRetry({
      type: 'retry',
      attempt: 1,
      message: 'Free usage exceeded, subscribe to Go',
      action: {
        reason: 'free_tier_limit',
        title: 'Free limit reached',
        message: 'Subscribe for reliable access.',
        link: 'https://opencode.ai/go',
      },
      next: 1796083459612,
    });
    expect(r).toEqual({
      attempt: 1,
      message: 'Free usage exceeded, subscribe to Go',
      next: 1796083459612,
      limit: {
        title: 'Free limit reached',
        message: 'Free usage exceeded, subscribe to Go',
        link: 'https://opencode.ai/go',
      },
    });
  });

  it('leaves ordinary retries alone and drops non-https links', async () => {
    const { toRetry } = await import('./translate');
    expect(toRetry({ type: 'retry', attempt: 2, message: 'Overloaded' })).toEqual({
      attempt: 2,
      message: 'Overloaded',
    });
    const r = toRetry({
      type: 'retry',
      message: 'quota exceeded',
      action: { reason: 'limit', link: 'javascript:alert(1)' },
    });
    expect(r.limit?.link).toBeUndefined();
  });
});
