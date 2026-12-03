import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatPart } from '@shared/types';
import {
  addSample,
  addToolResult,
  fastestFree,
  firstActionMs,
  isMalformedToolCall,
  speedKey,
  toolHealth,
  type SpeedTable,
} from './modelSpeed';

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 'm1',
  role: 'assistant',
  createdAt: 1000,
  completedAt: 9000,
  parts: [],
  ...over,
});
const text = (startedAt?: number): ChatPart => ({ id: 't', messageId: 'm1', type: 'text', text: 'Hi', startedAt });
const tool = (status: 'completed' | 'error', error?: string, startedAt?: number): ChatPart => ({
  id: 'x',
  messageId: 'm1',
  type: 'tool',
  startedAt,
  tool: { name: 'write', callId: 'c', status, error },
});

describe('modelSpeed', () => {
  it('measures time to the first text or tool call, thinking included', () => {
    const reasoning: ChatPart = { id: 'r', messageId: 'm1', type: 'reasoning', text: 'hmm', startedAt: 1100 };
    expect(firstActionMs(msg({ parts: [reasoning, text(4200)] }))).toBe(3200);
    expect(firstActionMs(msg({ parts: [reasoning, tool('completed', undefined, 2500), text(6000)] }))).toBe(1500);
  });

  it('skips empty steps, failures and unfinished replies', () => {
    expect(firstActionMs(msg({ parts: [] }))).toBeNull();
    expect(firstActionMs(msg({ error: 'Stopped.', parts: [text(2000)] }))).toBeNull();
    expect(firstActionMs(msg({ completedAt: undefined, parts: [text(2000)] }))).toBeNull();
    expect(firstActionMs(msg({ role: 'user', parts: [text(2000)] }))).toBeNull();
  });

  it('smooths speed samples toward recent values and keeps tool counts', () => {
    let t: SpeedTable = addToolResult({}, 'p/m', false, 1);
    t = addSample(t, 'p/m', 10_000, 1);
    expect(t['p/m']).toMatchObject({ ms: 10_000, n: 1, tools: 1, bad: 0 });
    t = addSample(t, 'p/m', 2_000, 2);
    expect(t['p/m']).toMatchObject({ ms: 6_800, n: 2, tools: 1 });
  });

  it('recognises malformed tool calls, not ordinary tool failures', () => {
    expect(
      isMalformedToolCall(
        tool('error', 'The write tool was called with invalid arguments: SchemaError(Missing key at ["filePath"])'),
      ),
    ).toBe(true);
    expect(isMalformedToolCall(tool('error', 'File not found: a.py'))).toBe(false);
    expect(isMalformedToolCall(tool('completed'))).toBe(false);
  });

  it('rates tool health and lets a model recover', () => {
    let t: SpeedTable = {};
    expect(toolHealth(t['k'])).toBe('unknown');
    t = addToolResult(t, 'k', true);
    expect(toolHealth(t['k'])).toBe('bad');
    for (let i = 0; i < 10; i++) t = addToolResult(t, 'k', false);
    expect(toolHealth(t['k'])).toBe('good');
    t = addToolResult(addToolResult(addToolResult(t, 'k', true), 'k', true), 'k', true);
    expect(toolHealth(t['k'])).toBe('bad'); // 4 of 14
  });

  it('defaults to the fastest model that can use tools', () => {
    const models = [
      { providerId: 'opencode', id: 'flaky', free: true },
      { providerId: 'opencode', id: 'solid', free: true },
      { providerId: 'opencode', id: 'untested', free: true },
      { providerId: 'anthropic', id: 'paid', free: false },
    ];
    const table: SpeedTable = {
      [speedKey('opencode', 'flaky')]: { ms: 1_000, n: 3, at: 1, tools: 4, bad: 3 },
      [speedKey('opencode', 'solid')]: { ms: 3_000, n: 3, at: 1, tools: 5, bad: 0 },
      [speedKey('opencode', 'untested')]: { ms: 2_000, n: 1, at: 1 },
      [speedKey('anthropic', 'paid')]: { ms: 500, n: 1, at: 1, tools: 3, bad: 0 },
    };
    expect(fastestFree(models, table)?.id).toBe('solid');
    const noTools = { ...table, [speedKey('opencode', 'solid')]: { ms: 3_000, n: 3, at: 1 } };
    expect(fastestFree(models, noTools)?.id).toBe('untested');
    expect(fastestFree(models, {})).toBeUndefined();
  });
});

describe('model suggestions', () => {
  it('counts malformed calls of the current model in this turn only', async () => {
    const { malformedThisTurn, suggestModel } = await import('@shared/modelHealth');
    const bad = tool('error', 'invalid arguments: SchemaError(Missing key at ["filePath"])');
    const ref = { providerID: 'opencode', modelID: 'flint' };
    const a = (parts: ChatPart[], id: string): ChatMessage =>
      msg({ id, providerId: 'opencode', modelId: 'flint', parts });
    const msgs: ChatMessage[] = [
      a([bad], 'old'),
      msg({ id: 'u', role: 'user', parts: [] }),
      a([bad, bad], 'n1'),
      a([tool('error', 'File not found')], 'n2'),
    ];
    expect(malformedThisTurn(msgs, ref)).toBe(2);
    const models = [
      {
        providerId: 'opencode',
        providerName: 'OpenCode',
        id: 'flint',
        name: 'Flint',
        free: true,
        reasoning: true,
        speedMs: 900,
        toolHealth: 'bad' as const,
      },
      {
        providerId: 'opencode',
        providerName: 'OpenCode',
        id: 'quick',
        name: 'Quick',
        free: true,
        reasoning: true,
        speedMs: 1500,
      },
      {
        providerId: 'opencode',
        providerName: 'OpenCode',
        id: 'solid',
        name: 'Solid',
        free: true,
        reasoning: true,
        speedMs: 3000,
        toolHealth: 'good' as const,
      },
    ];
    expect(suggestModel(models, ref)?.id).toBe('solid');
  });
});
