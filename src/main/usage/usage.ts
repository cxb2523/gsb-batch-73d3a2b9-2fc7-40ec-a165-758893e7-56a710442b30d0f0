// Usage analytics from gateway records: tokens/requests per day, model, session and provider,
// error / 429 / fallback counts, CSV export and optional daily token budgets.
import type { UsageSummary } from '@shared/types';
import type { DB } from '../db/connection';

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function summary(db: DB, from: number, to: number, workspaceId?: string): UsageSummary {
  const ws = workspaceId ? ' AND workspace_id = ?' : '';
  const args = workspaceId ? [from, to, workspaceId] : [from, to];
  const rows = db
    .prepare(
      `SELECT ts, session_id, provider_id, model_id, status_code, latency_ms, prompt_tokens, completion_tokens, was_fallback, rule_name
       FROM usage_events WHERE ts >= ? AND ts <= ?${ws}`,
    )
    .all(...args) as {
    ts: number;
    session_id: string | null;
    provider_id: string;
    model_id: string;
    status_code: number;
    latency_ms: number;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    was_fallback: number;
    rule_name: string | null;
  }[];
  const labels = new Map(
    (db.prepare('SELECT id, label FROM provider_profiles').all() as { id: string; label: string }[]).map((r) => [
      r.id,
      r.label,
    ]),
  );
  const names = new Map(
    (db.prepare('SELECT id, name FROM sessions').all() as { id: string; name: string }[]).map((r) => [r.id, r.name]),
  );
  const totals = { requests: 0, promptTokens: 0, completionTokens: 0, errors: 0, e429: 0, fallbacks: 0 };
  const byDay = new Map<string, { day: string; provider: string; requests: number; tokens: number }>();
  const byModel = new Map<string, UsageSummary['byModel'][number] & { latencySum: number }>();
  const bySession = new Map<string, UsageSummary['bySession'][number]>();
  const byProvider = new Map<string, UsageSummary['byProvider'][number]>();
  const byRule = new Map<string, number>();
  for (const r of rows) {
    const pt = r.prompt_tokens ?? 0;
    const ct = r.completion_tokens ?? 0;
    const err = r.status_code === 0 || r.status_code >= 400;
    totals.requests++;
    totals.promptTokens += pt;
    totals.completionTokens += ct;
    if (err) totals.errors++;
    if (r.status_code === 429) totals.e429++;
    if (r.was_fallback) totals.fallbacks++;
    const dk = `${dayKey(r.ts)}|${r.provider_id}`;
    const d = byDay.get(dk) ?? {
      day: dayKey(r.ts),
      provider: labels.get(r.provider_id) ?? r.provider_id,
      requests: 0,
      tokens: 0,
    };
    d.requests++;
    d.tokens += pt + ct;
    byDay.set(dk, d);
    const mk = `${r.provider_id}|${r.model_id}`;
    const m = byModel.get(mk) ?? {
      provider: labels.get(r.provider_id) ?? r.provider_id,
      model: r.model_id,
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      errors: 0,
      avgLatencyMs: 0,
      latencySum: 0,
    };
    m.requests++;
    m.promptTokens += pt;
    m.completionTokens += ct;
    m.latencySum += r.latency_ms;
    if (err) m.errors++;
    byModel.set(mk, m);
    const sk = r.session_id ?? '';
    const s = bySession.get(sk) ?? {
      sessionId: r.session_id,
      name: (r.session_id && names.get(r.session_id)) || 'closed session',
      requests: 0,
      tokens: 0,
    };
    s.requests++;
    s.tokens += pt + ct;
    bySession.set(sk, s);
    const p = byProvider.get(r.provider_id) ?? {
      provider: r.provider_id,
      label: labels.get(r.provider_id) ?? r.provider_id,
      requests: 0,
      tokens: 0,
      errors: 0,
      e429: 0,
      fallbacks: 0,
    };
    p.requests++;
    p.tokens += pt + ct;
    if (err) p.errors++;
    if (r.status_code === 429) p.e429++;
    if (r.was_fallback) p.fallbacks++;
    byProvider.set(r.provider_id, p);
    if (r.rule_name) byRule.set(r.rule_name, (byRule.get(r.rule_name) ?? 0) + 1);
  }
  return {
    from,
    to,
    totals,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byModel: [...byModel.values()]
      .map(({ latencySum, ...m }) => ({ ...m, avgLatencyMs: m.requests ? Math.round(latencySum / m.requests) : 0 }))
      .sort((a, b) => b.requests - a.requests),
    bySession: [...bySession.values()].sort((a, b) => b.tokens - a.tokens || b.requests - a.requests),
    byProvider: [...byProvider.values()].sort((a, b) => b.requests - a.requests),
    byRule: [...byRule.entries()].map(([rule, requests]) => ({ rule, requests })),
  };
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function exportCsv(db: DB, from: number, to: number): string {
  const rows = db
    .prepare(
      `SELECT u.ts, u.session_id, s.name AS session_name, u.provider_id, u.model_id, u.status_code, u.latency_ms, u.prompt_tokens,
              u.completion_tokens, u.was_fallback, u.streamed, u.rule_name, u.error
       FROM usage_events u LEFT JOIN sessions s ON s.id = u.session_id WHERE u.ts >= ? AND u.ts <= ? ORDER BY u.ts`,
    )
    .all(from, to) as Record<string, unknown>[];
  const cols = [
    'ts',
    'session_id',
    'session_name',
    'provider_id',
    'model_id',
    'status_code',
    'latency_ms',
    'prompt_tokens',
    'completion_tokens',
    'was_fallback',
    'streamed',
    'rule_name',
    'error',
  ];
  const lines = [['time', ...cols.slice(1)].join(',')];
  for (const r of rows)
    lines.push(cols.map((c) => csvCell(c === 'ts' ? new Date(r.ts as number).toISOString() : r[c])).join(','));
  return lines.join('\n') + '\n';
}

/** Tokens used today by a provider (for optional daily budget caps). */
export function tokensToday(db: DB, providerId: string): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const r = db
    .prepare(
      'SELECT COALESCE(SUM(COALESCE(prompt_tokens,0) + COALESCE(completion_tokens,0)), 0) AS t FROM usage_events WHERE provider_id = ? AND ts >= ?',
    )
    .get(providerId, d.getTime()) as { t: number };
  return r.t;
}
