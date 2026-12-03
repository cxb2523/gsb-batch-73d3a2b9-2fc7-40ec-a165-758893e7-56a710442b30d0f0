import { memo, useState } from 'react';
import { History, MoreHorizontal, Play, RotateCcw, Undo2, X } from 'lucide-react';
import type { Session } from '@shared/types';
import { useUi } from '@/store/ui';
import { actions } from '@/store/actions';
import { openMenu } from '@/store/dialogs';
import { invoke } from '@/lib/ipc';
import { StatusDot, STATUS_LABEL } from '../StatusDot';
import { AgentIcon, AGENT_COLOR } from '../AgentIcon';
import { TerminalView } from './TerminalView';
import { cardMenuExtras } from './cardMenu';
import { QualityBadge } from './QualityBadge';
import { undoLastTurn } from './CheckpointsPanel';
import { ChatView } from '../chat/ChatView';
import { useQuality } from '@/store/quality';

interface Props {
  session: Session;
  index: number;
  onDragStart: (id: string) => void;
  onDropOn: (id: string) => void;
}

const STATUS_TEXT: Record<Session['status'], string> = {
  starting: 'text-muted',
  working: 'text-muted',
  waiting: 'text-warn',
  idle: 'text-faint',
  error: 'text-err',
  exited: 'text-faint',
};

export const SessionCard = memo(function SessionCard({ session, index, onDragStart, onDropOn }: Props) {
  const focused = useUi((s) => s.focusedSessionId === session.id);
  const focus = useUi((s) => s.focusSession);
  const lastPrompt = useUi((s) => s.lastPrompt[session.id]);
  const [reply, setReply] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const waiting = session.status === 'waiting';
  const dead = session.status === 'exited' || session.status === 'error';
  const isChat = session.adapterId === 'opencode';
  const quality = useQuality((s) => !!s.bySession[session.id]);

  const menu = (e: React.MouseEvent) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, [
      { label: 'Rename…', onClick: () => void actions.renameSession(session) },
      { label: 'Set task title…', onClick: () => void actions.setTask(session) },
      dead
        ? { label: 'Start', onClick: () => void actions.startSession(session) }
        : { label: 'Restart', onClick: () => void actions.restartSession(session) },
      ...(dead ? [{ label: 'Resume (agent resume)', onClick: () => void actions.startSession(session, true) }] : []),
      { label: 'Stop', disabled: dead, onClick: () => void actions.stopSession(session) },
      {
        label: 'Show launch command',
        onClick: () =>
          void invoke('sessions:launchInfo', { id: session.id }).then((i) =>
            actions.showInfo(session, i.display ?? 'not started yet', i.configPath),
          ),
      },
      ...cardMenuExtras(session),
      { label: 'Close session…', danger: true, onClick: () => void actions.closeSession(session) },
    ]);
  };

  const topColor = waiting
    ? 'var(--warn)'
    : focused
      ? session.adapterId === 'custom'
        ? 'var(--accent)'
        : (AGENT_COLOR[session.adapterId] ?? 'var(--accent)')
      : 'transparent';

  return (
    <section
      aria-label={`${session.name}: ${session.taskTitle || 'no task'} (${STATUS_LABEL[session.status]})`}
      data-session-id={session.id}
      onMouseDown={() => focus(session.id)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-agentbase-session')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        if (e.dataTransfer.types.includes('application/x-agentbase-session')) {
          e.preventDefault();
          onDropOn(session.id);
        }
      }}
      className={`group relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-bg transition-colors ${
        dragOver ? 'border-accent' : waiting ? 'border-warn/70' : 'border-line-strong'
      }`}
    >
      <span className="absolute inset-x-0 top-0 h-[2px]" style={{ background: topColor }} aria-hidden />
      <header
        className="flex h-10 shrink-0 cursor-grab items-center gap-2.5 border-b border-line px-3"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-agentbase-session', session.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStart(session.id);
        }}
        onDoubleClick={() => void actions.renameSession(session)}
        title={index < 9 ? `Drag to reorder · ${'Ctrl/Cmd'}+${index + 1} to focus` : 'Drag to reorder'}
      >
        <AgentIcon adapterId={session.adapterId} size={15} />
        <span className="shrink-0 text-[13px] font-semibold text-fg">{session.name}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted" title={session.taskTitle}>
          {session.taskTitle}
        </span>
        {session.approvalsOff && (
          <span
            className="rounded bg-err/20 px-1 text-[10px] font-medium text-err"
            title={`Agent approval prompts look disabled: ${session.approvalsOff}`}
          >
            approvals off
          </span>
        )}
        {session.paused && <span className="rounded bg-warn/20 px-1 text-[10px] text-warn">paused</span>}
        {session.isLead && <span className="rounded bg-accent/20 px-1 text-[10px] text-accent">lead</span>}
        <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton
            label={dead ? 'Start session' : 'Restart session'}
            onClick={() => void (dead ? actions.startSession(session) : actions.restartSession(session))}
          >
            {dead ? <Play size={12} /> : <RotateCcw size={12} />}
          </IconButton>
          <IconButton label="Undo last agent turn" onClick={() => void undoLastTurn(session)}>
            <Undo2 size={12} />
          </IconButton>
          <IconButton label="Checkpoints" onClick={() => useUi.getState().setCheckpointsSessionId(session.id)}>
            <History size={12} />
          </IconButton>
          <IconButton label="Session menu" onClick={menu}>
            <MoreHorizontal size={13} />
          </IconButton>
          <IconButton label="Close session" danger onClick={() => void actions.closeSession(session)}>
            <X size={13} />
          </IconButton>
        </span>
        <StatusDot status={session.status} size={8} />
      </header>

      {isChat ? (
        <>
          <ChatView session={session} />
          {(dead || quality) && (
            <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-1.5 text-[11.5px]">
              <span className={`flex-1 ${STATUS_TEXT[session.status]}`}>
                {dead ? STATUS_LABEL[session.status] : ''}
              </span>
              <QualityBadge session={session} />
              {dead && (
                <button className="text-accent hover:underline" onClick={() => void actions.startSession(session)}>
                  Restart
                </button>
              )}
            </footer>
          )}
        </>
      ) : (
        <TerminalCardBody session={session} lastPrompt={lastPrompt} dead={dead} reply={reply} setReply={setReply} />
      )}
    </section>
  );
});

