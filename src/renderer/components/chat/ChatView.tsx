import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, Square } from 'lucide-react';
import type { ChatMessage, ChatState, Session } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useChat } from '@/store/chat';
import { attempt } from '@/store/dialogs';
import { Markdown } from './Markdown';
import { ReasoningBlock, ToolCard, toolActivity } from './ToolCard';
import { StatusPill, type Activity } from './DotMatrix';
import { Composer } from './Composer';
import { ErrorCard, LimitCard, ModelTroubleCard, PermissionCard, QuestionCard } from './Cards';

const SUGGESTIONS = [
  'Explain this project',
  'Find and fix a bug',
  'Write tests for the main module',
  'Refactor for readability',
];

/** What the agent is doing right now, for the floating status pill. */
function currentActivity(chat: ChatState): { activity: Activity; label?: string } | null {
  if (chat.retry)
    return {
      activity: 'Retrying',
      label: chat.retry.limit
        ? 'Usage limit reached'
        : chat.retry.message.startsWith('Restarting')
          ? 'Restarting agent'
          : `Retrying (${chat.retry.attempt})`,
    };
  if (!chat.busy) return null;
  const last = [...chat.messages].reverse().find((m) => m.role === 'assistant');
  const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
  if (!last || (lastUser && last.createdAt < lastUser.createdAt)) return { activity: 'Sending' };
  const running = [...last.parts]
    .reverse()
    .find((p) => p.type === 'tool' && (p.tool?.status === 'running' || p.tool?.status === 'pending'));
  if (running) return { activity: toolActivity(running.tool!.name) };
  const tail = last.parts[last.parts.length - 1];
  if (tail?.type === 'text' && tail.text) return { activity: 'Working', label: 'Writing' };
  return { activity: 'Thinking' };
}

function AssistantMessage({ m, live, showError }: { m: ChatMessage; live: boolean; showError: boolean }) {
  const parts = m.parts.filter(
    (p) => p.type === 'text' || p.type === 'reasoning' || p.type === 'tool' || p.type === 'patch',
  );
  return (
    <div className="chat-pop">
      {parts.map((p, i) => {
        if (p.type === 'text') return p.text?.trim() ? <Markdown key={p.id} text={p.text} /> : null;
        if (p.type === 'reasoning')
          return <ReasoningBlock key={p.id} part={p} live={live && i === parts.length - 1 && !p.endedAt} />;
        if (p.type === 'tool') return <ToolCard key={p.id} part={p} />;
        if (p.type === 'patch' && p.files?.length)
          return (
            <div key={p.id} className="my-1.5 px-2.5 text-[11.5px] text-white/35">
              Changed {p.files.length} file{p.files.length === 1 ? '' : 's'}
            </div>
          );
        return null;
      })}
      {m.error === 'Stopped.' ? (
        <div className="flex items-center gap-1.5 px-0.5 text-[12px] text-white/35">
          <Square size={9} fill="currentColor" /> Stopped
        </div>
      ) : m.error && showError ? (
        <div className="flex items-start gap-1.5 px-0.5 text-[12.5px] leading-relaxed text-err/90">
          <AlertCircle size={13} className="mt-[3px] shrink-0" /> <span className="selectable">{m.error}</span>
        </div>
      ) : null}
      {m.completedAt && (m.modelId || m.tokens) && (
        <div className="mt-1.5 flex gap-2 px-0.5 text-[11px] text-white/25">
          {m.modelId && <span>{m.modelId}</span>}
          {m.tokens && m.tokens.output > 0 && <span>· {m.tokens.input + m.tokens.output} tokens</span>}
          {m.completedAt && <span>· {((m.completedAt - m.createdAt) / 1000).toFixed(1)}s</span>}
        </div>
      )}
    </div>
  );
}

