// 3×3 dot-matrix activity glyph: each verb animates its own pattern.
export type Activity =
  | 'Thinking'
  | 'Reading'
  | 'Searching'
  | 'Editing'
  | 'Running'
  | 'Planning'
  | 'Delegating'
  | 'Sending'
  | 'Working'
  | 'Retrying';

// Animation delay (in steps of 120 ms) per dot, row-major; null = dot stays dim.
const PATTERNS: Record<Activity, (number | null)[]> = {
  Thinking: [null, 0, null, null, 2, null, null, 4, null],
  Reading: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  Searching: [0, null, 2, null, 4, null, 6, null, 8],
  Editing: [6, 3, 0, 7, 4, 1, 8, 5, 2],
  Running: [0, 0, 0, 3, 3, 3, 6, 6, 6],
  Planning: [0, 1, 2, null, null, 5, 8, 7, 6],
  Delegating: [4, 3, 4, 1, 0, 1, 4, 3, 4],
  Sending: [0, 2, 4, 2, 4, 6, 4, 6, 8],
  Working: [0, 4, 1, 5, 2, 6, 3, 7, 8],
  Retrying: [0, 1, 2, 7, null, 3, 6, 5, 4],
};

export function DotMatrix({ activity, size = 14 }: { activity: Activity; size?: number }) {
  const pattern = PATTERNS[activity];
  const dot = Math.max(2, Math.round(size / 4.6));
  return (
    <span
      className="grid shrink-0"
      style={{ width: size, height: size, gridTemplateColumns: 'repeat(3, 1fr)', placeItems: 'center' }}
      aria-hidden
    >
      {pattern.map((d, i) => (
        <span
          key={i}
          className={d === null ? 'rounded-full bg-white/10' : 'dot-matrix-dot rounded-full bg-white'}
          style={{ width: dot, height: dot, ...(d !== null ? { animationDelay: `${d * 120}ms` } : {}) }}
        />
      ))}
    </span>
  );
}

export function StatusPill({ activity, label }: { activity: Activity; label?: string }) {
  return (
    <span
      className="chat-pop inline-flex items-center gap-2.5 rounded-full bg-[#161618] py-2 pr-4 pl-3 font-mono text-[12.5px] text-white/90 shadow-[0_8px_30px_rgba(0,0,0,0.35)] ring-1 ring-white/[0.06]"
      role="status"
    >
      <DotMatrix activity={activity} />
      {label ?? activity}
      <span className="chat-ellipsis" aria-hidden />
    </span>
  );
}
