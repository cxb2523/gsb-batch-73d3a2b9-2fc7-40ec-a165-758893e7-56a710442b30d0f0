import { useCallback, useEffect, useMemo, useState } from 'react';
import { Crown, Hand, MessageSquare, Play, Plus, Send, UserCheck } from 'lucide-react';
import type { Session, TeamMessage, TeamTask } from '@shared/types';
import { invoke, on } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { attempt, promptDialog, toast } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { EmptyState } from '@/components/EmptyState';
import { StatusDot } from '@/components/StatusDot';
import { Button, Modal } from '@/components/Overlays';
import { Badge, Field, inputCls } from '@/components/ui';

const COLUMNS: { id: TeamTask['status']; label: string }[] = [
  { id: 'todo', label: 'To do' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'done', label: 'Done' },
];

export function TeamView() {
  const wsId = useUi((s) => s.activeWorkspaceId);
  const all = useData((s) => s.sessions);
  const sessions = useMemo(
    () => all.filter((s) => s.workspaceId === wsId).sort((a, b) => a.ordinal - b.ordinal),
    [all, wsId],
  );
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [tasks, setTasks] = useState<TeamTask[]>([]);
  const [leadFor, setLeadFor] = useState<Session | null>(null);
  const [newTask, setNewTask] = useState(false);

  const load = useCallback(async () => {
    if (!wsId) return;
    const [m, t] = await Promise.all([
      invoke('team:messages', { workspaceId: wsId }),
      invoke('team:tasks', { workspaceId: wsId }),
    ]);
    setMessages(m);
    setTasks(t);
  }, [wsId]);
  useEffect(() => {
    void attempt(load);
    return on('team:event', (e) => {
      if (e.workspaceId === wsId) void load();
      if (e.kind === 'blocked') toast(e.text, 'warn', 8000);
    });
  }, [load, wsId]);

  if (!wsId)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspaceHeader />
        <EmptyState title="Select a workspace" />
      </div>
    );
  const name = (id: string | null) => (id ? (sessions.find((s) => s.id === id)?.name ?? 'closed session') : 'you');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        right={
          <Button small variant="primary" onClick={() => setNewTask(true)}>
            <Plus size={12} /> Task
          </Button>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[260px_1fr_380px] gap-2 p-2">
        {/* Roster */}
        <section className="flex min-h-0 flex-col rounded-lg border border-line bg-panel" aria-label="Team roster">
          <h3 className="mono-label border-b border-line px-3 py-2 text-faint">Roster</h3>
          <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {sessions.map((s) => (
              <li key={s.id} className="rounded-md p-2 hover:bg-elev">
                <div className="flex items-center gap-2">
                  <StatusDot status={s.status} />
                  <span className="font-mono text-[12px]">{s.name}</span>
                  {s.isLead && <Badge tone="accent">lead</Badge>}
                  {s.teamPaused && <Badge tone="warn">taken over</Badge>}
                </div>
                <div className="mt-0.5 truncate pl-4 text-[11px] text-muted">{s.taskTitle || '-'}</div>
                <div className="mt-1 flex gap-1 pl-4">
                  <Button
                    small
                    variant="ghost"
                    onClick={() => setLeadFor(s)}
                    title="Make this session the lead and set its mission"
                  >
                    <Crown size={11} /> Lead
                  </Button>
                  <Button
                    small
                    variant="ghost"
                    title={
                      s.teamPaused
                        ? 'Resume delivering team messages'
                        : 'Take over: hold team messages for this session'
                    }
                    onClick={() => void attempt(() => invoke('team:pause', { sessionId: s.id, paused: !s.teamPaused }))}
                  >
                    {s.teamPaused ? <UserCheck size={11} /> : <Hand size={11} />}{' '}
                    {s.teamPaused ? 'Hand back' : 'Take over'}
                  </Button>
                </div>
              </li>
            ))}
            {!sessions.length && (
              <li className="p-3 text-[12px] text-faint">Start sessions in this workspace to form a team.</li>
            )}
          </ul>
        </section>

        {/* Task board + graph */}
        <div className="flex min-h-0 flex-col gap-2">
          <section className="grid min-h-0 flex-1 grid-cols-3 gap-2" aria-label="Task board">
            {COLUMNS.map((col) => (
              <div
                key={col.id}
                className="flex min-h-0 flex-col rounded-lg border border-line bg-panel"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData('text/x-agentbase-task');
                  if (id) void attempt(() => invoke('team:updateTask', { id, status: col.id }));
                }}
              >
                <h3 className="mono-label border-b border-line px-3 py-2 text-faint">
                  {col.label} · {tasks.filter((t) => t.status === col.id).length}
                </h3>
                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
                  {tasks
                    .filter((t) => t.status === col.id)
                    .map((t) => (
                      <article
                        key={t.id}
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData('text/x-agentbase-task', t.id)}
                        className="cursor-grab rounded-md border border-line bg-bg p-2"
                      >
                        <div className="flex items-start gap-1.5">
                          <span className="font-mono text-[10px] text-faint">{t.id}</span>
                          <span className="flex-1 text-[12px] font-medium">{t.title}</span>
                        </div>
                        {t.details && <p className="mt-1 line-clamp-3 text-[11px] text-muted">{t.details}</p>}
                        {t.result && <p className="mt-1 rounded bg-ok/10 p-1 text-[11px]">{t.result}</p>}
                        <div className="mt-1.5 flex items-center gap-1 text-[10.5px] text-faint">
                          <span className="flex-1">
                            {t.assignee ? `→ ${name(t.assignee)}` : 'unassigned'} · by {name(t.creator)}
                          </span>
                          {!t.assignee && t.status !== 'done' && (
                            <Button
                              small
                              title="Start a new OpenCode session for this task"
                              onClick={() =>
                                void attempt(
                                  () => invoke('team:spawnForTask', { taskId: t.id, adapterId: 'opencode' }),
                                  'Session started for the task',
                                )
                              }
                            >
                              <Play size={10} /> Spawn
                            </Button>
                          )}
                        </div>
                      </article>
                    ))}
                </div>
              </div>
            ))}
          </section>
          <TeamGraph sessions={sessions} messages={messages} />
        </div>

        {/* Message log */}
        <MessageLog workspaceId={wsId} sessions={sessions} messages={messages} name={name} />
      </div>
      {leadFor && <LeadDialog session={leadFor} onClose={() => setLeadFor(null)} />}
      {newTask && <NewTaskDialog workspaceId={wsId} sessions={sessions} onClose={() => setNewTask(false)} />}
    </div>
  );
}

