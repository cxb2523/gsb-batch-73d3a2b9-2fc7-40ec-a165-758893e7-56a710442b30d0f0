import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, Folder, RefreshCw } from 'lucide-react';
import type { FileNode } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { useConflicts } from '@/store/conflicts';
import { attempt, openMenu, toast } from '@/store/dialogs';
import { terminalHandles } from '@/lib/terminalBus';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { EmptyState } from '@/components/EmptyState';
import { SessionChips } from '@/components/SessionChips';

/** Paste a path into the focused session's terminal (no Enter). */
export function referenceInSession(rel: string): void {
  const id = useUi.getState().focusedSessionId;
  const s = useData.getState().sessions.find((x) => x.id === id);
  if (!s || s.status === 'exited' || s.status === 'error') {
    toast('Focus a running session first (click its card).', 'warn');
    return;
  }
  const text = /\s/.test(rel) ? `"${rel}"` : rel;
  void attempt(() => invoke('pty:write', { id: s.id, data: `${text} ` }));
  terminalHandles.get(s.id)?.focus();
  toast(`Referenced ${rel} in ${s.name}`, 'info', 2500);
}

export function FilesView() {
  const wsId = useUi((s) => s.activeWorkspaceId);
  const [showIgnored, setShowIgnored] = useState(false);
  const [nonce, setNonce] = useState(0);
  const version = useConflicts((s) => s.version);
  if (!wsId)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspaceHeader />
        <EmptyState title="Select a workspace" />
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        right={
          <div className="flex items-center gap-2 text-[11.5px] text-muted">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} /> show
              ignored
            </label>
            <button aria-label="Refresh" className="rounded p-1 hover:text-fg" onClick={() => setNonce(nonce + 1)}>
              <RefreshCw size={13} />
            </button>
          </div>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-[12px]" role="tree" aria-label="Files">
        <Dir
          key={`${wsId}:${nonce}:${showIgnored}:${version}`}
          wsId={wsId}
          rel=""
          depth={0}
          showIgnored={showIgnored}
        />
      </div>
    </div>
  );
}

function Dir({ wsId, rel, depth, showIgnored }: { wsId: string; rel: string; depth: number; showIgnored: boolean }) {
  const [items, setItems] = useState<FileNode[] | null>(null);
  const load = useCallback(
    () =>
      void invoke('fs:list', { workspaceId: wsId, rel, showIgnored })
        .then(setItems)
        .catch((e: Error) => toast(e.message, 'error')),
    [wsId, rel, showIgnored],
  );
  useEffect(load, [load]);
  if (!items) return <div className="pl-4 text-faint">…</div>;
  return (
    <>
      {items.map((n) => (
        <Node key={n.rel} n={n} wsId={wsId} depth={depth} showIgnored={showIgnored} />
      ))}
      {depth === 0 && items.length === 0 && <div className="p-2 text-faint">Empty folder.</div>}
    </>
  );
}

function Node({ n, wsId, depth, showIgnored }: { n: FileNode; wsId: string; depth: number; showIgnored: boolean }) {
  const [open, setOpen] = useState(false);
  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      ...(n.dir
        ? []
        : [
            {
              label: 'Open in system editor',
              onClick: () => void attempt(() => invoke('fs:open', { workspaceId: wsId, rel: n.rel })),
            },
          ]),
      { label: 'Reference in focused session', onClick: () => referenceInSession(n.rel) },
      {
        label: 'Reveal in file manager',
        onClick: () => void attempt(() => invoke('fs:reveal', { workspaceId: wsId, rel: n.rel })),
      },
      ...(n.dir
        ? []
        : [
            {
              label: 'Show changes in Git',
              onClick: () => {
                useUi.getState().setGitFocusPath(n.rel);
                useUi.getState().setView('git');
              },
            },
          ]),
    ]);
  };
  return (
    <div role="treeitem" aria-expanded={n.dir ? open : undefined}>
      <button
        className={`flex w-full items-center gap-1 rounded py-0.5 pr-2 text-left hover:bg-elev ${n.ignored ? 'opacity-50' : ''}`}
        style={{ paddingLeft: 4 + depth * 14 }}
        onClick={() =>
          n.dir ? setOpen(!open) : void attempt(() => invoke('fs:open', { workspaceId: wsId, rel: n.rel }))
        }
        onContextMenu={menu}
        title={n.dir ? n.rel : `${n.rel}: click to open, right-click for more`}
      >
        {n.dir ? (
          open ? (
            <ChevronDown size={12} className="text-faint" />
          ) : (
            <ChevronRight size={12} className="text-faint" />
          )
        ) : (
          <span className="w-3" />
        )}
        {n.dir ? <Folder size={12} className="text-accent" /> : <File size={12} className="text-faint" />}
        <span className="flex-1 truncate">{n.name}</span>
        <SessionChips ids={n.sessionIds} max={2} />
      </button>
      {n.dir && open && <Dir wsId={wsId} rel={n.rel} depth={depth + 1} showIgnored={showIgnored} />}
    </div>
  );
}
