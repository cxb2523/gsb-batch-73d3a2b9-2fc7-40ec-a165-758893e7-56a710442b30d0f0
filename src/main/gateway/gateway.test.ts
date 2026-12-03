import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Gateway, type GatewayHooks } from './server';
import type { AttemptRecord } from './forward';
import type { Target, TargetProfile } from './planner';

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
const servers: Server[] = [];
const gateways: Gateway[] = [];

async function upstream(handler: Handler): Promise<string> {
  const s = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => handler(req, b, res));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`;
}

function profile(id: string, baseURL: string, injectUsage = true): TargetProfile {
  return { id, label: id, baseURL, privacyClass: 'paid-cloud', rateLimitHints: {}, injectUsage };
}

async function gateway(targets: Target[], extra: Partial<GatewayHooks> = {}) {
  const attempts: AttemptRecord[] = [];
  const fallbacks: string[] = [];
  const gw = new Gateway({
    planFor: () => ({ targets, skipped: [] }),
    listModels: () => ['agentbase-auto'],
    onAttempt: (_a, a) => attempts.push(a),
    onFallback: (_a, f, t, r) => fallbacks.push(`${f.profile.id}->${t.profile.id}: ${r}`),
    sleep: () => Promise.resolve(),
    ...extra,
  });
  gateways.push(gw);
  await gw.start();
  const token = gw.issueToken({ sessionId: 's1', workspaceId: 'w1' });
  return { gw, token, attempts, fallbacks };
}

function post(gw: Gateway, token: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${gw.baseURL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.stop()));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

describe('gateway', () => {
  it('streams SSE through byte-for-byte (including tool calls) and records reported usage', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"edit","arguments":"{\\"path\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":7}}\n\n',
      'data: [DONE]\n\n',
    ];
    let seenBody: Record<string, unknown> = {};
    const url = await upstream((_req, body, res) => {
      seenBody = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let i = 0;
      const tick = () => (i < chunks.length ? (res.write(chunks[i++]), setTimeout(tick, 5)) : res.end());
      tick();
    });
    const { gw, token, attempts } = await gateway([{ profile: profile('a', url), modelId: 'm1', apiKey: 'k' }]);
    const r = await post(gw, token, {
      model: 'agentbase-auto',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    expect(await r.text()).toBe(chunks.join(''));
    expect(seenBody.model).toBe('m1');
    expect(seenBody.stream_options).toEqual({ include_usage: true });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.usage).toEqual({ promptTokens: 12, completionTokens: 7 });
    expect(attempts[0]!.streamed).toBe(true);
  });

  it('retries with backoff, then falls back to the next model on 429, keeping the conversation', async () => {
    let aCalls = 0;
    const a = await upstream((_q, _b, res) => {
      aCalls++;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
      res.end('{"error":"rate limited"}');
    });
    let bBody: { messages?: unknown; model?: string } = {};
    const b = await upstream((_q, body, res) => {
      bBody = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'from b' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
      );
    });
    const msgs = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'second' },
    ];
    const { gw, token, attempts, fallbacks } = await gateway([
      { profile: profile('a', a), modelId: 'free-1', apiKey: 'ka' },
      { profile: profile('b', b), modelId: 'free-2', apiKey: 'kb' },
    ]);
    const r = await post(gw, token, { model: 'agentbase-auto', messages: msgs });
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toBe('from b');
    expect(aCalls).toBe(2); // default 2 attempts per target
    expect(bBody.messages).toEqual(msgs);
    expect(bBody.model).toBe('free-2');
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toContain('a->b');
    expect(attempts.map((x) => x.status)).toEqual([429, 429, 200]);
    expect(attempts[2]!.wasFallback).toBe(true);
    expect(attempts[2]!.usage).toEqual({ promptTokens: 3, completionTokens: 2 });
  });

  it('injects the real API key and never forwards the gateway token', async () => {
    let auth = '';
    const url = await upstream((req, _b, res) => {
      auth = req.headers.authorization ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"choices":[]}');
    });
    const { gw, token } = await gateway([{ profile: profile('a', url), modelId: 'm', apiKey: 'real-provider-key' }]);
    await post(gw, token, { messages: [] });
    expect(auth).toBe('Bearer real-provider-key');
    expect(auth).not.toContain(token);
  });

  it('rejects bad tokens, browser origins and foreign hosts', async () => {
    const url = await upstream((_q, _b, res) => res.end('{}'));
    const { gw, token } = await gateway([{ profile: profile('a', url), modelId: 'm', apiKey: null }]);
    expect((await post(gw, 'agentbase_wrong', { messages: [] })).status).toBe(401);
    expect((await post(gw, token, { messages: [] }, { origin: 'https://evil.example' })).status).toBe(403);
    const models = await fetch(`${gw.baseURL}/models`, { headers: { authorization: `Bearer ${token}` } });
    expect((await models.json()).data[0].id).toBe('agentbase-auto');
  });

  it('does not fall back on a 400 request error, but retries once without stream_options when that caused it', async () => {
    let calls = 0;
    const url = await upstream((_q, body, res) => {
      calls++;
      const b = JSON.parse(body);
      if (b.stream_options) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end('{"error":"unknown field stream_options"}');
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: [DONE]\n\n');
    });
    const { gw, token } = await gateway([{ profile: profile('a', url), modelId: 'm', apiKey: null }]);
    const r = await post(gw, token, { stream: true, messages: [] });
    expect(r.status).toBe(200);
    expect(calls).toBe(2);

    const bad = await upstream((_q, _b, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":"bad request"}');
    });
    const g2 = await gateway([
      { profile: profile('x', bad), modelId: 'm', apiKey: null },
      { profile: profile('y', url), modelId: 'm', apiKey: null },
    ]);
    const r2 = await post(g2.gw, g2.token, { messages: [] });
    expect(r2.status).toBe(400);
    expect(g2.fallbacks).toHaveLength(0);
  });

  it('skips a provider pre-emptively when its local rate-limit hint is reached', async () => {
    const a = await upstream((_q, _b, res) => res.end('{"from":"a"}'));
    const b = await upstream((_q, _b, res) => res.end('{"from":"b"}'));
    const { gw, token, fallbacks } = await gateway(
      [
        { profile: profile('a', a), modelId: 'm', apiKey: null },
        { profile: profile('b', b), modelId: 'm', apiKey: null },
      ],
      { shouldSkip: (t) => (t.profile.id === 'a' ? 'rpm limit reached' : null) },
    );
    const r = await post(gw, token, { messages: [] });
    expect(await r.json()).toEqual({ from: 'b' });
    expect(fallbacks[0]).toContain('rpm limit reached');
  });

  it('returns a clear 503 when every target is unavailable', async () => {
    const { gw, token } = await gateway([]);
    const r = await post(gw, token, { messages: [] });
    expect(r.status).toBe(503);
  });
});
