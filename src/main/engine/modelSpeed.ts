// Per-model speed and tool reliability, measured on this machine. Speed is how long a model
// takes from the start of a reply step until it acts (first text or tool call, thinking
// included). Reliability is how often its tool calls are malformed (the model's fault, e.g. a
// missing required argument). Used to label models in the chat model picker and to default
// new chats to a model that is both fast and able to use tools.
import type { ChatMessage } from '@shared/types';
export { isMalformedToolCall } from '@shared/modelHealth';

export interface SpeedStat {
  /** Smoothed time to first action, in ms. */
  ms: number;
  /** Number of speed samples. */
  n: number;
  /** Last update (epoch ms). */
  at: number;
  /** Tool calls seen (decayed so old behaviour fades). */
  tools?: number;
  /** Malformed tool calls among them. */
  bad?: number;
}

export type SpeedTable = Record<string, SpeedStat>;

export const SPEED_KV = 'chat:modelSpeed';

export const speedKey = (providerId: string, modelId: string): string => `${providerId}/${modelId}`;

/**
 * Time from the start of an assistant step to its first text or tool call, or null when the
 * step did nothing visible or failed.
 */
export function firstActionMs(m: ChatMessage): number | null {
  if (m.role !== 'assistant' || m.error || !m.completedAt) return null;
  const starts = m.parts
    .filter((p) => (p.type === 'text' && p.text?.trim()) || p.type === 'tool')
    .map((p) => p.startedAt)
    .filter((t): t is number => typeof t === 'number');
  if (!starts.length) return null;
  const ms = Math.min(...starts) - m.createdAt;
  return ms >= 0 && ms < 600_000 ? ms : null;
}

const blank = (now: number): SpeedStat => ({ ms: 0, n: 0, at: now });

/** Folds one speed sample in. Recent samples weigh more: free model latency drifts with load. */
export function addSample(table: SpeedTable, key: string, ms: number, now = Date.now()): SpeedTable {
  const prev = table[key];
  const next: SpeedStat =
    prev && prev.n > 0
      ? { ...prev, ms: Math.round(prev.ms * 0.6 + ms * 0.4), n: Math.min(prev.n + 1, 999), at: now }
      : { ...(prev ?? blank(now)), ms: Math.round(ms), n: 1, at: now };
  return { ...table, [key]: next };
}

/** Records one finished tool call. Counts are halved past 40 calls so a model can recover. */
export function addToolResult(table: SpeedTable, key: string, malformed: boolean, now = Date.now()): SpeedTable {
  const prev = table[key] ?? blank(now);
  let tools = (prev.tools ?? 0) + 1;
  let bad = (prev.bad ?? 0) + (malformed ? 1 : 0);
  if (tools > 40) {
    tools = Math.round(tools / 2);
    bad = Math.round(bad / 2);
  }
  return { ...table, [key]: { ...prev, tools, bad, at: now } };
}

export type ToolHealth = 'good' | 'bad' | 'unknown';

/** 'bad' once a model has a meaningful share of malformed tool calls. */
export function toolHealth(s: SpeedStat | undefined): ToolHealth {
  const tools = s?.tools ?? 0;
  const bad = s?.bad ?? 0;
  if (bad >= 2 && bad / Math.max(tools, 1) >= 0.25) return 'bad';
  if (bad >= 1 && tools <= 2) return 'bad';
  if (tools - bad >= 1) return 'good';
  return 'unknown';
}

/**
 * The best free model to start a chat on: the fastest one with proven tool use, else the
 * fastest measured one that is not known to break tool calls. Undefined when nothing was
 * measured (the caller falls back to OpenCode's default).
 */
export function fastestFree<T extends { providerId: string; id: string; free: boolean }>(
  models: T[],
  table: SpeedTable,
): T | undefined {
  const rank = (m: T): [number, number] | null => {
    const s = table[speedKey(m.providerId, m.id)];
    if (!m.free || !s || s.n === 0) return null;
    const h = toolHealth(s);
    if (h === 'bad') return null;
    return [h === 'good' ? 0 : 1, s.ms];
  };
  let best: T | undefined;
  let bestRank: [number, number] | null = null;
  for (const m of models) {
    const r = rank(m);
    if (r && (!bestRank || r[0] < bestRank[0] || (r[0] === bestRank[0] && r[1] < bestRank[1]))) {
      best = m;
      bestRank = r;
    }
  }
  return best;
}
