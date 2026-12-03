// One IPC subscription for all terminal output, fanned out to per-session listeners.
import { on } from './ipc';

type Chunk = { run: number; offset: number; data: string };
type Listener = (c: Chunk) => void;

const listeners = new Map<string, Set<Listener>>();
let started = false;

function start(): void {
  if (started) return;
  started = true;
  on('pty:data', ({ sessionId, ...chunk }) => {
    listeners.get(sessionId)?.forEach((l) => l(chunk));
  });
}

export function subscribeTerminal(sessionId: string, l: Listener): () => void {
  start();
  let set = listeners.get(sessionId);
  if (!set) listeners.set(sessionId, (set = new Set()));
  set.add(l);
  return () => {
    set!.delete(l);
    if (!set!.size) listeners.delete(sessionId);
  };
}

/**
 * Given the scrollback position (run/end) a terminal was seeded with, return the part of an
 * incoming chunk that is new. Handles restarts (new run) and chunks already in the scrollback.
 */
export function unseen(seed: { run: number; end: number }, c: Chunk): string {
  if (c.run !== seed.run) return c.data; // new process run: everything is new
  const chunkEnd = c.offset + c.data.length;
  if (chunkEnd <= seed.end) return '';
  if (c.offset >= seed.end) return c.data;
  return c.data.slice(seed.end - c.offset);
}

/** Terminals register here so other UI (reply box, palette, memory) can reach them. */
export interface TerminalHandle {
  focus(): void;
  getSelection(): string;
  paste(text: string): void;
  findNext(q: string): boolean;
}
export const terminalHandles = new Map<string, TerminalHandle>();