function MessageLog(p: {
  workspaceId: string;
  sessions: Session[];
  messages: TeamMessage[];
  name: (id: string | null) => string;
}) {
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-line bg-panel" aria-label="Message log">
      <h3 className="mono-label flex items-center gap-1.5 border-b border-line px-3 py-2 text-faint">
        <MessageSquare size={12} /> Messages · {p.messages.length}
      </h3>
      <ol className="selectable min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
        {p.messages.map((m) => (
          <li
            key={m.id}
            className={`rounded-md border p-2 text-[12px] ${m.from === null ? 'border-accent/40 bg-accent/5' : 'border-line bg-bg'}`}
          >
            <div className="mb-0.5 flex items-center gap-1 text-[10.5px] text-faint">
              <span className="font-mono text-fg">{p.name(m.from)}</span> →{' '}
              <span className="font-mono text-fg">{p.name(m.to)}</span>
              <span className="flex-1" />
              {m.depth > 0 && <span title="message chain depth">d{m.depth}</span>}
              <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
              <span
                title={m.readAt ? 'read' : m.deliveredAt ? 'delivered' : 'queued (waiting for the session to be idle)'}
              >
                {m.readAt ? '✓✓' : m.deliveredAt ? '✓' : '…'}
              </span>
            </div>
            <div className="whitespace-pre-wrap">{m.body}</div>
          </li>
        ))}
        {!p.messages.length && (
          <li className="p-3 text-[12px] text-faint">
            No messages yet. Agents use the agentbase MCP tools; you can also write here.
          </li>
        )}
      </ol>
      <form
        className="flex gap-1.5 border-t border-line p-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!to || !text.trim()) return;
          void attempt(async () => {
            await invoke('team:send', { workspaceId: p.workspaceId, to, text });
            setText('');
          });
        }}
      >
        <select className={`${inputCls} w-32`} value={to} onChange={(e) => setTo(e.target.value)} aria-label="Send to">
          <option value="">To…</option>
          {p.sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <input
          className={inputCls}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Message as user"
          aria-label="Message as user"
        />
        <Button type="submit" small variant="primary" disabled={!to || !text.trim()} aria-label="Send as user">
          <Send size={12} />
        </Button>
      </form>
    </section>
  );
}

