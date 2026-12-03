import { describe, expect, it } from 'vitest';
import type { LaunchContext } from './types';
import { buildOpencodeConfig, parseOpencodeVersion } from './opencode';

function ctx(over: Partial<LaunchContext> = {}): LaunchContext {
  return {
    session: { id: 's1' } as LaunchContext['session'],
    project: { path: '/p' } as LaunchContext['project'],
    workspace: { worktreePath: null } as LaunchContext['workspace'],
    sessionDir: '/tmp/s1',
    resume: false,
    gateway: {
      baseURL: 'http://127.0.0.1:5000/v1',
      token: 'gw-token',
      providerId: 'agentbase',
      providerName: 'AgentBase gateway',
      defaultModel: 'big-model',
      models: ['big-model', 'small-model'],
    },
    mcpServers: [{ name: 'agentbase', type: 'local', command: ['node', 'bridge.js'], enabled: true }],
    skillPermissions: [
      { pattern: '*', permission: 'allow' },
      { pattern: 'risky-*', permission: 'ask', agent: 'build' },
    ],
    instructions: [],
    env: {},
    ...over,
  };
}

describe('parseOpencodeVersion', () => {
  it('extracts the version and major', () => {
    expect(parseOpencodeVersion('opencode 1.19.6\n')).toEqual({ version: '1.19.6', major: 1 });
    expect(parseOpencodeVersion('2.4.3')).toEqual({ version: '2.4.3', major: 2 });
    expect(parseOpencodeVersion('nope')).toEqual({});
  });
});

describe('buildOpencodeConfig', () => {
  it('V1: provider/options/model, mcp map with enabled, permission.skill', () => {
    const c = buildOpencodeConfig(ctx(), 1) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.provider.agentbase.npm).toBe('@ai-sdk/openai-compatible');
    expect(c.provider.agentbase.options).toEqual({ baseURL: 'http://127.0.0.1:5000/v1', apiKey: 'gw-token' });
    expect(Object.keys(c.provider.agentbase.models)).toEqual(['big-model', 'small-model']);
    expect(c.model).toBe('agentbase/big-model');
    expect(c.mcp.agentbase).toEqual({ type: 'local', command: ['node', 'bridge.js'], enabled: true });
    expect(c.permission).toEqual({ skill: { '*': 'allow' } });
    expect(c.agent.build.permission.skill).toEqual({ 'risky-*': 'ask' });
  });

  it('V2: providers/settings, mcp.servers with disabled, ordered permissions', () => {
    const c = buildOpencodeConfig(ctx(), 2) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.providers.agentbase.settings.baseURL).toBe('http://127.0.0.1:5000/v1');
    expect(c.mcp.servers.agentbase.disabled).toBe(false);
    expect(c.permissions).toEqual([{ action: 'skill', resource: '*', effect: 'allow' }]);
    expect(c.agents.build.permissions).toEqual([{ action: 'skill', resource: 'risky-*', effect: 'ask' }]);
  });

  it('never includes anything but the gateway token as a credential', () => {
    const json = JSON.stringify(buildOpencodeConfig(ctx(), 1));
    expect(json).toContain('gw-token');
    expect(json).not.toMatch(/sk-|oc_sk_|AIza/);
  });

  it('omits provider config without a gateway', () => {
    const c = buildOpencodeConfig(ctx({ gateway: null, mcpServers: [], skillPermissions: [] }), 1);
    expect(c).toEqual({ $schema: 'https://opencode.ai/config.json' });
  });
});
