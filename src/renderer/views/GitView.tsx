import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, GitBranch, GitPullRequest, Minus, Plus, RefreshCw, Undo2 } from 'lucide-react';
import type { GitBranch as Branch, GitFile, GitStatus } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useConflicts } from '@/store/conflicts';
import { attempt, confirmDialog, promptDialog, toast } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { EmptyState } from '@/components/EmptyState';
import { Button } from '@/components/Overlays';
import { DiffView } from '@/components/DiffView';
import { SessionChips } from '@/components/SessionChips';
import { inputCls } from '@/components/ui';
import { confirmPreview } from '@/components/ConfirmPreview';

const GROUPS: { id: GitFile['group']; label: string }[] = [
  { id: 'conflicted', label: 'Merge conflicts' },
  { id: 'staged', label: 'Staged' },
  { id: 'unstaged', label: 'Changes' },
  { id: 'untracked', label: 'Untracked' },
];

export function GitView() {
  const wsId = useUi((s) => s.activeWorkspaceId);
  const gitFocus = useUi((s) => s.gitFocusPath);
  const claimsVersion = useConflicts((s) => s.version);
  const [st, setSt] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [sel, setSel] = useState<{ path: string; staged: boolean } | null>(null);
  const [diff, setDiff] = useState('');
  const [msg, setMsg] = useState('');
  const [mode, setMode] = useState<'line-by-line' | 'side-by-side'>('line-by-line');

  const refresh = useCallback(async () => {
    if (!wsId) return;
    const [s, b] = await Promise.all([
      invoke('git:status', { workspaceId: wsId }),
      invoke('git:branches', { workspaceId: wsId }).catch(() => []),
    ]);
    setSt(s);
    setBranches(b);
  }, [wsId]);

  useEffect(() => {
    void attempt(refresh);
    const t = setInterval(() => void refresh().catch(() => undefined), 4000);
    return () => clearInterval(t);
  }, [refresh, claimsVersion]);

  useEffect(() => {
    if (gitFocus) setSel({ path: gitFocus, staged: false });
  }, [gitFocus]);

  useEffect(() => {
    if (!wsId || !sel) return setDiff('');
    void invoke('git:diff', { workspaceId: wsId, path: sel.path, staged: sel.staged })
      .then(setDiff)
      .catch((e: Error) => setDiff(`Could not load diff: ${e.message}`));
  }, [wsId, sel, st]);

  const grouped = useMemo(() => {
    const m = new Map<GitFile['group'], GitFile[]>();
    for (const f of st?.files ?? []) m.set(f.group, [...(m.get(f.group) ?? []), f]);
    return m;
  }, [st]);

  if (!wsId)
    return (
      <Shell>
        <EmptyState title="Select a workspace" />
      </Shell>
    );
  if (st && !st.isRepo)
    return (
      <Shell>
        <EmptyState
          title="Not a git repository"
          body={`${st.root} is not inside a git repository. Run “git init” there to use the Git panel, checkpoints and worktrees.`}
        />
      </Shell>
    );

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    await attempt(fn, ok);
    await refresh().catch(() => undefined);
  };
  const stagedCount = grouped.get('staged')?.length ?? 0;

  return (
    <Shell
      right={
        <div className="flex items-center gap-1.5 text-[11.5px]">
          <GitBranch size={13} className="text-faint" />
          <select
            className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-[11.5px]"
            value={st?.branch ?? ''}
            aria-label="Switch branch"
            onChange={(e) =>
              void act(
                () => invoke('git:checkout', { workspaceId: wsId, branch: e.target.value }),
                `Switched to ${e.target.value}`,
              )
            }
          >
            {branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
            {st?.branch && !branches.some((b) => b.name === st.branch) && (
              <option value={st.branch}>{st.branch}</option>
            )}
          </select>
          {st?.tracking && (
            <span className="flex items-center gap-1 font-mono text-faint" title={`Tracking ${st.tracking}`}>
              <ArrowUp size={11} />
              {st.ahead}
              <ArrowDown size={11} />
              {st.behind}
            </span>
          )}
          <Button
            small
            variant="ghost"
            onClick={async () => {
              const name = await promptDialog({ title: 'New branch', placeholder: 'feature/my-change' });
              if (name?.trim())
                await act(
                  () => invoke('git:createBranch', { workspaceId: wsId, name: name.trim(), checkout: true }),
                  `Created ${name}`,
                );
            }}
          >
            <Plus size={12} /> Branch
          </Button>
          <Button
            small
            variant="ghost"
            onClick={async () => {
              const title = await promptDialog({
                title: 'Create pull request (GitHub CLI)',
                label: 'Title',
                placeholder: 'Describe the change',
              });
              if (!title?.trim()) return;
              const ok = await confirmDialog({
                title: 'Push and open a pull request?',
                body: (
                  <>
                    This pushes branch <code>{st?.branch}</code> to <code>origin</code> and runs{' '}
                    <code>gh pr create</code>. Both are visible to everyone with access to the repository.
                  </>
                ),
                confirmLabel: 'Push and create PR',
              });
              if (!ok) return;
              const url = await attempt(() =>
                invoke('git:createPr', { workspaceId: wsId, title: title.trim(), body: 'Created from AgentBase.' }),
              );
              if (url) toast(`Pull request: ${url}`, 'success', 12_000);
            }}
          >
            <GitPullRequest size={12} /> PR
          </Button>
          <button
            className="rounded p-1 text-faint hover:text-fg"
            aria-label="Refresh"
            onClick={() => void act(refresh)}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      }
    >
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[380px] shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {GROUPS.map(({ id, label }) => {
              const files = grouped.get(id) ?? [];
              if (!files.length) return null;
              return (
                <div key={id} className="mb-2">
                  <div className="flex items-center gap-2 px-1.5 py-1">
                    <span className="mono-label flex-1 text-faint">
                      {label} · {files.length}
                    </span>
                    {id === 'staged' ? (
                      <button
                        className="text-[11px] text-muted hover:text-fg"
                        onClick={() =>
                          void act(() => invoke('git:unstage', { workspaceId: wsId, paths: files.map((f) => f.path) }))
                        }
                      >
                        Unstage all
                      </button>
                    ) : id !== 'conflicted' ? (
                      <button
                        className="text-[11px] text-muted hover:text-fg"
                        onClick={() =>
                          void act(() => invoke('git:stage', { workspaceId: wsId, paths: files.map((f) => f.path) }))
                        }
                      >
                        Stage all
                      </button>
                    ) : null}
                  </div>
                  {files.map((f) => {
                    const staged = id === 'staged';
                    const active = sel?.path === f.path && sel.staged === staged;
                    return (
                      <div
                        key={`${id}:${f.path}`}
                        className={`group flex items-center gap-1.5 rounded px-1.5 py-1 text-[12px] ${active ? 'bg-elev' : 'hover:bg-elev'}`}
                      >
                        <button
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          onClick={() => setSel({ path: f.path, staged })}
                        >
                          <span
                            className={`w-3 font-mono text-[11px] ${id === 'untracked' ? 'text-ok' : id === 'conflicted' ? 'text-err' : 'text-warn'}`}
                          >
                            {id === 'untracked' ? 'U' : staged ? f.index : f.workingDir}
                          </span>
                          <span className="truncate font-mono text-[11.5px]" title={f.path}>
                            {f.path}
                          </span>
                        </button>
                        <SessionChips ids={f.sessionIds} max={2} />
                        {staged ? (
                          <IconBtn
                            label="Unstage"
                            onClick={() =>
                              void act(() => invoke('git:unstage', { workspaceId: wsId, paths: [f.path] }))
                            }
                          >
                            <Minus size={12} />
                          </IconBtn>
                        ) : (
                          <>
                            <IconBtn
                              label="Discard changes"
                              danger
                              onClick={async () => {
                                const p = await attempt(() =>
                                  invoke('git:discardPreview', { workspaceId: wsId, paths: [f.path] }),
                                );
                                if (p && (await confirmPreview(p, 'Discard')))
                                  await act(
                                    () => invoke('git:discard', { workspaceId: wsId, paths: [f.path], token: p.token }),
                                    'Changes discarded',
                                  );
                              }}
                            >
                              <Undo2 size={12} />
                            </IconBtn>
                            <IconBtn
                              label="Stage"
                              onClick={() =>
                                void act(() => invoke('git:stage', { workspaceId: wsId, paths: [f.path] }))
                              }
                            >
                              <Plus size={12} />
                            </IconBtn>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {st && !st.files.length && (
              <div className="p-4 text-center text-[12px] text-faint">Working tree clean.</div>
            )}
          </div>
          <form
            className="border-t border-line p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!msg.trim()) return;
              void act(async () => {
                const sha = await invoke('git:commit', { workspaceId: wsId, message: msg });
                setMsg('');
                toast(`Committed ${sha.slice(0, 8)}`, 'success');
              });
            }}
          >
            <textarea
              className={`${inputCls} h-16 resize-none`}
              placeholder={stagedCount ? `Commit message (${stagedCount} staged)` : 'Stage files to commit'}
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit();
              }}
              aria-label="Commit message"
            />
            <Button
              type="submit"
              variant="primary"
              small
              className="mt-1.5 w-full"
              disabled={!stagedCount || !msg.trim()}
            >
              Commit
            </Button>
          </form>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          {sel && (
            <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px]">
              <span className="flex-1 truncate font-mono">
                {sel.path} {sel.staged && <span className="text-faint">(staged)</span>}
              </span>
              <select
                className="rounded border border-line bg-bg px-1 py-0.5 text-[11.5px]"
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
                aria-label="Diff layout"
              >
                <option value="line-by-line">Unified</option>
                <option value="side-by-side">Side by side</option>
              </select>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto">
            {sel ? <DiffView diff={diff} mode={mode} /> : <EmptyState title="Select a file to see its diff" />}
          </div>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader right={right} />
      {children}
    </div>
  );
}

function IconBtn(p: { label: string; danger?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={p.label}
      title={p.label}
      onClick={p.onClick}
      className={`rounded p-0.5 text-faint opacity-60 group-hover:opacity-100 ${p.danger ? 'hover:text-err' : 'hover:text-fg'}`}
    >
      {p.children}
    </button>
  );
}