/** Who talked to whom, with a replayable timeline. */
function TeamGraph({ sessions, messages }: { sessions: Session[]; messages: TeamMessage[] }) {
  const [t, setT] = useState(100);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setT((x) => (x >= 100 ? (setPlaying(false), 100) : x + 2)), 80);
    return () => clearInterval(id);
  }, [playing]);
  const span = messages.length ? [messages[0]!.createdAt, messages[messages.length - 1]!.createdAt] : [0, 0];
  const cutoff = span[0]! + ((span[1]! - span[0]!) * t) / 100;
  const shown = messages.filter((m) => m.createdAt <= cutoff);
  const nodes = [{ id: 'user', label: 'you' }, ...sessions.map((s) => ({ id: s.id, label: s.name }))];
  const W = 520;
  const H = 210;
  const pos = new Map(
    nodes.map((n, i) => {
      const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
      return [n.id, { x: W / 2 + Math.cos(a) * (W / 2 - 70), y: H / 2 + Math.sin(a) * (H / 2 - 28) }];
    }),
  );
  const edges = new Map<string, number>();
  for (const m of shown) {
    const k = `${m.from ?? 'user'}>${m.to}`;
    edges.set(k, (edges.get(k) ?? 0) + 1);
  }
  const last = shown[shown.length - 1];
  return (
    <section className="rounded-lg border border-line bg-panel" aria-label="Communication graph">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <h3 className="mono-label flex-1 text-faint">Who talked to whom</h3>
        <Button
          small
          variant="ghost"
          disabled={!messages.length}
          onClick={() => {
            setT(0);
            setPlaying(true);
          }}
        >
          <Play size={11} /> Replay
        </Button>
        <input
          type="range"
          min={0}
          max={100}
          value={t}
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value));
          }}
          aria-label="Timeline"
          className="w-40"
        />
        <span className="w-16 text-right font-mono text-[10.5px] text-faint">
          {shown.length}/{messages.length}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-[210px] w-full"
        role="img"
        aria-label={`${edges.size} conversation links`}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--faint)" />
          </marker>
        </defs>
        {[...edges].map(([k, n]) => {
          const [a, b] = k.split('>');
          const p1 = pos.get(a!);
          const p2 = pos.get(b!);
          if (!p1 || !p2) return null;
          const hot = last && `${last.from ?? 'user'}>${last.to}` === k;
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const len = Math.hypot(dx, dy) || 1;
          const off = 16; // stop short of the node circle; offset parallel edges
          const nx = (-dy / len) * 4;
          const ny = (dx / len) * 4;
          return (
            <line
              key={k}
              x1={p1.x + (dx / len) * off + nx}
              y1={p1.y + (dy / len) * off + ny}
              x2={p2.x - (dx / len) * off + nx}
              y2={p2.y - (dy / len) * off + ny}
              stroke={hot ? 'var(--accent)' : 'var(--border-strong)'}
              strokeWidth={Math.min(1 + n, 6)}
              markerEnd="url(#arrow)"
            >
              <title>{`${n} message${n === 1 ? '' : 's'}`}</title>
            </line>
          );
        })}
        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          return (
            <g key={n.id}>
              <circle
                cx={p.x}
                cy={p.y}
                r={13}
                fill={n.id === 'user' ? 'var(--accent)' : 'var(--elev)'}
                stroke="var(--border-strong)"
              />
              <text
                x={p.x}
                y={p.y + 27}
                textAnchor="middle"
                fontSize="10.5"
                fill="var(--muted)"
                fontFamily="var(--font-mono)"
              >
                {n.label}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

function LeadDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const [mission, setMission] = useState(session.mission ?? '');
  return (
    <Modal title={`Make ${session.name} the lead`} onClose={onClose} width={560}>
      <div className="space-y-3 px-4 py-3">
        <p className="text-[12px] text-muted">
          The lead gets generated instructions explaining the team tools and this mission (applied when the session
          restarts). It plans the work and delegates tasks with <code>assign_task</code>.
        </p>
        <Field label="Mission">
          <textarea
            className={`${inputCls} h-32`}
            value={mission}
            onChange={(e) => setMission(e.target.value)}
            placeholder="Build the checkout flow: …"
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() =>
              void attempt(async () => {
                await invoke('team:setLead', { sessionId: session.id, mission });
                onClose();
              }, `${session.name} is the lead. Restart it to load the mission.`)
            }
          >
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NewTaskDialog({
  workspaceId,
  sessions,
  onClose,
}: {
  workspaceId: string;
  sessions: Session[];
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [to, setTo] = useState('');
  return (
    <Modal title="New task" onClose={onClose} width={520}>
      <div className="space-y-3 px-4 py-3">
        <Field label="Title">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="Details">
          <textarea className={`${inputCls} h-24`} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
        <Field label="Assign to" hint="Assigned sessions receive the task as a team message when idle.">
          <select className={inputCls} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Unassigned (spawn a session from the card later)</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!title.trim()}
            onClick={() =>
              void attempt(async () => {
                await invoke('team:assign', { workspaceId, to: to || null, title, details });
                onClose();
              })
            }
          >
            Create
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export async function quickMessage(workspaceId: string, s: Session): Promise<void> {
  const text = await promptDialog({ title: `Message ${s.name} as user`, multiline: true });
  if (text?.trim()) await attempt(() => invoke('team:send', { workspaceId, to: s.id, text }), 'Queued');
}