export function ChatView({ session }: { session: Session }) {
  const chat = useChat((s) => s.chats[session.id]);
  const load = useChat((s) => s.load);
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const running = !['exited', 'error'].includes(session.status);

  useEffect(() => {
    void load(session.id);
  }, [session.id, session.status, load]);

  const msgCount = chat?.messages.length ?? 0;
  const lastText = chat?.messages[msgCount - 1]?.parts.map((p) => p.text?.length ?? 0).reduce((a, b) => a + b, 0) ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [msgCount, lastText, chat?.permissions.length, chat?.busy, atBottom]);

  const activity = useMemo(() => (chat ? currentActivity(chat) : null), [chat]);
  const send = (text: string) => {
    setAtBottom(true);
    void attempt(() => invoke('chat:send', { id: session.id, text }));
  };

  if (!chat) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-bg">
        {running ? (
          <StatusPill activity="Working" label="Starting agent" />
        ) : (
          <div className="text-[13px] text-white/40">
            This session is not running. Restart it to continue the conversation.
          </div>
        )}
      </div>
    );
  }

  const empty = chat.messages.length === 0;

  if (empty && chat.permissions.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-bg px-6">
        <div className="w-full max-w-[640px]">
          <h2 className="chat-pop mb-7 text-center text-[30px] font-light tracking-tight text-white/95">
            How can I help you?
          </h2>
          <Composer
            sessionId={session.id}
            busy={chat.busy}
            ready={chat.ready && running}
            model={chat.model}
            agent={chat.agent}
            onSend={send}
            autoFocus
            large
          />
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => send(s)}
                disabled={!chat.ready || !running}
                className="rounded-full bg-white/[0.04] px-3.5 py-1.5 text-[12.5px] text-white/55 ring-1 ring-white/[0.06] transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-40"
              >
                {s}
              </button>
            ))}
          </div>
          {chat.error && <ErrorCard message={chat.error} onChangeModel={() => undefined} />}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}
      >
        <div className="mx-auto w-full max-w-[760px] space-y-5 px-5 pt-5 pb-8">
          {chat.messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={m.id} className="chat-pop flex justify-end">
                <div className="selectable max-w-[85%] rounded-[22px] rounded-br-md bg-[#232326] px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap text-white ring-1 ring-white/[0.05]">
                  {m.parts
                    .map((p) => p.text)
                    .filter(Boolean)
                    .join('\n')}
                </div>
              </div>
            ) : (
              <AssistantMessage
                key={m.id}
                m={m}
                live={chat.busy && i === chat.messages.length - 1}
                showError={m.error !== chat.error || i !== chat.messages.length - 1}
              />
            ),
          )}
          {chat.permissions.map((p) => (
            <PermissionCard key={p.id} sessionId={session.id} p={p} />
          ))}
          {chat.questions.map((q) => (
            <QuestionCard key={q.id} sessionId={session.id} q={q} />
          ))}
          <ModelTroubleCard sessionId={session.id} chat={chat} />
          {chat.retry?.limit && <LimitCard sessionId={session.id} retry={chat.retry} />}
          {chat.error && (
            <ErrorCard
              message={chat.error}
              onChangeModel={() =>
                document
                  .querySelector<HTMLButtonElement>(`[data-session-id="${session.id}"] [aria-haspopup="listbox"]`)
                  ?.click()
              }
            />
          )}
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-[760px] px-4 pb-4">
        <div className="pointer-events-none absolute inset-x-0 bottom-full z-10 mb-3 flex justify-center">
          {activity && <StatusPill activity={activity.activity} label={activity.label} />}
          {!activity && !atBottom && (
            <button
              className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full bg-[#232326] text-white/80 ring-1 ring-white/10 hover:text-white"
              onClick={() => {
                setAtBottom(true);
                scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
              }}
              aria-label="Jump to latest"
            >
              <ArrowDown size={15} />
            </button>
          )}
        </div>
        <Composer
          sessionId={session.id}
          busy={chat.busy}
          ready={chat.ready && running}
          model={chat.model}
          agent={chat.agent}
          onSend={send}
        />
      </div>
    </div>
  );
}
