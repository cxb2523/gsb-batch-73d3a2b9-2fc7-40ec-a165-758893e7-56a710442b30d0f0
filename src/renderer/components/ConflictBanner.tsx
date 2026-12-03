import { AlertTriangle } from 'lucide-react';
import { useConflicts, workspaceRoot } from '@/store/conflicts';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { invoke } from '@/lib/ipc';
import { attempt, confirmDialog, openMenu, toast } from '@/store/dialogs';
import { Button } from './Overlays';

export function ConflictBanner() {
  const wsId = useUi((s) => s.activeWorkspaceId);
  const conflicts = useConflicts((s) => s.conflicts);
  const sessions = useData((s) => s.sessions);
  useData((s) => s.workspaces); // re-render when roots change
  const root = workspaceRoot(wsId);
  const open = conflicts.filter((c) => !c.resolvedAt && c.root === root);
  if (!open.length) return null;
  const name = (id: string) => sessions.find((s) => s.id === id)?.name ?? 'closed session';

  return (
    <div role="alert" className="shrink-0 space-y-1 border-b border-warn/40 bg-warn/10 px-3 py-2">
      {open.slice(0, 4).map((c) => (
        <div key={c.id} className="flex items-center gap-2 text-[12px]">
          <AlertTriangle size={14} className="shrink-0 text-warn" />
          <span className="min-w-0 flex-1 truncate">
            <code className="font-mono">{c.path}</code> {c.kind === 'claim' ? 'is claimed by' : 'was changed by'}{' '}
            {c.sessionIds.map(name).join(' and ')}
          </span>
          <Button
            small
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              openMenu(
                r.left,
                r.bottom + 4,
                c.sessionIds
                  .filter((id) => sessions.some((s) => s.id === id && !['exited', 'error'].includes(s.status)))
                  .map((id) => ({
                    label: `Pause ${name(id)}`,
                    onClick: () =>
                      void attempt(async () => {
                        const r2 = await invoke('sessions:pause', { id });
                        toast(
                          r2.mode === 'suspended'
                            ? `${name(id)} is paused. Resume it from its card menu.`
                            : `${name(id)} was interrupted (Ctrl+C); Windows cannot suspend console processes.`,
                          'info',
                        );
                      }),
                  })),
              );
            }}
          >
            Pause one…
          </Button>
          <Button
            small
            onClick={() => {
              useUi.getState().setGitFocusPath(c.path);
              useUi.getState().setView('git');
            }}
          >
            View diff
          </Button>
          <Button
            small
            onClick={async () => {
              const target = c.sessionIds[c.sessionIds.length - 1]!;
              const others = c.sessionIds
                .filter((x) => x !== target)
                .map(name)
                .join(', ');
              const text = `Another agent session (${others}) also changed ${c.path}. Please review the current file, reconcile both sets of changes without losing either, and tell me what you merged.`;
              const ok = await confirmDialog({
                title: `Ask ${name(target)} to merge?`,
                body: (
                  <>
                    This message is typed into {name(target)}&apos;s terminal:
                    <pre className="mt-2 whitespace-pre-wrap rounded bg-bg p-2 text-[11.5px] text-fg">{text}</pre>
                  </>
                ),
                confirmLabel: 'Send',
              });
              if (!ok) return;
              await attempt(() => invoke('sessions:send', { id: target, text }));
            }}
          >
            Merge…
          </Button>
          <Button small variant="ghost" onClick={() => void attempt(() => invoke('claims:resolve', { id: c.id }))}>
            Dismiss
          </Button>
        </div>
      ))}
    </div>
  );
}
