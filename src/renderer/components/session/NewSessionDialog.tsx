import { useEffect, useState } from 'react';
import { CheckCircle2, Download, LogIn, RefreshCw, TerminalSquare } from 'lucide-react';
import type { AdapterInfo, ClaudeAuthInfo } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { attempt, confirmDialog, toast } from '@/store/dialogs';
import { Button, Modal } from '../Overlays';

/** Split a command line into arguments (quotes supported). Never passed to a shell. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

export function NewSessionDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const [adapters, setAdapters] = useState<AdapterInfo[] | null>(null);
  const [adapterId, setAdapterId] = useState('opencode');
  const [task, setTask] = useState('');
  const [commandLine, setCommandLine] = useState('');
  const [busy, setBusy] = useState(false);

  const load = (refresh = false) =>
    void invoke('adapters:list', { refresh })
      .then(setAdapters)
      .catch(() => setAdapters([]));
  useEffect(() => load(), []);

  const selected = adapters?.find((a) => a.id === adapterId);
  const [claudeAuth, setClaudeAuth] = useState<ClaudeAuthInfo | null>(null);
  const checkClaude = () => {
    setClaudeAuth(null);
    void invoke('claude:authStatus')
      .then(setClaudeAuth)
      .catch((e: Error) => setClaudeAuth({ installed: true, loggedIn: false, error: e.message }));
  };
  useEffect(() => {
    if (adapterId === 'claude' && selected?.installed) checkClaude();
  }, [adapterId, selected?.installed]);

  async function claudeSignIn() {
    const s = await attempt(() => invoke('claude:auth', { action: 'login', workspaceId }));
    if (s) {
      toast('Finish signing in in the terminal and your browser, then start a Claude Code session.', 'info', 6000);
      onClose();
    }
  }

  async function install(a: AdapterInfo) {
    if (!a.install) return;
    const ok = await confirmDialog({
      title: `Install ${a.label}?`,
      body: (
        <div className="space-y-2">
          <p>{a.install.description}</p>
          <p>This command will run in a visible terminal card:</p>
          <pre className="rounded bg-bg p-2 font-mono text-[12px] text-fg">{a.install.display}</pre>
        </div>
      ),
      confirmLabel: 'Run installer',
    });
    if (!ok) return;
    const s = await attempt(() => invoke('adapters:install', { id: a.id, workspaceId }));
    if (s) {
      toast('Installer started. Re-check once it finishes.', 'info');
      onClose();
    }
  }

  async function create() {
    setBusy(true);
    const args = adapterId === 'custom' ? splitArgs(commandLine) : [];
    const [command, ...rest] = args;
    if (adapterId === 'custom' && !command) {
      toast('Enter a command to run', 'warn');
      setBusy(false);
      return;
    }
    const s = await attempt(() =>
      invoke('sessions:create', {
        workspaceId,
        adapterId,
        taskTitle: task.trim(),
        ...(adapterId === 'custom' ? { command, args: rest } : {}),
        start: true,
      }),
    );
    setBusy(false);
    if (s) onClose();
  }

  return (
    <Modal title="New session" onClose={onClose} width={540}>
      <form
        className="space-y-3 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <fieldset>
          <legend className="mb-1.5 text-[12px] text-muted">Agent</legend>
          <div className="grid grid-cols-2 gap-2">
            {(adapters ?? []).map((a) => (
              <label
                key={a.id}
                className={`flex cursor-pointer items-start gap-2 rounded-md border p-2 ${
                  adapterId === a.id ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'
                }`}
              >
                <input
                  type="radio"
                  name="adapter"
                  className="mt-0.5"
                  checked={adapterId === a.id}
                  onChange={() => setAdapterId(a.id)}
                />
                <span className="min-w-0">
                  <span className="block text-[12.5px] font-medium">{a.label}</span>
                  <span className={`block text-[11px] ${a.installed ? 'text-faint' : 'text-warn'}`}>
                    {a.id === 'custom'
                      ? 'Any program, no shell'
                      : a.id === 'claude' && a.installed
                        ? `v${a.version ?? '?'} · your Claude account`
                        : a.installed
                          ? `v${a.version ?? '?'}`
                          : 'Not installed'}
                    {a.id === 'opencode' && a.major && a.major >= 2 ? ' · V2 (experimental)' : ''}
                  </span>
                </span>
              </label>
            ))}
          </div>
          {adapters === null && <div className="text-[12px] text-faint">Detecting installed agents…</div>}
        </fieldset>

        {selected && !selected.installed && (
          <div className="flex items-center gap-2 rounded-md border border-warn/40 bg-warn/10 p-2 text-[12px]">
            <span className="flex-1">
              {selected.label} was not found on your PATH.
              {selected.install && (
                <>
                  {' '}
                  AgentBase can install it for you with <code className="font-mono">{selected.install.display}</code>.
                </>
              )}
            </span>
            {selected.install && (
              <Button type="button" small onClick={() => void install(selected)}>
                <Download size={12} /> Install…
              </Button>
            )}
            <Button type="button" small variant="ghost" onClick={() => load(true)} aria-label="Re-check">
              <RefreshCw size={12} />
            </Button>
          </div>
        )}

        {adapterId === 'claude' && selected?.installed && (
          <div className="rounded-md border border-line bg-panel-2/60 p-2.5 text-[12px]">
            {!claudeAuth ? (
              <span className="text-faint">Checking your Claude sign-in…</span>
            ) : claudeAuth.loggedIn ? (
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="shrink-0 text-ok" />
                <span className="flex-1">
                  {claudeAuth.method === 'claude.ai' ? 'Signed in with your Claude account' : 'Signed in'}
                  {claudeAuth.email ? ` as ${claudeAuth.email}` : ''}
                  {claudeAuth.plan ? ` · ${claudeAuth.plan.replace(/_/g, ' ')}` : ''}
                  {claudeAuth.method && claudeAuth.method !== 'claude.ai' ? ` (${claudeAuth.method})` : ''}
                </span>
                <Button type="button" small variant="ghost" onClick={checkClaude} aria-label="Re-check sign-in">
                  <RefreshCw size={12} />
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="flex-1 text-muted">
                  Not signed in. Sign in with your Claude account; Claude Code handles the sign-in in your browser and
                  keeps its own credentials. AgentBase never sees them.
                </span>
                <Button type="button" small onClick={() => void claudeSignIn()}>
                  <LogIn size={12} /> Sign in…
                </Button>
                <Button type="button" small variant="ghost" onClick={checkClaude} aria-label="Re-check sign-in">
                  <RefreshCw size={12} />
                </Button>
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-faint">
              Runs the official Claude Code in a terminal card with your own account. API-key variables are removed for
              these sessions so your subscription is used.
            </div>
          </div>
        )}

        {adapterId === 'custom' && (
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted">
              Command (arguments are passed as an array, never through a shell)
            </span>
            <span className="flex items-center gap-2 rounded-md border border-line bg-bg px-2 py-1.5 focus-within:border-accent">
              <TerminalSquare size={13} className="text-faint" />
              <input
                value={commandLine}
                onChange={(e) => setCommandLine(e.target.value)}
                placeholder="e.g. aider --model ollama/qwen2.5-coder"
                className="w-full bg-transparent font-mono text-[12px] outline-none"
              />
            </span>
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-[12px] text-muted">Task title (optional)</span>
          <input
            autoFocus
            value={task}
            onChange={(e) => setTask(e.target.value)}
            maxLength={200}
            placeholder="What should this session work on?"
            className="w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] outline-none focus:border-accent"
          />
        </label>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !selected || (!selected.installed && adapterId !== 'custom')}
          >
            Start session
          </Button>
        </div>
      </form>
    </Modal>
  );
}
