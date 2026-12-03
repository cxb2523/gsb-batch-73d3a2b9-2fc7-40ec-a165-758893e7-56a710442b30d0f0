// Owns every pseudo-terminal. Output is batched (~60 fps) before crossing IPC and kept in a
// capped in-memory scrollback so cards can re-attach after a re-render.
import { EventEmitter } from 'node:events';
import type { IPty } from 'node-pty';
import { logger } from '../log/logger';

const log = logger('pty');
const FLUSH_MS = 16;
const MAX_FLUSH = 128 * 1024;

interface Entry {
  pty: IPty;
  run: number;
  chunks: string[];
  size: number;
  total: number; // chars produced in this run (stream offset)
  pending: string;
  timer: NodeJS.Timeout | null;
  pid: number;
}

export interface SpawnOptions {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** Windows: args form a pre-quoted command line (see util/exec toSpawnSpec). */
  verbatim?: boolean;
  /** Inherited variables to remove for this agent (e.g. keys that would change its billing). */
  unsetEnv?: string[];
}

// Variables from AgentBase's own process that must never leak into agent terminals.
const STRIP_ENV = [/^ELECTRON_/, /^AGENTBASE_USER_DATA$/, /^AGENTBASE_E2E$/, /^VITE_/, /^NODE_OPTIONS$/];

export function buildEnv(extra: Record<string, string>, unset: string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  const drop = new Set(unset.map((k) => k.toUpperCase()));
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !STRIP_ENV.some((re) => re.test(k)) && !drop.has(k.toUpperCase())) env[k] = v;
  }
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...extra };
}

export class PtyManager extends EventEmitter<{
  data: [id: string, data: string];
  flush: [id: string, chunk: { run: number; offset: number; data: string }];
  exit: [id: string, code: number, signal: number | undefined];
}> {
  private entries = new Map<string, Entry>();
  maxScrollbackChars = 5000 * 200;

  isRunning(id: string): boolean {
    return this.entries.has(id);
  }

  pid(id: string): number | undefined {
    return this.entries.get(id)?.pid;
  }

  async spawn(id: string, opts: SpawnOptions): Promise<void> {
    if (this.entries.has(id)) throw new Error('Session already running');
    const nodePty = await import('node-pty');
    // node-pty re-quotes array arguments on Windows, which breaks cmd.exe's /s /c "..." line;
    // a string is appended to the command line as-is.
    const args = process.platform === 'win32' && opts.verbatim ? opts.args.join(' ') : opts.args;
    const p = nodePty.spawn(opts.file, args, {
      name: 'xterm-256color',
      cols: Math.max(20, opts.cols),
      rows: Math.max(5, opts.rows),
      cwd: opts.cwd,
      env: buildEnv(opts.env, opts.unsetEnv),
      ...(process.platform === 'win32' ? { useConpty: true } : {}),
    });
    const entry: Entry = {
      pty: p,
      run: Date.now(),
      chunks: [],
      size: 0,
      total: 0,
      pending: '',
      timer: null,
      pid: p.pid,
    };
    this.entries.set(id, entry);
    log.info('spawned', { id, pid: p.pid, file: opts.file });

    p.onData((data) => {
      this.remember(entry, data);
      this.emit('data', id, data);
      entry.pending += data;
      if (entry.pending.length >= MAX_FLUSH) this.flush(id, entry);
      else if (!entry.timer) entry.timer = setTimeout(() => this.flush(id, entry), FLUSH_MS);
    });
    p.onExit(({ exitCode, signal }) => {
      this.flush(id, entry);
      this.entries.delete(id);
      log.info('exited', { id, exitCode, signal });
      this.emit('exit', id, exitCode, signal);
    });
  }

  private remember(e: Entry, data: string): void {
    e.chunks.push(data);
    e.size += data.length;
    e.total += data.length;
    while (e.size > this.maxScrollbackChars && e.chunks.length > 1) e.size -= e.chunks.shift()!.length;
  }

  private flush(id: string, e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    if (!e.pending) return;
    const out = e.pending;
    e.pending = '';
    this.emit('flush', id, { run: e.run, offset: e.total - out.length, data: out });
  }

  /** Current scrollback plus the stream position it ends at (for gap/duplicate-free re-attach). */
  scrollback(id: string): { run: number; end: number; data: string } | null {
    const e = this.entries.get(id);
    return e ? { run: e.run, end: e.total, data: e.chunks.join('') } : null;
  }

  write(id: string, data: string): void {
    const e = this.entries.get(id);
    if (!e) throw new Error('Session is not running');
    e.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const e = this.entries.get(id);
    if (!e) return;
    try {
      e.pty.resize(Math.max(20, cols), Math.max(5, rows));
    } catch (err) {
      log.debug('resize failed', err);
    }
  }

  kill(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    try {
      e.pty.kill();
    } catch (err) {
      log.warn('kill failed', err);
    }
  }

  async killAll(timeoutMs = 3000): Promise<void> {
    const ids = [...this.entries.keys()];
    if (!ids.length) return;
    const done = new Promise<void>((resolve) => {
      const check = () => (this.entries.size === 0 ? resolve() : undefined);
      this.on('exit', check);
      check();
    });
    for (const id of ids) this.kill(id);
    await Promise.race([done, new Promise((r) => setTimeout(r, timeoutMs))]);
  }
}

export const ptys = new PtyManager();
