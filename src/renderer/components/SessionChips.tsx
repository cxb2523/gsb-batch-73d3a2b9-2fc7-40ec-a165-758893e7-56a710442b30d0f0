import { useData } from '@/store/data';

/** Small chips naming the sessions that changed a file. */
export function SessionChips({ ids, max = 3 }: { ids: string[]; max?: number }) {
  const sessions = useData((s) => s.sessions);
  if (!ids.length) return null;
  const names = ids.map((id) => sessions.find((s) => s.id === id)?.name ?? 'closed session');
  return (
    <span className="flex shrink-0 items-center gap-1" title={`Changed by ${names.join(', ')}`}>
      {names.slice(0, max).map((n, i) => (
        <span key={i} className="rounded bg-accent/15 px-1 font-mono text-[10px] text-accent">
          {n}
        </span>
      ))}
      {names.length > max && <span className="text-[10px] text-faint">+{names.length - max}</span>}
    </span>
  );
}
