import { describe, expect, it } from 'vitest';
import type { RoutingRule } from '@shared/types';
import { describeRequest, pickRoute, plan, type TargetProfile } from './planner';
import { Meters } from './meters';

const prof = (id: string, privacyClass: TargetProfile['privacyClass']): TargetProfile => ({
  id,
  label: id,
  baseURL: `http://${id}`,
  privacyClass,
  rateLimitHints: {},
  injectUsage: true,
});
const profiles = new Map([
  ['or', prof('or', 'free-cloud')],
  ['paid', prof('paid', 'paid-cloud')],
  ['ollama', prof('ollama', 'local')],
]);
const chain = [
  { providerId: 'or', modelId: 'x:free' },
  { providerId: 'paid', modelId: 'big' },
  { providerId: 'ollama', modelId: 'qwen' },
];
const base = {
  chain,
  profiles,
  keys: () => 'k',
  providerMode: 'cloud' as const,
  blockFreeCloud: false,
  requestedModel: 'agentbase-auto',
};

describe('plan', () => {
  it('follows the chain order', () => {
    expect(plan(base).targets.map((t) => t.profile.id)).toEqual(['or', 'paid', 'ollama']);
  });
  it('local mode keeps only local providers', () => {
    const p = plan({ ...base, providerMode: 'local' });
    expect(p.targets.map((t) => t.profile.id)).toEqual(['ollama']);
    expect(p.skipped).toHaveLength(2);
  });
  it('blocks free cloud providers when the project opts out', () => {
    expect(plan({ ...base, blockFreeCloud: true }).targets.map((t) => t.profile.id)).toEqual(['paid', 'ollama']);
  });
  it('an explicit model goes first, the chain stays as fallback', () => {
    expect(plan({ ...base, requestedModel: 'ollama::qwen' }).targets.map((t) => t.modelId)).toEqual([
      'qwen',
      'x:free',
      'big',
    ]);
  });
  it('a routed pick goes first', () => {
    const p = plan({ ...base, routed: { entry: { providerId: 'paid', modelId: 'big' }, ruleName: 'plan' } });
    expect(p.targets[0]!.modelId).toBe('big');
    expect(p.targets[0]!.ruleName).toBe('plan');
    expect(p.targets).toHaveLength(3);
  });
});

describe('routing rules', () => {
  const rules: RoutingRule[] = [
    { id: '1', name: 'planner', match: { kind: 'planning' }, providerId: 'paid', modelId: 'big', enabled: true },
    { id: '2', name: 'executor', match: { kind: 'execution' }, providerId: 'or', modelId: 'x:free', enabled: true },
  ];
  it('sends planning turns to the strong model', () => {
    const r = pickRoute(rules, { messages: [{ role: 'user', content: 'Plan the architecture for a cache layer' }] });
    expect(r?.ruleName).toBe('planner');
  });
  it('sends tool-loop turns to the cheap model', () => {
    const r = pickRoute(rules, {
      messages: [
        { role: 'user', content: 'Plan the refactor' },
        { role: 'assistant', content: '', tool_calls: [] },
        { role: 'tool', content: 'file written' },
      ],
    });
    expect(r?.ruleName).toBe('executor');
  });
  it('respects disabled rules and text patterns', () => {
    const r = pickRoute(
      [
        { ...rules[0]!, enabled: false },
        {
          id: '3',
          name: 'tests',
          match: { textPattern: '\\btests?\\b' },
          providerId: 'ollama',
          modelId: 'qwen',
          enabled: true,
        },
      ],
      { messages: [{ role: 'user', content: 'Plan and write tests' }] },
    );
    expect(r?.ruleName).toBe('tests');
  });
  it('describes requests', () => {
    expect(
      describeRequest({ messages: [{ role: 'user', content: [{ type: 'text', text: 'why does this fail?' }] }] }).kind,
    ).toBe('planning');
    expect(describeRequest({}).kind).toBe('execution');
  });
});

describe('meters', () => {
  it('counts a sliding minute and the day, and flags hints', () => {
    let now = new Date(2026, 0, 1, 12).getTime();
    const m = new Meters(() => now);
    for (let i = 0; i < 3; i++) m.begin('or');
    expect(m.snapshot('or')).toMatchObject({ rpm: 3, rpd: 3, inflight: 3 });
    expect(m.wouldExceed('or', { rpm: 3 })).toBe('rpm');
    now += 61_000;
    expect(m.snapshot('or').rpm).toBe(0);
    expect(m.wouldExceed('or', { rpm: 3, rpd: 3 })).toBe('rpd');
    m.end('or', 429);
    expect(m.snapshot('or').e429).toBe(1);
    now += 24 * 3600_000;
    expect(m.snapshot('or').rpd).toBe(0);
  });
});
