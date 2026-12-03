// Forwards one OpenAI-compatible request through the planned targets with retry, backoff and
// fallback; injects the real API key; streams SSE untouched; reports usage.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SseUsageTap, readUsage, type Usage } from './sse';
import type { Target } from './planner';

export interface AttemptRecord {
  target: Target;
  status: number;
  latencyMs: number;
  usage: Usage;
  error: string | null;
  streamed: boolean;
  wasFallback: boolean;
}

export interface ForwardOptions {
  path: string; // e.g. "/chat/completions"
  body: Record<string, unknown>;
  targets: Target[];
  res: ServerResponse;
  req?: IncomingMessage;
  attempts?: number; // per target
  baseDelayMs?: number;
  maxRetryAfterMs?: number;
  headerTimeoutMs?: number;
  idleTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  shouldSkip?: (t: Target) => string | null; // e.g. local rate-limit hints reached
  onAttemptStart?: (t: Target) => void;
  onAttempt?: (a: AttemptRecord) => void;
  onFallback?: (from: Target, to: Target, reason: string) => void;
}

type Outcome =
  | { kind: 'done' }
  | { kind: 'retry'; status: number; reason: string; retryAfterMs: number | null }
  | { kind: 'next'; status: number; reason: string; body: string }
  | { kind: 'fail'; status: number; body: string; contentType: string };

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

function parseRetryAfter(v: string | null): number | null {
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return s * 1000;
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}

function sendJsonError(res: ServerResponse, status: number, message: string, type = 'gateway_error'): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type, code: status } }));
}

