import { useEffect, useState } from 'react';
import { Camera, History, RotateCcw, ShieldCheck, User } from 'lucide-react';
import type { Checkpoint, Session } from '@shared/types';
import { invoke, on } from '@/lib/ipc';
import { attempt, toast } from '@/store/dialogs';
import { Button, Modal } from '../Overlays';
import { confirmPreview } from '../ConfirmPreview';

const KIND_ICON = { turn: History, manual: User, safety: ShieldCheck } as const;
const KIND_LABEL = { turn: 'before agent turn', manual: 'manual', safety: 'safety' } as const;

export async function restoreWithPreview(
  load: () => Promise<{ checkpointId: string } & Parameters<typeof confirmPreview>[0]>,
) {
  const p = await attempt(load);
  if (!p) return;
  if (!p.items.length) {
    toast(p.summary, 'info');
    return;
  }
  if (!(await confirmPreview(p, 'Restore'))) return;
  const r = await attempt(() => invoke('checkpoint:restore', { checkpointId: p.checkpointId, token: p.token }));
  if (r)
    toast(
      `Restored ${r.written} file(s)${r.deleted.length ? `, removed ${r.deleted.length}` : ''}. A safety checkpoint of the previous state was saved.`,
      'success',
      8000,
    );
}

export function undoLastTurn(s: Session): Promise<void> {
  return restoreWithPreview(() => invoke('checkpoint:previewUndo', { sessionId: s.id }));
}

export function CheckpointsPanel({ session, onClose }: { session: Session; onClose: () => void }) {
  const [list, setList] = useState<Checkpoint[] | null>(null);
  const load = () => void invoke('checkpoint:list', { sessionId: session.id }).then(setList);
  useEffect(() => {
    load();
    const off1 = on('checkpoint:created', load);
    const off2 = on('checkpoint:restored', load);
    return () => {
      off1();
      off2();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  return (
    <Modal title={`Checkpoints · ${session.name}`} onClose={onClose} width={640}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[12px] text-muted">
        <span className="flex-1">
          A checkpoint is taken automatically right before each agent turn (when you press Enter) and before anything
          destructive. Restoring always shows a preview and saves the current state first.
        </span>
        <Button
          small
          onClick={() =>
            void attempt(async () => {
              const c = await invoke('checkpoint:create', { workspaceId: session.workspaceId, sessionId: session.id });
              toast(c ? 'Checkpoint saved' : 'Nothing changed since the last checkpoint', 'success');
              load();
            })
          }
        >
          <Camera size={12} /> Checkpoint now
        </Button>
      </div>
      <ol className="max-h-[60vh] overflow-y-auto px-2 py-2" aria-label="Checkpoint timeline">
        {list?.length === 0 && (
          <li className="p-4 text-center text-[12px] text-faint">
            No checkpoints yet. One is taken before the next agent turn.
          </li>
        )}
        {list?.map((c, i) => {
          const Icon = KIND_ICON[c.kind];
          return (
            <li key={c.id} className="group relative flex items-start gap-3 rounded-md px-2 py-2 hover:bg-elev">
              <div className="flex flex-col items-center">
                <Icon
                  size={14}
                  className={c.kind === 'safety' ? 'text-ok' : c.kind === 'manual' ? 'text-accent' : 'text-muted'}
                />
                {i < list.length - 1 && <span className="mt-1 h-6 w-px bg-line" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px]">{c.label}</div>
                <div className="text-[11px] text-faint">
                  {new Date(c.createdAt).toLocaleString()} · {KIND_LABEL[c.kind]}
                  {c.files > 0 && (
                    <>
                      {' '}
                      · {c.files} file{c.files === 1 ? '' : 's'} changed since previous{' '}
                      <span className="text-ok">+{c.insertions}</span> <span className="text-err">−{c.deletions}</span>
                    </>
                  )}
                </div>
              </div>
              <Button
                small
                onClick={() =>
                  void restoreWithPreview(() => invoke('checkpoint:previewRestore', { checkpointId: c.id }))
                }
              >
                <RotateCcw size={12} /> Restore to here…
              </Button>
            </li>
          );
        })}
      </ol>
      <div className="flex justify-between border-t border-line px-4 py-3">
        <Button onClick={() => void undoLastTurn(session)}>
          <RotateCcw size={12} /> Undo last agent turn…
        </Button>
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
