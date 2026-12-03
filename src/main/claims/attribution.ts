// Pure logic for "which session changed this file" and "is this a conflict" (unit-tested).

export interface ActiveSession {
  id: string;
  status: string;
  lastActivity: number;
}

export interface Touch {
  sessionId: string;
  firstTs: number;
  lastTs: number;
  certain: boolean;
}

/**
 * Attribute a file change to the session(s) that were active when it happened. One active
 * session => certain. Several => all of them, uncertain. None => a manual edit (ignored).
 */
export function attribute(
  ts: number,
  sessions: ActiveSession[],
  opts: { windowMs?: number; tightMs?: number; path?: string; recentText?: (id: string) => string } = {},
): { ids: string[]; certain: boolean } {
  const windowMs = opts.windowMs ?? 8000;
  const tightMs = opts.tightMs ?? 1500;
  const active = sessions.filter(
    (s) => ['working', 'waiting', 'starting'].includes(s.status) || ts - s.lastActivity <= windowMs,
  );
  if (active.length <= 1) return { ids: active.map((s) => s.id), certain: active.length === 1 };
  // 1) Agents usually print the file they edit: prefer sessions whose recent output names it.
  if (opts.path && opts.recentText) {
    const base = opts.path.split('/').pop()!;
    const named = active.filter((s) => {
      const text = opts.recentText!(s.id);
      return text.includes(opts.path!) || (base.length >= 3 && text.includes(base));
    });
    if (named.length === 1) return { ids: [named[0]!.id], certain: true };
    if (named.length > 1) return { ids: named.map((s) => s.id), certain: false };
  }
  // 2) Otherwise the session that produced output right around the write.
  const tight = active.filter((s) => Math.abs(ts - s.lastActivity) <= tightMs);
  if (tight.length === 1) return { ids: [tight[0]!.id], certain: true };
  return { ids: active.map((s) => s.id), certain: false };
}

/**
 * Decide whether a new touch by `sessionId` conflicts with earlier touches of the same file.
 * overlap: another session changed the file (certainly) within the window and the change is
 *          not committed yet.
 * claim:   soft locks are on and the file's first toucher (its claim owner) is someone else.
 */
export function conflictFor(
  sessionId: string,
  certain: boolean,
  ts: number,
  previous: Touch[],
  opts: { claimsEnabled: boolean; windowMs: number },
): { kind: 'overlap' | 'claim'; others: string[] } | null {
  const others = previous.filter((t) => t.sessionId !== sessionId);
  if (!others.length) return null;
  if (opts.claimsEnabled) {
    const owner = [...previous].sort((a, b) => a.firstTs - b.firstTs)[0]!;
    if (owner.sessionId !== sessionId) return { kind: 'claim', others: [owner.sessionId] };
  }
  if (!certain) return null;
  const recent = others.filter((t) => t.certain && ts - t.lastTs <= opts.windowMs);
  return recent.length ? { kind: 'overlap', others: [...new Set(recent.map((t) => t.sessionId))] } : null;
}
