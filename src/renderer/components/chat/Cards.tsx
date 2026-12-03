import { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, HelpCircle, ShieldQuestion } from 'lucide-react';
import type { ChatModelOption, ChatPermission, ChatQuestion, ChatState } from '@shared/types';
import { malformedThisTurn, suggestModel } from '@shared/modelHealth';
import { invoke } from '@/lib/ipc';
import { attempt } from '@/store/dialogs';

const pill = 'rounded-full px-4 py-1.5 text-[12.5px] font-medium transition-colors';

export function PermissionCard({ sessionId, p }: { sessionId: string; p: ChatPermission }) {
  const reply = (r: 'once' | 'always' | 'reject') =>
    void attempt(() => invoke('chat:permission', { id: sessionId, requestId: p.id, reply: r }));
  return (
    <div
      className="chat-pop my-3 rounded-2xl bg-gradient-to-b from-white/[0.06] to-white/[0.02] p-4 ring-1 ring-warn/30"
      role="alertdialog"
      aria-label="Permission request"
    >
      <div className="mb-2 flex items-center gap-2 text-[13px] text-white">
        <ShieldQuestion size={16} className="text-warn" />
        The agent wants to <span className="font-semibold">{p.permission}</span>
      </div>
      {(p.title || p.patterns.length > 0) && (
        <pre className="selectable mb-3 overflow-x-auto rounded-xl bg-black/40 px-3 py-2 font-mono text-[12px] whitespace-pre-wrap text-white/80">
          {p.title ?? p.patterns.join('\n')}
        </pre>
      )}
      <div className="flex justify-end gap-2">
        <button
          className={`${pill} bg-white/[0.06] text-white/80 hover:bg-white/[0.1]`}
          onClick={() => reply('reject')}
        >
          Deny
        </button>
        <button
          className={`${pill} bg-white/[0.06] text-white/80 hover:bg-white/[0.1]`}
          onClick={() => reply('always')}
        >
          Always allow
        </button>
        <button className={`${pill} bg-white text-black hover:bg-white/90`} onClick={() => reply('once')} autoFocus>
          Allow once
        </button>
      </div>
    </div>
  );
}

