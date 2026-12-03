import {
  createCheckpoint,
  lastTurnCheckpoint,
  listCheckpoints,
  previewRestore,
  restoreCheckpoint,
} from '../snapshots/service';
import { handle } from './router';

export function registerCheckpointHandlers(): void {
  handle('checkpoint:list', (q) => listCheckpoints(q));
  handle('checkpoint:create', ({ workspaceId, sessionId, label }) =>
    createCheckpoint({
      workspaceId,
      sessionId: sessionId ?? null,
      kind: 'manual',
      label: label || 'Manual checkpoint',
    }),
  );
  handle('checkpoint:previewRestore', ({ checkpointId }) => previewRestore(checkpointId));
  handle('checkpoint:previewUndo', ({ sessionId }) => previewRestore(lastTurnCheckpoint(sessionId).id));
  handle('checkpoint:restore', ({ checkpointId, token }) => restoreCheckpoint(checkpointId, token));
}
