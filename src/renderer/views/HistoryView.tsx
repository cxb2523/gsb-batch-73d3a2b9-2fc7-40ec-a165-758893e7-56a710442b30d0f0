import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Search, SkipBack } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { HistoryHit } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useData } from '@/store/data';
import { attempt } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { Button } from '@/components/Overlays';

export function HistoryView() {
  const projects = useData((s) => s.projects);
  const [q, setQ] = useState('');
  const [projectId, setProjectId] = useState('');
  const [days, setDays] = useState(0);
  const [hits, setHits] = useState<HistoryHit[] | null>(null);
  const [replay, setReplay] = useState<HistoryHit | null>(null);

  const run = () =>
    void attempt(async () =>
      setHits(
        await invoke('history:search', {
          query: q,
          ...(projectId ? { projectId } : {}),
          ...(days ? { from: Date.now() - days * 86_400_000 } : {}),
        }),
      ),
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader />
      <form
        className="flex shrink-0 gap-2 border-b border-line p-2"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <label className="flex flex-1 items-center gap-2 rounded-md border border-line bg-bg px-2 focus-within:border-accent">
          <Search size={13} className="text-faint" />
          <input
            className="w-full bg-transparent py-1.5 text-[12.5px] outline-none"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search every session transcript (full text)"
            aria-label="Search transcripts"
          />
        </label>
        <select
          className="w-48 shrink-0 rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] outline-none focus:border-accent"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          aria-label="Project filter"
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          className="w-32 shrink-0 rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] outline-none focus:border-accent"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          aria-label="Date filter"
        >
          <option value={0}>Any time</option>
          <option value={1}>Last 24 h</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select>
        <Button type="submit" variant="primary">
          Search
        </Button>
      </form>
      <div className="flex min-h-0 flex-1">
        <ol className="w-[420px] shrink-0 overflow-y-auto border-r border-line p-2" aria-label="Search results">
          {hits?.length === 0 && <li className="p-3 text-[12px] text-faint">No matches.</li>}
          {hits === null && (
            <li className="p-3 text-[12px] text-faint">
              Search terminal output across all sessions, including closed ones.
            </li>
          )}
          {hits?.map((h, i) => (
            <li key={i}>
              <button
                onClick={() => setReplay(h)}
                className={`mb-1 block w-full rounded-md border p-2 text-left ${replay === h ? 'border-accent' : 'border-line hover:border-line-strong'}`}
              >
                <div className="flex justify-between text-[11px] text-faint">
                  <span className="font-mono text-fg">{h.sessionName}</span>
                  <span>{new Date(h.ts).toLocaleString()}</span>
                </div>
                <div className="selectable mt-1 font-mono text-[11.5px] break-words whitespace-pre-wrap text-muted">
                  {h.snippet.split(/(«[^»]*»)/).map((part, j) =>
                    part.startsWith('«') ? (
                      <mark key={j} className="rounded bg-accent/30 px-0.5 text-fg">
                        {part.slice(1, -1)}
                      </mark>
                    ) : (
                      <span key={j}>{part}</span>
                    ),
                  )}
                </div>
              </button>
            </li>
          ))}
        </ol>
        <div className="flex min-w-0 flex-1 flex-col">
          {replay ? (
            <Replay key={replay.sessionId} hit={replay} />
          ) : (
            <div className="p-6 text-[12px] text-faint">Pick a result to replay that session&apos;s terminal.</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Timeline playback of a session transcript (output timing preserved, gaps capped). */
function Replay({ hit }: { hit: HistoryHit }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [records, setRecords] = useState<{ t: number; d: string }[]>([]);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);

  useEffect(() => {
    const t = new Terminal({
      fontSize: 12,
      scrollback: 20_000,
      disableStdin: true,
      theme: { background: getComputedStyle(document.documentElement).getPropertyValue('--term-bg').trim() },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(host.current!);
    fit.fit();
    term.current = t;
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(host.current!);
    let disposed = false;
    void invoke('history:replay', { sessionId: hit.sessionId }).then((r) => {
      if (disposed) return; // StrictMode / quick re-selection: this terminal is gone
      setRecords(r);
      // Jump just past the search hit: an indexed chunk spans the output of a few seconds.
      let end = r.findIndex((x) => x.t > hit.ts + 3000);
      if (end < 0) end = r.length;
      for (const x of r.slice(0, end)) t.write(x.d);
      setPos(end);
    });
    return () => {
      disposed = true;
      ro.disconnect();
      t.dispose();
    };
  }, [hit]);

  useEffect(() => {
    if (!playing || pos >= records.length) return;
    const cur = records[pos]!;
    const prev = records[pos - 1];
    const gap = prev ? Math.min(1500, (cur.t - prev.t) / speed) : 0;
    const id = setTimeout(() => {
      term.current?.write(cur.d);
      setPos(pos + 1);
    }, gap);
    return () => clearTimeout(id);
  }, [playing, pos, records, speed]);

  const seek = (n: number) => {
    const t = term.current;
    if (!t) return;
    t.reset();
    for (const x of records.slice(0, n)) t.write(x.d);
    setPos(n);
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px]">
        <span className="font-mono">{hit.sessionName}</span>
        <Button small variant="ghost" aria-label="Restart replay" onClick={() => seek(0)}>
          <SkipBack size={12} />
        </Button>
        <Button small onClick={() => setPlaying(!playing)} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause size={12} /> : <Play size={12} />}
        </Button>
        <input
          type="range"
          className="flex-1"
          min={0}
          max={records.length}
          value={pos}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Replay position"
        />
        <select
          className="rounded border border-line bg-bg px-1 text-[11.5px]"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label="Speed"
        >
          {[1, 2, 4, 8, 16].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <span className="w-24 text-right font-mono text-[11px] text-faint">
          {records[pos - 1] ? new Date(records[pos - 1]!.t).toLocaleTimeString() : ''}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 bg-term">
        <div ref={host} className="absolute inset-0 p-1.5" />
      </div>
    </>
  );
}