export function QuestionCard({ sessionId, q }: { sessionId: string; q: ChatQuestion }) {
  const [answers, setAnswers] = useState<string[][]>(q.questions.map(() => []));
  const toggle = (qi: number, label: string, multiple?: boolean) =>
    setAnswers((a) =>
      a.map((x, i) =>
        i !== qi ? x : multiple ? (x.includes(label) ? x.filter((l) => l !== label) : [...x, label]) : [label],
      ),
    );
  return (
    <div className="chat-pop my-3 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.08]">
      {q.questions.map((item, qi) => (
        <div key={qi} className="mb-3">
          <div className="mb-2 flex items-center gap-2 text-[13px] text-white">
            <HelpCircle size={15} className="text-accent" /> {item.question}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {item.options.map((o) => (
              <button
                key={o.label}
                title={o.description}
                onClick={() => toggle(qi, o.label, item.multiple)}
                className={`${pill} ${answers[qi]?.includes(o.label) ? 'bg-white text-black' : 'bg-white/[0.06] text-white/80 hover:bg-white/[0.1]'}`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="flex justify-end gap-2">
        <button
          className={`${pill} bg-white/[0.06] text-white/70`}
          onClick={() => void attempt(() => invoke('chat:question', { id: sessionId, requestId: q.id, answers: null }))}
        >
          Skip
        </button>
        <button
          className={`${pill} bg-white text-black disabled:opacity-40`}
          disabled={answers.some((a) => !a.length)}
          onClick={() => void attempt(() => invoke('chat:question', { id: sessionId, requestId: q.id, answers }))}
        >
          Answer
        </button>
      </div>
    </div>
  );
}

export function ErrorCard({ message, onChangeModel }: { message: string; onChangeModel: () => void }) {
  return (
    <div className="chat-pop my-3 flex items-start gap-3 rounded-2xl bg-err/[0.08] p-4 ring-1 ring-err/25" role="alert">
      <AlertCircle size={17} className="mt-0.5 shrink-0 text-err" />
      <div className="min-w-0 flex-1">
        <div className="selectable text-[13px] text-white/90">{message}</div>
        {/auth|api[- ]?key|unauthori|401|403/i.test(message) && (
          <button
            className="mt-2 text-[12.5px] text-white/60 underline-offset-2 hover:text-white hover:underline"
            onClick={onChangeModel}
          >
            Pick a different (free) model ↓
          </button>
        )}
      </div>
    </div>
  );
}

const STALL_MS = 45_000;

/**
 * Offered when the selected model is failing this turn: it keeps sending malformed tool calls
 * (it cannot edit files or run commands reliably), or it has not done anything for a while
 * (free models are sometimes overloaded). One click switches to a model with working tools.
 */
export function ModelTroubleCard({ sessionId, chat }: { sessionId: string; chat: ChatState }) {
  const bad = malformedThisTurn(chat.messages, chat.model);
  const userMsg = [...chat.messages].reverse().find((m) => m.role === 'user');
  const lastUser = userMsg?.id ?? '';
  const [dismissed, setDismissed] = useState('');
  const [models, setModels] = useState<ChatModelOption[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!chat.busy) return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [chat.busy]);
  // Stalled: busy, and nothing visible has happened since the last step started.
  const last = chat.messages[chat.messages.length - 1];
  const idleSince =
    last?.role === 'assistant'
      ? last.parts.some((p) => p.type === 'text' || p.type === 'tool' || p.type === 'reasoning')
        ? null
        : last.createdAt
      : (last?.createdAt ?? null);
  const stalled = chat.busy && !chat.retry && idleSince !== null && now - idleSince > STALL_MS;
  const broken = bad >= 2;
  const show = (broken || stalled) && dismissed !== lastUser;
  useEffect(() => {
    if (!show) return;
    void invoke('chat:models', { id: sessionId })
      .then((r) => setModels(r.models))
      .catch(() => setModels([]));
  }, [show, sessionId, bad]);
  if (!show || !models) return null;
  const current = models.find((m) => m.providerId === chat.model?.providerID && m.id === chat.model?.modelID);
  const alt = suggestModel(models, chat.model);
  const switchTo = async (m: ChatModelOption, retry: boolean) => {
    await attempt(async () => {
      await invoke('chat:select', {
        id: sessionId,
        model: { providerID: m.providerId, modelID: m.id },
        agent: chat.agent,
      });
      if (retry) {
        if (chat.busy) await invoke('chat:stop', { id: sessionId });
        const text = broken
          ? 'The previous model could not use the tools correctly. Please continue the task from where it stopped.'
          : (userMsg?.parts.find((p) => p.type === 'text')?.text ?? '');
        if (text.trim()) await invoke('chat:send', { id: sessionId, text });
      }
    });
    setDismissed(lastUser);
  };
  return (
    <div className="chat-pop my-3 rounded-2xl bg-warn/[0.07] p-4 ring-1 ring-warn/25" role="alert">
      <div className="flex items-start gap-3">
        <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1 text-[13px] text-white/85">
          <span className="font-medium text-white">{current?.name ?? chat.model?.modelID ?? 'This model'}</span>{' '}
          {broken
            ? `keeps sending broken tool calls (${bad} this turn), so it can't reliably edit files or run commands.`
            : `hasn't responded for ${Math.round((now - (idleSince ?? now)) / 1000)}s. Free models are sometimes overloaded.`}
          {alt ? (
            <>
              {' '}
              Switch to <span className="font-medium text-white">{alt.name}</span>
              {alt.speedMs !== undefined ? ` (about ${(alt.speedMs / 1000).toFixed(1)}s to start)` : ''}?
            </>
          ) : (
            ' Pick another model from the list below.'
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button
          className="rounded-full px-3 py-1.5 text-[12.5px] text-white/60 hover:text-white"
          onClick={() => setDismissed(lastUser)}
        >
          {broken ? `Keep ${current?.name ?? 'this model'}` : 'Keep waiting'}
        </button>
        {alt && (
          <>
            <button
              className="rounded-full bg-white/[0.07] px-3 py-1.5 text-[12.5px] text-white/85 ring-1 ring-white/10 hover:bg-white/[0.12]"
              onClick={() => void switchTo(alt, false)}
            >
              Switch
            </button>
            <button
              className="rounded-full bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-black hover:bg-white/90"
              onClick={() => void switchTo(alt, true)}
            >
              {broken ? 'Switch and continue' : 'Switch and retry'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** The provider refused because of a usage limit; OpenCode keeps retrying until it resets. */
export function LimitCard({ sessionId, retry }: { sessionId: string; retry: NonNullable<ChatState['retry']> }) {
  const limit = retry.limit!;
  const when =
    retry.next && retry.next > Date.now()
      ? new Date(retry.next).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
      : null;
  return (
    <div className="chat-pop my-3 rounded-2xl bg-warn/[0.07] p-4 ring-1 ring-warn/25" role="alert">
      <div className="flex items-start gap-3">
        <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1 text-[13px] leading-relaxed text-white/85">
          <div className="font-medium text-white">{limit.title}</div>
          <div className="selectable mt-0.5 text-white/70">{limit.message}</div>
          <div className="mt-2 text-white/60">
            {when ? `OpenCode will retry automatically around ${when}. ` : 'OpenCode keeps retrying automatically. '}
            To keep working now, pick a model from a provider you have connected in OpenCode, or switch this workspace
            to Gateway mode to use your own API keys.
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {limit.link && (
          <button
            className="rounded-full px-3 py-1.5 text-[12.5px] text-white/55 hover:text-white"
            onClick={() => void invoke('shell:openExternal', { url: limit.link! })}
          >
            Provider details
          </button>
        )}
        <button
          className="rounded-full bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-black hover:bg-white/90"
          onClick={() => void attempt(() => invoke('chat:stop', { id: sessionId }))}
        >
          Stop retrying
        </button>
      </div>
    </div>
  );
}
