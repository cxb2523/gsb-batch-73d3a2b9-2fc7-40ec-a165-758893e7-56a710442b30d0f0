// Live request meters per provider (requests/minute, requests/day, 429s, in-flight) so free-tier
// limits are visible and the gateway can switch providers *before* hitting a known limit.
import type { RateLimitHints } from '@shared/types';

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

interface M {
  minute: number[];
  day: number;
  dayStart: number;
  e429: number;
  inflight: number;
}

export class Meters {
  private m = new Map<string, M>();
  constructor(private now: () => number = Date.now) {}

  private get(id: string): M {
    let x = this.m.get(id);
    const today = startOfDay(this.now());
    if (!x) this.m.set(id, (x = { minute: [], day: 0, dayStart: today, e429: 0, inflight: 0 }));
    if (x.dayStart !== today) Object.assign(x, { day: 0, dayStart: today, e429: 0 });
    const cutoff = this.now() - 60_000;
    while (x.minute.length && x.minute[0]! < cutoff) x.minute.shift();
    return x;
  }

  /** Seed today's count from the usage table at startup. */
  seed(providerId: string, todayCount: number, today429: number): void {
    const x = this.get(providerId);
    x.day = todayCount;
    x.e429 = today429;
  }

  begin(providerId: string): void {
    const x = this.get(providerId);
    x.minute.push(this.now());
    x.day++;
    x.inflight++;
  }

  end(providerId: string, status: number): void {
    const x = this.get(providerId);
    x.inflight = Math.max(0, x.inflight - 1);
    if (status === 429) x.e429++;
  }

  snapshot(providerId: string): { rpm: number; rpd: number; e429: number; inflight: number } {
    const x = this.get(providerId);
    return { rpm: x.minute.length, rpd: x.day, e429: x.e429, inflight: x.inflight };
  }

  /** True when sending one more request would exceed a configured hint. */
  wouldExceed(providerId: string, hints: RateLimitHints): 'rpm' | 'rpd' | null {
    const s = this.snapshot(providerId);
    if (hints.rpm && s.rpm >= hints.rpm) return 'rpm';
    if (hints.rpd && s.rpd >= hints.rpd) return 'rpd';
    return null;
  }

  nearLimit(providerId: string, hints: RateLimitHints): boolean {
    const s = this.snapshot(providerId);
    const f = hints.warnAt ?? 0.8;
    return (!!hints.rpm && s.rpm >= hints.rpm * f) || (!!hints.rpd && s.rpd >= hints.rpd * f);
  }
}
