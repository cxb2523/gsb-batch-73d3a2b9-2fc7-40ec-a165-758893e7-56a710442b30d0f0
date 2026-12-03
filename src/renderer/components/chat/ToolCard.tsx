import { memo, useState } from 'react';
import {
  Check,
  ChevronRight,
  FileText,
  FilePen,
  ListChecks,
  Search,
  SquareTerminal,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ChatPart } from '@shared/types';
import { DotMatrix, type Activity } from './DotMatrix';

export function toolActivity(name: string): Activity {
  const n = name.toLowerCase();
  if (/todo/.test(n)) return 'Planning';
  if (/(^|_)(read|list|ls|view)$/.test(n)) return 'Reading';
  if (/(grep|glob|search|find|fetch)/.test(n)) return 'Searching';
  if (/(edit|write|patch|apply)/.test(n)) return 'Editing';
  if (/(bash|shell|exec|run)/.test(n)) return 'Running';
  if (/(task|agent)/.test(n)) return 'Delegating';
  return 'Working';
}

const ICONS: Record<Activity, LucideIcon> = {
  Reading: FileText,
  Searching: Search,
  Editing: FilePen,
  Running: SquareTerminal,
  Planning: ListChecks,
  Delegating: Users,
  Thinking: Wrench,
  Sending: Wrench,
  Working: Wrench,
  Retrying: Wrench,
};

const PAST: Record<Activity, string> = {
  Reading: 'Read',
  Searching: 'Searched',
  Editing: 'Edited',
  Running: 'Ran',
  Planning: 'Updated plan',
  Delegating: 'Delegated',
  Thinking: 'Thought',
  Sending: 'Sent',
  Working: 'Used',
  Retrying: 'Retried',
};

function target(input: Record<string, unknown> | undefined, title?: string): string {
  if (!input) return title ?? '';
  const v =
    input.filePath ?? input.path ?? input.pattern ?? input.command ?? input.url ?? input.query ?? input.description;
  const s = typeof v === 'string' ? v : (title ?? '');
  return s.replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~').replace(/\\/g, '/');
}

function duration(p: ChatPart): string {
  if (!p.startedAt || !p.endedAt) return '';
  const ms = p.endedAt - p.startedAt;
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export const ToolCard = memo(function ToolCard({ part }: { part: ChatPart }) {
  const [open, setOpen] = useState(false);
  const t = part.tool!;
  const act = toolActivity(t.name);
  const Icon = ICONS[act];
  const running = t.status === 'running' || t.status === 'pending';
  const tgt = target(t.input, t.title);
  return (
    <div className="chat-pop my-1.5">
      <button
        onClick={() => setOpen(!open)}
        className="group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-white/[0.04]"
        aria-expanded={open}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] ring-1 ring-white/[0.06]">
          {running ? <DotMatrix activity={act} size={12} /> : <Icon size={14} className="text-white/70" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px]">
          <span className={running ? 'text-white' : 'text-white/80'}>
            {running ? `${act}…` : t.status === 'error' ? `${act} failed` : PAST[act]}
          </span>{' '}
          <span className="font-mono text-[12px] text-white/45">{tgt}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-white/35">
          {duration(part)}
          {t.status === 'completed' && <Check size={13} className="text-ok" />}
          {t.status === 'error' && <X size={13} className="text-err" />}
          <ChevronRight
            size={13}
            className={`transition-transform ${open ? 'rotate-90' : ''} opacity-0 group-hover:opacity-100`}
          />
        </span>
      </button>
      {open && (
        <div className="mx-2.5 mt-1 mb-2 space-y-2 rounded-xl bg-[#121214] p-3 ring-1 ring-white/[0.06]">
          {t.input && Object.keys(t.input).length > 0 && (
            <pre className="selectable max-h-48 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap text-white/60">
              {JSON.stringify(t.input, null, 2)}
            </pre>
          )}
          {(t.output || t.error) && (
            <pre
              className={`selectable max-h-72 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap ${t.error ? 'text-err' : 'text-white/80'}`}
            >
              {(t.error ?? t.output ?? '').slice(0, 20_000)}
            </pre>
          )}
          {!t.output && !t.error && !t.input && <div className="text-[12px] text-white/40">No details.</div>}
        </div>
      )}
    </div>
  );
});

export function ReasoningBlock({ part, live }: { part: ChatPart; live: boolean }) {
  const [open, setOpen] = useState(false);
  const secs = part.startedAt && part.endedAt ? ((part.endedAt - part.startedAt) / 1000).toFixed(1) : null;
  if (!part.text?.trim() && !live) return null;
  return (
    <div className="my-1.5">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-lg px-1 py-1 text-[12.5px] text-white/45 hover:text-white/75"
        aria-expanded={open}
      >
        {live ? (
          <DotMatrix activity="Thinking" size={11} />
        ) : (
          <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
        {live ? 'Thinking…' : secs ? `Thought for ${secs}s` : 'Thought'}
      </button>
      {open && part.text && (
        <div className="selectable mt-1 ml-1 border-l border-white/10 pl-3.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-white/45">
          {part.text}
        </div>
      )}
    </div>
  );
}
