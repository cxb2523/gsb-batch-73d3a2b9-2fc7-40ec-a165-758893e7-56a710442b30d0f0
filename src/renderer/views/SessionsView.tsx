import { useMemo, useRef, useState } from 'react';
import { Columns2, Columns3, Columns4, Square, Plus, Maximize2, Minimize2, Cpu } from 'lucide-react';
import { ModelsPanel } from '@/components/models/ModelsPanel';
import { ConflictBanner } from '@/components/ConflictBanner';
import { CheckpointsPanel } from '@/components/session/CheckpointsPanel';
import { CompareDialog } from '@/components/CompareDialog';
import { useQuality } from '@/store/quality';
import { useEffect } from 'react';
import { GitCompare } from 'lucide-react';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { actions } from '@/store/actions';
import { SessionCard } from '@/components/session/SessionCard';
import { NewSessionDialog } from '@/components/session/NewSessionDialog';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { EmptyState } from '@/components/EmptyState';
import { Button } from '@/components/Overlays';
import { modKey } from '@/lib/ipc';

const COL_ICONS = [Square, Columns2, Columns3, Columns4];

export function SessionsView() {
  const wsId = useUi((s) => s.activeWorkspaceId);
  const newOpen = useUi((s) => s.newSessionOpen);
  const setNewOpen = useUi((s) => s.setNewSessionOpen);
  const workspace = useData((s) => s.workspaces.find((w) => w.id === wsId));
  const allSessions = useData((s) => s.sessions);
  const sessions = useMemo(
    () => allSessions.filter((x) => x.workspaceId === wsId).sort((a, b) => a.ordinal - b.ordinal),
    [allSessions, wsId],
  );
  const dragId = useRef<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  useEffect(() => {
    if (wsId) void useQuality.getState().loadWorkspace(wsId);
  }, [wsId]);
  const focused = useUi((s) => s.focusedSessionId);
  const checkpointsId = useUi((s) => s.checkpointsSessionId);
  const checkpointsFor = allSessions.find((s) => s.id === checkpointsId);

  const columns = workspace?.layout.columns ?? 2;
  const focusTarget = focusMode ? (sessions.find((s) => s.id === focused) ?? sessions[0]) : undefined;
  const cols = focusTarget ? 1 : Math.min(columns, Math.max(1, sessions.length));

  const dropOn = (targetId: string) => {
    const from = dragId.current;
    dragId.current = null;
    if (!from || from === targetId || !wsId) return;
    const ids = sessions.map((s) => s.id).filter((id) => id !== from);
    ids.splice(ids.indexOf(targetId), 0, from);
    void actions.reorder(wsId, ids);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        right={
          workspace && (
            <div className="flex items-center gap-0.5">
              {COL_ICONS.map((Icon, i) => (
                <button
                  key={i}
                  aria-label={`${i + 1} column${i ? 's' : ''}`}
                  aria-pressed={columns === i + 1}
                  title={`${i + 1} column${i ? 's' : ''}`}
                  onClick={() => void actions.setColumns(workspace, i + 1)}
                  className={`rounded p-1 ${columns === i + 1 ? 'bg-elev text-fg' : 'text-faint hover:text-fg'}`}
                >
                  <Icon size={13} />
                </button>
              ))}
              <button
                className={`ml-1 rounded p-1 ${focusMode ? 'bg-elev text-fg' : 'text-faint hover:text-fg'}`}
                onClick={() => setFocusMode(!focusMode)}
                aria-pressed={focusMode}
                aria-label="Focus mode"
                title="Focus mode: show only the focused session"
              >
                {focusMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              <Button
                small
                className="ml-2"
                onClick={() => setModelsOpen(true)}
                title="Models, fallback chain and gateway mode"
              >
                <Cpu size={12} /> {workspace.modelMode === 'gateway' ? 'Gateway' : 'Direct'}
              </Button>
              <Button
                small
                className="ml-1"
                onClick={() => setCompareOpen(true)}
                title="Send one prompt to several models and compare"
              >
                <GitCompare size={12} /> Compare
              </Button>
              <Button
                small
                variant="primary"
                className="ml-2"
                onClick={() => setNewOpen(true)}
                title={`New session (${modKey}+Shift+N)`}
              >
                <Plus size={12} /> New session
              </Button>
            </div>
          )
        }
      />
      <ConflictBanner />
      {!workspace ? (
        <EmptyState
          title="No workspace selected"
          body="Add a project folder, then pick a workspace in the Projects sidebar."
          action={
            <Button variant="primary" onClick={() => void actions.addProject()}>
              Add project folder
            </Button>
          }
        />
      ) : sessions.length === 0 ? (
        <EmptyState
          title="No sessions in this workspace"
          body="A session is a real terminal running an agent CLI in this project."
          action={
            <Button variant="primary" onClick={() => setNewOpen(true)}>
              <Plus size={12} /> New session
            </Button>
          }
        />
      ) : (
        <div
          className="grid min-h-0 flex-1 auto-rows-[minmax(280px,1fr)] gap-2.5 overflow-y-auto px-3 pb-3"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {sessions.map((s, i) => (
            <div
              key={s.id}
              className={`contents ${focusTarget && focusTarget.id !== s.id ? '[&>section]:hidden' : ''}`}
            >
              <SessionCard session={s} index={i} onDragStart={(id) => (dragId.current = id)} onDropOn={dropOn} />
            </div>
          ))}
        </div>
      )}
      {checkpointsFor && (
        <CheckpointsPanel session={checkpointsFor} onClose={() => useUi.getState().setCheckpointsSessionId(null)} />
      )}
      {compareOpen && workspace && <CompareDialog workspace={workspace} onClose={() => setCompareOpen(false)} />}
      {modelsOpen && workspace && <ModelsPanel workspace={workspace} onClose={() => setModelsOpen(false)} />}
      {newOpen && workspace && <NewSessionDialog workspaceId={workspace.id} onClose={() => setNewOpen(false)} />}
    </div>
  );
}