function TerminalCardBody({
  session,
  lastPrompt,
  dead,
  reply,
  setReply,
}: {
  session: Session;
  lastPrompt: string | undefined;
  dead: boolean;
  reply: string;
  setReply: (v: string) => void;
}) {
  return (
    <>
      {lastPrompt && (
        <div className="mx-2.5 mt-2.5 shrink-0 rounded-md bg-panel-2 px-2.5 py-1.5 font-mono text-[12.5px] leading-5 font-medium text-fg">
          <span className="text-muted">&gt; </span>
          {lastPrompt}
        </div>
      )}

      <TerminalView sessionId={session.id} />

      <footer className="shrink-0 px-3 pb-2">
        <div className={`flex items-center gap-2 py-1.5 font-mono text-[11.5px] ${STATUS_TEXT[session.status]}`}>
          <StatusDot status={session.status} size={6} />
          <span className="flex-1">
            {STATUS_LABEL[session.status]}
            {dead && session.exitCode !== null ? ` (exit code ${session.exitCode})` : ''}
          </span>
          <QualityBadge session={session} />
          {dead && (
            <button
              className="font-sans text-accent hover:underline"
              onClick={() => void actions.startSession(session)}
            >
              Restart
            </button>
          )}
        </div>
        <form
          className="flex items-center gap-1.5 border-t border-line pt-1.5 font-mono"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reply) return;
            void actions.reply(session, reply);
            setReply('');
          }}
        >
          <span className="text-[12px] text-faint">&gt;</span>
          <input
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            disabled={dead}
            placeholder={dead ? `${session.name} is not running` : `Reply to ${session.name}`}
            aria-label={`Reply to ${session.name}`}
            className="min-w-0 flex-1 bg-transparent py-0.5 text-[12px] text-fg outline-none placeholder:text-faint"
          />
        </form>
      </footer>
    </>
  );
}

function IconButton(p: {
  label: string;
  danger?: boolean;
  onClick: (e: React.MouseEvent) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={p.label}
      title={p.label}
      onClick={p.onClick}
      className={`rounded p-1 text-faint ${p.danger ? 'hover:text-err' : 'hover:text-fg'}`}
    >
      {p.children}
    </button>
  );
}