export async function forward(o: ForwardOptions): Promise<void> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = o.attempts ?? 2;
  const base = o.baseDelayMs ?? 600;
  const maxRA = o.maxRetryAfterMs ?? 10_000;
  const streaming = o.body.stream === true;

  let clientGone = false;
  o.res.on('close', () => {
    if (!o.res.writableFinished) clientGone = true;
  });

  if (!o.targets.length) {
    return sendJsonError(
      o.res,
      503,
      'No usable model: the workspace fallback chain is empty or every entry is blocked.',
    );
  }

  let last: { status: number; reason: string } = { status: 502, reason: 'no attempt made' };
  let usedFallback = false;

  for (let ti = 0; ti < o.targets.length; ti++) {
    const target = o.targets[ti]!;
    const skip = o.shouldSkip?.(target);
    if (skip && ti < o.targets.length - 1) {
      last = { status: 429, reason: skip };
      const next = o.targets[ti + 1]!;
      o.onFallback?.(target, next, skip);
      usedFallback = true;
      continue;
    }

    let injectUsage = streaming && target.profile.injectUsage;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (clientGone) return;
      const out = await tryOnce(target, injectUsage);
      if (out.kind === 'done') return;
      if (out.kind === 'fail') {
        // Request-shaped error (e.g. 400): if it is about stream_options, retry once without it.
        if (injectUsage && out.status === 400 && /stream_options|include_usage/i.test(out.body)) {
          injectUsage = false;
          attempt--;
          continue;
        }
        if (o.res.headersSent) return void o.res.end();
        o.res.writeHead(out.status, { 'content-type': out.contentType || 'application/json' });
        o.res.end(out.body);
        return;
      }
      last = { status: out.status, reason: out.reason };
      if (out.kind === 'next') break;
      if (attempt < attempts - 1) {
        const wait = out.retryAfterMs !== null ? Math.min(out.retryAfterMs, maxRA) : base * 2 ** attempt;
        await sleep(wait);
      }
    }
    const next = o.targets[ti + 1];
    if (next) {
      o.onFallback?.(target, next, last.reason);
      usedFallback = true;
    }
  }
  sendJsonError(o.res, last.status === 0 ? 502 : last.status, `All models failed. Last error: ${last.reason}`);

  async function tryOnce(target: Target, withUsage: boolean): Promise<Outcome> {
    const started = Date.now();
    const url = `${target.profile.baseURL.replace(/\/+$/, '')}${o.path}`;
    const upstreamBody: Record<string, unknown> = { ...o.body, model: target.modelId };
    if (withUsage) {
      upstreamBody.stream_options = { ...((o.body.stream_options as object) ?? {}), include_usage: true };
    }
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: streaming ? 'text/event-stream' : 'application/json',
    };
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;

    const ctrl = new AbortController();
    const onClose = () => ctrl.abort();
    o.res.on('close', onClose);
    const headerTimer = setTimeout(() => ctrl.abort(), o.headerTimeoutMs ?? 90_000);
    const record = (status: number, usage: Usage, error: string | null, streamed: boolean) =>
      o.onAttempt?.({
        target,
        status,
        latencyMs: Date.now() - started,
        usage,
        error,
        streamed,
        wasFallback: usedFallback,
      });

    o.onAttemptStart?.(target);
    let resp: Response;
    try {
      resp = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(upstreamBody), signal: ctrl.signal });
    } catch (err) {
      clearTimeout(headerTimer);
      o.res.off('close', onClose);
      const aborted = (err as Error).name === 'AbortError';
      const reason = aborted
        ? clientGone
          ? 'client disconnected'
          : 'timeout waiting for the provider'
        : `network error: ${(err as Error).message}`;
      record(0, readUsage(null), reason, false);
      return { kind: 'retry', status: aborted ? 504 : 502, reason, retryAfterMs: null };
    }
    clearTimeout(headerTimer);

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      o.res.off('close', onClose);
      record(resp.status, readUsage(null), text.slice(0, 500) || resp.statusText, false);
      const reason = `HTTP ${resp.status} from ${target.profile.label}/${target.modelId}`;
      if (RETRYABLE.has(resp.status))
        return {
          kind: 'retry',
          status: resp.status,
          reason,
          retryAfterMs: parseRetryAfter(resp.headers.get('retry-after')),
        };
      if ([401, 402, 403, 404].includes(resp.status))
        return { kind: 'next', status: resp.status, reason: `${reason}: ${text.slice(0, 200)}`, body: text };
      return {
        kind: 'fail',
        status: resp.status,
        body: text,
        contentType: resp.headers.get('content-type') ?? 'application/json',
      };
    }

    if (streaming && resp.body) {
      o.res.writeHead(200, {
        'content-type': resp.headers.get('content-type') ?? 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-agentbase-provider': target.profile.id,
        'x-agentbase-model': target.modelId,
      });
      const tap = new SseUsageTap();
      const reader = resp.body.getReader();
      let idle: NodeJS.Timeout | undefined;
      const armIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => ctrl.abort(), o.idleTimeoutMs ?? 180_000);
      };
      armIdle();
      let error: string | null = null;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          armIdle();
          tap.push(value);
          if (!o.res.write(value)) await new Promise<void>((r) => o.res.once('drain', () => r()));
        }
      } catch (err) {
        error = clientGone ? 'client disconnected' : `stream interrupted: ${(err as Error).message}`;
      } finally {
        clearTimeout(idle);
        tap.end();
        o.res.off('close', onClose);
        o.res.end();
      }
      record(200, tap.usage, error, true);
      return { kind: 'done' };
    }

    const text = await resp.text();
    o.res.off('close', onClose);
    let usage = readUsage(null);
    try {
      usage = readUsage((JSON.parse(text) as { usage?: Record<string, unknown> }).usage);
    } catch {
      /* non-JSON success body */
    }
    record(resp.status, usage, null, false);
    o.res.writeHead(resp.status, {
      'content-type': resp.headers.get('content-type') ?? 'application/json',
      'x-agentbase-provider': target.profile.id,
      'x-agentbase-model': target.modelId,
    });
    o.res.end(text);
    return { kind: 'done' };
  }
}
