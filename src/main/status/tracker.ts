// Runs one StatusDetector per live session and turns its decisions into status events.
import { EventEmitter } from 'node:events';
import type { SessionStatus } from '@shared/types';
import { DEFAULT_DETECTOR, StatusDetector, type DetectorConfig } from './detector';

interface Entry {
  detector: StatusDetector;
  timer: NodeJS.Timeout | null;
}

function compile(patterns: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns) {
    try {
      out.push(new RegExp(p, 'im'));
    } catch {
      /* invalid user pattern: ignored (validated in the settings UI) */
    }
  }
  return out;
}

class StatusTracker extends EventEmitter<{
  change: [id: string, status: SessionStatus];
  exit: [id: string, code: number];
}> {
  private entries = new Map<string, Entry>();
  private config: Omit<DetectorConfig, 'waitingPatterns'> = { ...DEFAULT_DETECTOR };
  private extraPatterns: RegExp[] = [];
  now: () => number = Date.now;

  configure(cfg: Partial<Omit<DetectorConfig, 'waitingPatterns'>> & { extraPatterns?: string[] }): void {
    const { extraPatterns, ...rest } = cfg;
    this.config = { ...this.config, ...rest };
    if (extraPatterns) this.extraPatterns = compile(extraPatterns);
  }

  onStart(id: string, adapterPatterns: RegExp[]): void {
    this.forget(id);
    const detector = new StatusDetector(
      { ...this.config, waitingPatterns: [...adapterPatterns, ...this.extraPatterns] },
      this.now(),
    );
    this.entries.set(id, { detector, timer: null });
    this.publish(id, detector.status);
    this.schedule(id);
  }

  onOutput(id: string, data: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.publish(id, e.detector.output(data, this.now()));
    this.schedule(id);
  }

  onInput(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.publish(id, e.detector.input(this.now()));
    this.schedule(id);
  }

  setInflight(id: string, n: number): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.publish(id, e.detector.setInflight(n, this.now()));
    this.schedule(id);
  }

  onExit(id: string, code: number): void {
    const e = this.entries.get(id);
    if (e?.timer) clearTimeout(e.timer);
    this.entries.delete(id);
    this.emit('exit', id, code);
  }

  forget(id: string): void {
    const e = this.entries.get(id);
    if (e?.timer) clearTimeout(e.timer);
    this.entries.delete(id);
  }

  /** Turn boundary check: false while the agent is mid-turn. */
  isAgentBusy(id: string): boolean {
    return this.entries.get(id)?.detector.isAgentBusy(this.now()) ?? false;
  }

  get(id: string): SessionStatus | undefined {
    return this.entries.get(id)?.detector.status;
  }

  recentText(id: string, since?: number): string {
    return this.entries.get(id)?.detector.recentText(since) ?? '';
  }

  private last = new Map<string, SessionStatus>();
  private publish(id: string, status: SessionStatus): void {
    if (this.last.get(id) === status) return;
    this.last.set(id, status);
    this.emit('change', id, status);
  }

  private schedule(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.timer) clearTimeout(e.timer);
    const now = this.now();
    const at = e.detector.nextDeadline(now);
    if (at === null) return;
    e.timer = setTimeout(
      () => {
        const cur = this.entries.get(id);
        if (!cur) return;
        cur.timer = null;
        this.publish(id, cur.detector.evaluate(this.now()));
        this.schedule(id);
      },
      Math.max(10, at - now + 5),
    );
  }
}

export const statusTracker = new StatusTracker();
