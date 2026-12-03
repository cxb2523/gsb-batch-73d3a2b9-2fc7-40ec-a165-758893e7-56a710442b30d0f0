// Structured logger: JSON lines on disk + in-memory ring buffer for the in-app viewer.
import { appendFileSync, mkdirSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { LogEntry } from '@shared/types';
import { redact, redactValue } from './redact';

const RING_MAX = 2000;
const FILE_MAX = 5 * 1024 * 1024;

let logFile: string | null = null;
const ring: LogEntry[] = [];
const listeners = new Set<(e: LogEntry) => void>();

export function initLogFile(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logFile = join(dir, 'agentbase.log');
}

export function onLog(cb: (e: LogEntry) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function tail(limit = 500): LogEntry[] {
  return ring.slice(-limit);
}

function write(level: LogEntry['level'], scope: string, msg: string, data?: unknown): void {
  const entry: LogEntry = { ts: Date.now(), level, scope, msg: redact(msg) };
  if (data !== undefined) {
    entry.data = redactValue(data instanceof Error ? { message: data.message, stack: data.stack } : data);
  }
  ring.push(entry);
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  if (logFile) {
    try {
      try {
        if (statSync(logFile).size > FILE_MAX) renameSync(logFile, `${logFile}.1`);
      } catch {
        /* file does not exist yet */
      }
      appendFileSync(logFile, JSON.stringify(entry) + '\n');
    } catch {
      /* never crash because of logging */
    }
  }
  if (process.env.NODE_ENV !== 'test' && level !== 'debug') {
    const line = `[${level}] ${scope}: ${entry.msg}`;
    if (level === 'error') console.error(line);
    else console.log(line);
  }
  for (const l of listeners) l(entry);
}

export function logger(scope: string) {
  return {
    debug: (msg: string, data?: unknown) => write('debug', scope, msg, data),
    info: (msg: string, data?: unknown) => write('info', scope, msg, data),
    warn: (msg: string, data?: unknown) => write('warn', scope, msg, data),
    error: (msg: string, data?: unknown) => write('error', scope, msg, data),
  };
}
export type Logger = ReturnType<typeof logger>;
