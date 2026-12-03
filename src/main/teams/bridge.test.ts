import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let server: Server;
let seen: { path?: string; auth?: string; body?: unknown } = {};
let handle: (msg: object) => Promise<unknown>;

beforeAll(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      seen = { path: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') };
      if (req.url?.endsWith('/send_message') && (seen.body as { to?: string }).to === 'nobody') {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'No session named "nobody"' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: 'ok from agentbase' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.AGENTBASE_TEAM_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/agentbase/team`;
  process.env.AGENTBASE_TEAM_TOKEN = 'agentbase_session_token';
  process.env.AGENTBASE_BRIDGE_MAIN = '0';
  ({ handle } = await import('./bridge'));
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('agentbase MCP bridge', () => {
  it('speaks MCP: initialize, tools/list', async () => {
    const init = (await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    })) as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe('agentbase');
    const list = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((t) => t.name)).toEqual([
      'list_sessions',
      'send_message',
      'read_messages',
      'assign_task',
      'report_result',
    ]);
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });

  it('forwards tool calls with the session token', async () => {
    const r = (await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'send_message', arguments: { to: 'opencode 02', text: 'hi' } },
    })) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(r.result.content[0]!.text).toBe('ok from agentbase');
    expect(seen.path).toBe('/agentbase/team/send_message');
    expect(seen.auth).toBe('Bearer agentbase_session_token');
    expect(seen.body).toEqual({ to: 'opencode 02', text: 'hi' });
  });

  it('returns tool errors as isError results and rejects unknown tools', async () => {
    const r = (await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'send_message', arguments: { to: 'nobody', text: 'x' } },
    })) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toMatch(/No session/);
    const bad = (await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rm_rf' } })) as {
      error: { code: number };
    };
    expect(bad.error.code).toBe(-32602);
  });
});
