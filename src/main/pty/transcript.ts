// Append-only terminal transcripts (JSONL of {t, d}) for scrollback restore, search and replay.
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  statSync,
  type WriteStream,
} from 'node:fs';
import { join } from 'node:path';

let dir = '';
const streams = new Map<string, { ws: WriteStream; t0: number }>();
const listeners = new Set<(sessionId: string, t: number, data: string) => void>();

export function initTranscripts(baseDir: string): void {
  dir = baseDir;
  mkdirSync(dir, { recursive: true });
}

export function transcriptPath(sessionId: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId)) throw new Error('bad session id');
  return join(dir, `${sessionId}.jsonl`);
}

export function onTranscript(cb: (sessionId: string, t: number, data: string) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function beginRun(sessionId: string, display: string): void {
  endRun(sessionId);
  const ws = createWriteStream(transcriptPath(sessionId), { flags: 'a' });
  const t0 = Date.now();
  ws.write(JSON.stringify({ run: t0, cmd: display }) + '\n');
  streams.set(sessionId, { ws, t0 });
}

export function appendTranscript(sessionId: string, data: string): void {
  const s = streams.get(sessionId);
  if (!s) return;
  const t = Date.now();
  s.ws.write(JSON.stringify({ t, d: data }) + '\n');
  for (const l of listeners) l(sessionId, t, data);
}

export function endRun(sessionId: string): void {
  const s = streams.get(sessionId);
  if (s) {
    s.ws.end();
    streams.delete(sessionId);
  }
}

/** Last `maxBytes` of terminal output from the transcript (used after restart for reference). */
export function readTranscriptTail(sessionId: string, maxBytes = 512 * 1024): string {
  const p = transcriptPath(sessionId);
  if (!existsSync(p)) return '';
  const size = statSync(p).size;
  const start = Math.max(0, size - maxBytes);
  const fd = openSync(p, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // partial first line
    let out = '';
    for (const line of lines) {
      if (!line) continue;
      try {
        const rec = JSON.parse(line) as { d?: string; run?: number };
        if (rec.d) out += rec.d;
        else if (rec.run) out += `\r\n\x1b[2m── session started ${new Date(rec.run).toLocaleString()} ──\x1b[0m\r\n`;
      } catch {
        /* skip corrupt line */
      }
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

/** Full transcript records for replay. */
export function readTranscript(sessionId: string, maxBytes = 20 * 1024 * 1024): { t: number; d: string }[] {
  const p = transcriptPath(sessionId);
  if (!existsSync(p)) return [];
  const size = statSync(p).size;
  const start = Math.max(0, size - maxBytes);
  const fd = openSync(p, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const out: { t: number; d: string }[] = [];
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    for (const line of lines) {
      if (!line) continue;
      try {
        const rec = JSON.parse(line) as { t?: number; d?: string };
        if (rec.d && rec.t) out.push({ t: rec.t, d: rec.d });
      } catch {
        /* skip */
      }
    }
    return out;
  } finally {
    closeSync(fd);
  }
}
