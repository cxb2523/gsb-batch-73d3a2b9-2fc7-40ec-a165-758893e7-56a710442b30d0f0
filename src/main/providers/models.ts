// Runtime model discovery. Nothing is hardcoded: lists come from each provider's models
// endpoint (fallback for OpenCode: parse `opencode models`). Limits are treated as unknown.
import type { ConnectionTest, ProviderProfile } from '@shared/types';
import { run } from '../util/exec';

export interface RawModel {
  id: string;
  name?: string | null;
  free: boolean;
  context?: number | null;
}

/** Best-effort free detection from the shapes providers actually return. */
export function isFreeModel(m: Record<string, unknown>): boolean {
  const id = String(m.id ?? '');
  if (/(:|-)free$/i.test(id)) return true;
  const pricing = m.pricing as Record<string, unknown> | undefined; // OpenRouter
  if (pricing && Number(pricing.prompt) === 0 && Number(pricing.completion) === 0) return true;
  const cost = m.cost as { text?: { input?: { price?: number }; output?: { price?: number } } } | undefined; // OpenCode console
  if (cost?.text?.input?.price === 0 && cost.text.output?.price === 0) return true;
  return false;
}

export function parseModelsResponse(body: unknown): RawModel[] {
  const data = (body as { data?: unknown; models?: unknown })?.data ?? (body as { models?: unknown })?.models;
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (m): m is Record<string, unknown> =>
        !!m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string',
    )
    .map((m) => {
      const limit = m.limit as { context?: number } | undefined;
      return {
        id: String(m.id).replace(/^models\//, ''), // Google prefixes ids with "models/"
        name: typeof m.name === 'string' ? m.name : null,
        free: isFreeModel(m),
        context: (typeof m.context_length === 'number' ? m.context_length : limit?.context) ?? null,
      };
    });
}

export async function fetchModels(
  p: Pick<ProviderProfile, 'baseURL' | 'modelsURL'>,
  apiKey: string | null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<{ status: number; models: RawModel[]; latencyMs: number; error?: string }> {
  const url = p.modelsURL || `${p.baseURL.replace(/\/+$/, '')}/models`;
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      signal: ctrl.signal,
    });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    if (!res.ok) return { status: res.status, models: [], latencyMs, error: text.slice(0, 300) };
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { status: res.status, models: [], latencyMs, error: 'Response was not JSON' };
    }
    return { status: res.status, models: parseModelsResponse(body), latencyMs };
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? `Timed out after ${timeoutMs} ms` : (err as Error).message;
    return { status: 0, models: [], latencyMs: Date.now() - started, error: msg };
  } finally {
    clearTimeout(t);
  }
}

export function describeTest(r: Awaited<ReturnType<typeof fetchModels>>): ConnectionTest {
  const ok = r.status >= 200 && r.status < 300;
  let message: string;
  if (ok) message = `Connected: ${r.models.length} model${r.models.length === 1 ? '' : 's'} in ${r.latencyMs} ms.`;
  else if (r.status === 401 || r.status === 403) message = `HTTP ${r.status}: the API key is missing or was rejected.`;
  else if (r.status === 404) message = 'HTTP 404: check the base URL / models URL.';
  else if (r.status === 429) message = 'HTTP 429: rate limited. Try again later.';
  else if (r.status === 0) message = `Could not connect: ${r.error ?? 'network error'}`;
  else message = `HTTP ${r.status}: ${r.error ?? ''}`.trim();
  return {
    ok,
    status: r.status || null,
    latencyMs: r.latencyMs,
    modelCount: r.models.length,
    sample: r.models.slice(0, 6).map((m) => m.id),
    message,
  };
}

/** Fallback for the OpenCode profile: `opencode models` prints `provider/model` lines. */
export async function opencodeModelsFallback(): Promise<RawModel[]> {
  const res = await run('opencode', ['models'], { timeoutMs: 30_000 });
  if (res.code !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('opencode/'))
    .map((l) => {
      const id = l.slice('opencode/'.length);
      return { id, free: /(:|-)free$/i.test(id) || id === 'big-pickle' };
    });
}
