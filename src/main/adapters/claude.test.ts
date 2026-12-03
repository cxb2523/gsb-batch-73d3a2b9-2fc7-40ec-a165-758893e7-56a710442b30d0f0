import { describe, expect, it } from 'vitest';
import { buildClaudeMcpConfig, CLAUDE_UNSET_ENV, parseClaudeAuthStatus } from './claude';

describe('claude adapter', () => {
  it('reads sign-in state from `claude auth status` without keeping ids', () => {
    const out = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      loginExpiresAt: '2026-12-24T03:09:39.017Z',
      email: 'me@example.com',
      orgId: 'org-123',
      subscriptionType: 'max',
      planTier: 'max_5x',
    });
    const s = parseClaudeAuthStatus(out, 0);
    expect(s).toEqual({
      loggedIn: true,
      method: 'claude.ai',
      plan: 'max_5x',
      email: 'me@example.com',
      expiresAt: '2026-12-24T03:09:39.017Z',
    });
    expect(JSON.stringify(s)).not.toContain('org-123');
  });

  it('treats a non-zero exit or junk as signed out', () => {
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: false, authMethod: 'none' }), 1)).toMatchObject({
      loggedIn: false,
      method: 'none',
    });
    expect(parseClaudeAuthStatus('command not found', 1)).toMatchObject({ loggedIn: false });
  });

  it('maps AgentBase MCP servers to Claude Code --mcp-config', () => {
    expect(
      buildClaudeMcpConfig([
        { name: 'agentbase', type: 'local', command: ['node', 'bridge.js'], environment: { A: '1' }, enabled: true },
        { name: 'docs', type: 'remote', url: 'https://example.com/mcp', headers: { X: 'y' }, enabled: true },
        { name: 'off', type: 'local', command: ['x'], enabled: false },
      ]),
    ).toEqual({
      mcpServers: {
        agentbase: { type: 'stdio', command: 'node', args: ['bridge.js'], env: { A: '1' } },
        docs: { type: 'http', url: 'https://example.com/mcp', headers: { X: 'y' } },
      },
    });
  });

  it('turns secret references into Claude Code env expansion', () => {
    const cfg = buildClaudeMcpConfig([
      {
        name: 'agentbase',
        type: 'local',
        command: ['node', 'bridge.js'],
        environment: { AGENTBASE_TEAM_TOKEN: '{env:AGENTBASE_TEAM_TOKEN}', PLAIN: 'x' },
        enabled: true,
      },
      {
        name: 'api',
        type: 'remote',
        url: 'https://x/mcp',
        headers: { Authorization: 'Bearer {env:API_KEY}' },
        enabled: true,
      },
    ]);
    expect(cfg.mcpServers.agentbase).toMatchObject({
      env: { AGENTBASE_TEAM_TOKEN: '${AGENTBASE_TEAM_TOKEN}', PLAIN: 'x' },
    });
    expect(cfg.mcpServers.api).toMatchObject({ headers: { Authorization: 'Bearer ${API_KEY}' } });
  });

  it('removes variables that would switch billing away from the signed-in account', () => {
    expect(CLAUDE_UNSET_ENV).toEqual(
      expect.arrayContaining(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']),
    );
  });
});

describe('claude waiting patterns', () => {
  it('recognise Claude Code prompts that wait for the user', async () => {
    const { ClaudeCodeAdapter } = await import('./claude');
    const pats = new ClaudeCodeAdapter().waitingPatterns;
    const waits = (t: string) => pats.some((p) => p.test(t));
    expect(waits('No, exit\n❯ Yes, I trust this folder\n\nEnter to confirm · Esc to cancel')).toBe(true);
    expect(waits('Do you want to make this edit to menu.py?\n❯ 1. Yes\n  2. No')).toBe(true);
    expect(waits('I updated menu.py and ran the tests.')).toBe(false);
  });
});
