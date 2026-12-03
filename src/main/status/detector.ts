// Session status detector: a pure, time-injected state machine (unit-tested against recorded
// terminal transcripts). Signals: gateway in-flight requests, PTY output recency, adapter
// "waiting for approval" patterns on the latest output burst, user input, and exit code.
import type { SessionStatus } from '@shared/types';

export interface DetectorConfig {
  /** No output for this long (and nothing in flight) => idle. */
  idleAfterMs: number;
  /** Output must be quiet this long before a prompt match counts as waiting. */
  waitingQuietMs: number;
  /** Only output from this window before going quiet is searched for prompts. */
  burstWindowMs: number;
  /** Without any output for this long after start => idle. */
  startingTimeoutMs: number;
  waitingPatterns: RegExp[];
}

export const DEFAULT_DETECTOR: Omit<DetectorConfig, 'waitingPatterns'> = {
  idleAfterMs: 2500,
  waitingQuietMs: 600,
  burstWindowMs: 3000,
  startingTimeoutMs: 15_000,
};

// CSI, OSC, DCS and single-char escape sequences, plus other control characters.
/* eslint-disable no-control-regex -- matching terminal escape sequences is the point */
const ANSI =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

export class StatusDetector {
  status: SessionStatus = 'starting';
  private chunks: { t: number; text: string }[] = [];
  private lastOutput = 0;
  private anyOutput = false;
  /** Last output that was not just the terminal echoing the user's keystrokes. */
  private lastAgentOutput = -Infinity;
  private lastInput = -Infinity;
  private inflight = 0;
  private exited = false;

  constructor(
    private cfg: DetectorConfig,
    private startedAt: number,
  ) {}

  output(data: string, t: number): SessionStatus {
    const text = stripAnsi(data);
    if (text.trim()) {
      this.chunks.push({ t, text });
      const cutoff = t - this.cfg.burstWindowMs;
      while (this.chunks.length && this.chunks[0]!.t < cutoff) this.chunks.shift();
    }
    this.lastOutput = t;
    this.anyOutput = true;
    if (t - this.lastInput > 250) this.lastAgentOutput = t;
    return this.evaluate(t);
  }

  /** The user typed into the terminal / reply box: a pending prompt counts as answered. */
  input(t: number): SessionStatus {
    this.lastInput = t;
    return this.evaluate(t);
  }

  setInflight(n: number, t: number): SessionStatus {
    this.inflight = Math.max(0, n);
    return this.evaluate(t);
  }

  exit(code: number): SessionStatus {
    this.exited = true;
    this.status = code === 0 ? 'exited' : 'error';
    return this.status;
  }

  /** True while the agent itself is producing output or has model requests in flight. */
  isAgentBusy(t: number): boolean {
    if (this.exited) return false;
    if (this.inflight > 0) return true;
    return t - this.lastAgentOutput < this.cfg.idleAfterMs && !this.isWaitingPrompt();
  }

  /** Text that arrived in the burst before the terminal went quiet. */
  recentText(since = -Infinity): string {
    return this.chunks
      .filter((c) => c.t >= since)
      .map((c) => c.text)
      .join('')
      .slice(-4000);
  }

  isWaitingPrompt(): boolean {
    const text = this.recentText();
    return this.cfg.waitingPatterns.some((re) => {
      re.lastIndex = 0;
      return re.test(text);
    });
  }

  evaluate(t: number): SessionStatus {
    if (this.exited) return this.status;
    let next: SessionStatus;
    if (this.inflight > 0) next = 'working';
    else if (!this.anyOutput) next = t - this.startedAt < this.cfg.startingTimeoutMs ? 'starting' : 'idle';
    else {
      const quiet = t - this.lastOutput;
      const answered = this.lastInput >= this.lastOutput;
      // A reply counts as activity: the agent is expected to respond to it.
      const sinceActivity = t - Math.max(this.lastOutput, this.lastInput);
      if (quiet >= this.cfg.waitingQuietMs && !answered && this.isWaitingPrompt()) next = 'waiting';
      else if (sinceActivity < this.cfg.idleAfterMs) next = 'working';
      else next = 'idle';
    }
    this.status = next;
    return next;
  }

  /** Next time at which `evaluate` could change its answer without new events. */
  nextDeadline(now: number): number | null {
    if (this.exited) return null;
    const candidates = !this.anyOutput
      ? [this.startedAt + this.cfg.startingTimeoutMs]
      : [this.lastOutput + this.cfg.waitingQuietMs, Math.max(this.lastOutput, this.lastInput) + this.cfg.idleAfterMs];
    const future = candidates.filter((x) => x > now);
    return future.length ? Math.min(...future) : null;
  }
}
