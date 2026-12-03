import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, Check, ChevronDown, Loader2, Plus, Search, Square, Zap } from 'lucide-react';
import { compareModels } from '@shared/modelHealth';
import type { ChatAgentOption, ChatModelOption, ChatModelRef } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { attempt, toast } from '@/store/dialogs';

interface Props {
  sessionId: string;
  busy: boolean;
  ready: boolean;
  model: ChatModelRef | null;
  agent: string | null;
  onSend: (text: string) => void;
  autoFocus?: boolean;
  large?: boolean;
}

export function Composer({ sessionId, busy, ready, model, agent, onSend, autoFocus, large }: Props) {
  const [text, setText] = useState('');
  const [models, setModels] = useState<ChatModelOption[] | null>(null);
  const [agents, setAgents] = useState<ChatAgentOption[]>([]);
  const [picker, setPicker] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  const loadModels = useCallback(
    () =>
      invoke('chat:models', { id: sessionId })
        .then((r) => setModels(r.models))
        .catch(() => setModels([])),
    [sessionId],
  );
  useEffect(() => {
    if (!ready) return;
    void loadModels();
    void invoke('chat:agents', { id: sessionId })
      .then(setAgents)
      .catch(() => setAgents([]));
  }, [sessionId, ready, loadModels]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const current = models?.find((m) => model && m.providerId === model.providerID && m.id === model.modelID);
  const modelLabel = current?.name ?? model?.modelID ?? 'Default model';
  const visibleAgents =
    agents.filter((a) => ['build', 'plan'].includes(a.name)).length >= 2
      ? agents.filter((a) => ['build', 'plan'].includes(a.name))
      : agents.slice(0, 3);
  const activeAgent = agent ?? visibleAgents[0]?.name ?? null;

  const select = (m: ChatModelRef | null, a: string | null) =>
    void attempt(() => invoke('chat:select', { id: sessionId, model: m, agent: a }));

  const submit = () => {
    const t = text.trim();
    if (!t || !ready) return;
    onSend(t);
    setText('');
  };

  return (
    <div
      className={`relative rounded-[26px] bg-[#1b1b1e] ring-1 ring-white/[0.07] shadow-[0_20px_60px_rgba(0,0,0,0.45)] transition-shadow focus-within:ring-white/[0.14] ${large ? 'px-5 pt-4 pb-3' : 'px-4 pt-3 pb-2.5'}`}
    >
      <textarea
        ref={ref}
        autoFocus={autoFocus}
        rows={1}
        value={text}
        disabled={!ready}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={ready ? (busy ? 'Add a follow-up…' : 'Ask anything…') : 'Starting the agent…'}
        aria-label="Message the agent"
        className={`chat-input selectable w-full resize-none bg-transparent leading-relaxed text-white outline-none placeholder:text-white/35 ${large ? 'text-[16px]' : 'text-[14px]'}`}
      />
      <div className="mt-2 flex items-center gap-1.5">
        <button
          className="flex h-8 w-8 items-center justify-center rounded-full text-white/70 hover:bg-white/[0.06] hover:text-white"
          aria-label="Reference a file"
          title="Reference a file in the project"
          onClick={async () => {
            const path = await invoke('dialog:pickFile', { sessionId }).catch(() => null);
            if (path) setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@${path} `);
            else toast('Tip: type @ followed by a file path to reference it.', 'info', 3000);
            ref.current?.focus();
          }}
        >
          <Plus size={18} strokeWidth={1.8} />
        </button>

        {visibleAgents.length > 1 && (
          <div
            className="flex items-center rounded-full bg-black/30 p-0.5 ring-1 ring-white/[0.05]"
            role="radiogroup"
            aria-label="Agent"
          >
            {visibleAgents.map((a) => (
              <button
                key={a.name}
                role="radio"
                aria-checked={activeAgent === a.name}
                title={a.description}
                onClick={() => select(model, a.name)}
                className={`rounded-full px-3 py-1 text-[12.5px] capitalize transition-colors ${activeAgent === a.name ? 'bg-white text-black' : 'text-white/60 hover:text-white'}`}
              >
                {a.name}
              </button>
            ))}
          </div>
        )}

        <div className="relative">
          <button
            onClick={() => {
              if (!picker) void loadModels();
              setPicker(!picker);
            }}
            className="flex max-w-[220px] items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] text-white/75 hover:bg-white/[0.06] hover:text-white"
            aria-haspopup="listbox"
            aria-expanded={picker}
          >
            <span className="truncate">{modelLabel}</span>
            {current?.toolHealth === 'bad' ? (
              <ToolWarning m={current} />
            ) : (
              current?.speedMs !== undefined && <SpeedBadge ms={current.speedMs} />
            )}
            {current?.free && (
              <span className="rounded-full bg-ok/15 px-1.5 text-[10px] font-medium text-ok">free</span>
            )}
            <ChevronDown size={13} className="shrink-0 opacity-60" />
          </button>
          {picker && (
            <ModelPicker
              models={models ?? []}
              value={model}
              sessionId={sessionId}
              onMeasured={() => void loadModels()}
              onClose={() => setPicker(false)}
              onPick={(m) => {
                setPicker(false);
                select(m, activeAgent);
              }}
            />
          )}
        </div>

        <span className="flex-1" />
        {busy ? (
          <button
            onClick={() => void attempt(() => invoke('chat:stop', { id: sessionId }))}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-105"
            aria-label="Stop"
            title="Stop the agent"
          >
            <Square size={13} fill="currentColor" />
          </button>
        ) : null}
        <button
          onClick={submit}
          disabled={!text.trim() || !ready}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-black transition-all hover:scale-105 disabled:scale-100 disabled:bg-white/15 disabled:text-white/40"
          aria-label="Send"
          title="Send (Enter)"
        >
          <ArrowUp size={18} strokeWidth={2.2} />
        </button>
      </div>
    </div>
  );
}

function fmtSpeed(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}

/** Measured time to first text: green is snappy, amber is usable, red is slow. */
function SpeedBadge({ ms }: { ms: number }) {
  const tone = ms < 4000 ? 'text-ok' : ms < 12_000 ? 'text-warn' : 'text-err';
  return (
    <span
      className={`flex shrink-0 items-center gap-0.5 text-[10.5px] tabular-nums ${tone}`}
      title={`Usually starts answering in about ${fmtSpeed(ms)} (measured on this computer)`}
    >
      <Zap size={10} fill="currentColor" strokeWidth={0} />
      {fmtSpeed(ms)}
    </span>
  );
}

/** Shown for models whose tool calls keep coming back malformed: they cannot edit files reliably. */
function ToolWarning({ m }: { m: ChatModelOption }) {
  return (
    <span
      className="flex shrink-0 items-center gap-0.5 text-[10.5px] text-err"
      title={`${m.toolErrors ?? 0} of ${m.toolCalls ?? 0} tool calls from this model were malformed. It may fail to edit files or run commands.`}
    >
      <AlertTriangle size={10} />
      tools
    </span>
  );
}

function ModelPicker({
  models,
  value,
  sessionId,
  onPick,
  onClose,
  onMeasured,
}: {
  models: ChatModelOption[];
  value: ChatModelRef | null;
  sessionId: string;
  onPick: (m: ChatModelRef) => void;
  onClose: () => void;
  onMeasured: () => void;
}) {
  const [measuring, setMeasuring] = useState(false);
  const measure = async () => {
    setMeasuring(true);
    try {
      const r = await invoke('chat:measureSpeed', { id: sessionId });
      if (r.limited) {
        toast(
          `The free-usage limit of OpenCode's free models is reached, so the test stopped${r.measured ? ` after ${r.measured} model${r.measured === 1 ? '' : 's'}` : ''}. Nothing was recorded for the rest.`,
          'error',
          6000,
        );
        onMeasured();
        return;
      }
      toast(
        `Measured ${r.measured} free model${r.measured === 1 ? '' : 's'}${r.failed ? ` (${r.failed} did not answer)` : ''}.`,
        'info',
        3000,
      );
      onMeasured();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setMeasuring(false);
    }
  };
  const [q, setQ] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [onClose]);
  const groups = useMemo(() => {
    const ql = q.toLowerCase();
    const list = models.filter(
      (m) => (!freeOnly || m.free) && (!ql || `${m.name} ${m.id} ${m.providerName}`.toLowerCase().includes(ql)),
    );
    const by = new Map<string, ChatModelOption[]>();
    for (const m of list) by.set(m.providerName, [...(by.get(m.providerName) ?? []), m]);
    // Proven tool use first, then speed; unmeasured and unreliable models after them.
    for (const [k, ms] of by) by.set(k, [...ms].sort(compareModels));
    return [...by.entries()].sort((a, b) => Number(b[1].some((m) => m.free)) - Number(a[1].some((m) => m.free)));
  }, [models, q, freeOnly]);
  return (
    <div
      ref={box}
      className="chat-pop absolute bottom-full left-0 z-30 mb-2 w-[340px] overflow-hidden rounded-2xl bg-[#18181b]/95 shadow-[0_24px_80px_rgba(0,0,0,0.6)] ring-1 ring-white/[0.09] backdrop-blur-xl"
      role="listbox"
      aria-label="Choose a model"
    >
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2.5">
        <Search size={14} className="text-white/40" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search models"
          className="chat-input flex-1 bg-transparent text-[13px] text-white outline-none placeholder:text-white/35"
        />
        <button
          onClick={() => setFreeOnly(!freeOnly)}
          className={`rounded-full px-2.5 py-0.5 text-[11px] ${freeOnly ? 'bg-ok/20 text-ok' : 'bg-white/[0.06] text-white/60 hover:text-white'}`}
        >
          Free
        </button>
      </div>
      <div className="max-h-[340px] overflow-y-auto p-1.5">
        {groups.map(([provider, list]) => (
          <div key={provider} className="mb-1">
            <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-medium tracking-wider text-white/35 uppercase">
              {provider}
            </div>
            {list.slice(0, 80).map((m) => {
              const active = value?.providerID === m.providerId && value.modelID === m.id;
              return (
                <button
                  key={`${m.providerId}/${m.id}`}
                  role="option"
                  aria-selected={active}
                  onClick={() => onPick({ providerID: m.providerId, modelID: m.id })}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] ${active ? 'bg-white/[0.08] text-white' : 'text-white/80 hover:bg-white/[0.05]'}`}
                >
                  <span className="flex-1 truncate">{m.name}</span>
                  {m.toolHealth === 'bad' && <ToolWarning m={m} />}
                  {m.speedMs !== undefined && <SpeedBadge ms={m.speedMs} />}
                  {m.reasoning && <span className="text-[10px] text-white/35">reasoning</span>}
                  {m.free && <span className="rounded-full bg-ok/15 px-1.5 text-[10px] text-ok">free</span>}
                  {active && <Check size={14} className="text-white" />}
                </button>
              );
            })}
          </div>
        ))}
        {!groups.length && (
          <div className="px-3 py-6 text-center text-[12.5px] text-white/40">
            No models. Connect a provider in OpenCode or use Gateway mode.
          </div>
        )}
      </div>
      {models.some((m) => m.free) && (
        <button
          onClick={() => void measure()}
          disabled={measuring}
          className="flex w-full items-center justify-center gap-1.5 border-t border-white/[0.06] px-3 py-2.5 text-[12px] text-white/60 hover:bg-white/[0.04] hover:text-white disabled:text-white/40"
          title="Asks each free model to make one read-only tool call (list files) in a temporary conversation, and times it"
        >
          {measuring ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
          {measuring ? 'Measuring free models…' : 'Test speed and tool use of free models'}
        </button>
      )}
    </div>
  );
}
