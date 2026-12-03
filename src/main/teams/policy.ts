// Loop protection for agent-to-agent messaging (pure, unit-tested).

export interface MessageLike {
  from: string | null; // null = the user
  to: string;
  depth: number;
  createdAt: number;
}

/**
 * Depth of a new message from `from`: one more than the deepest message `from` has received
 * and not yet "answered" by a user turn. User messages start chains at depth 0.
 */
export function nextDepth(from: string | null, received: MessageLike[]): number {
  if (from === null) return 0;
  const mine = received.filter((m) => m.to === from);
  if (!mine.length) return 1;
  return Math.max(...mine.map((m) => m.depth)) + 1;
}

export function checkSend(
  from: string | null,
  to: string,
  depth: number,
  recent: MessageLike[],
  opts: { maxDepth: number; pairPerMinute: number; now: number },
): string | null {
  if (from !== null && from === to) return 'A session cannot message itself.';
  if (depth > opts.maxDepth) {
    return `Loop protection: message chain depth ${depth} exceeds the limit of ${opts.maxDepth}. Wait for the user before continuing this exchange.`;
  }
  if (from !== null) {
    const window = recent.filter((m) => m.from === from && m.to === to && opts.now - m.createdAt < 60_000);
    if (window.length >= opts.pairPerMinute) {
      return `Rate limit: at most ${opts.pairPerMinute} messages per minute from this session to that one.`;
    }
  }
  return null;
}
