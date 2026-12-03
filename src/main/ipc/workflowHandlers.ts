// IPC for smart routing, the quality gate and compare mode.
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { Providers } from '../providers/profiles';
import * as Q from '../quality/gate';
import * as C from '../compare/compare';
import { sessionEvents } from '../services/sessions';
import { emit, handle } from './router';

export function registerWorkflowHandlers(): void {
  handle('routing:get', ({ workspaceId }) => new Providers(getDb()).rules(workspaceId));
  handle('routing:set', ({ workspaceId, rules }) => {
    new Providers(getDb()).setRules(workspaceId, rules);
    emit('data:changed', { reason: 'routing' });
  });

  handle('quality:getConfig', ({ projectId }) => new Repos(getDb()).getQualityGate(projectId));
  handle('quality:setConfig', ({ projectId, steps }) => new Repos(getDb()).setQualityGate(projectId, steps));
  handle('quality:run', ({ sessionId }) => Q.runGate(sessionId, 'manual'));
  handle('quality:latest', ({ workspaceId }) => Q.latestRuns(workspaceId));
  handle('quality:report', ({ runId }) => {
    const row = getDb().prepare('SELECT session_id FROM quality_runs WHERE id = ?').get(runId) as
      { session_id: string } | undefined;
    const run = row && Q.latestRun(row.session_id);
    return run ? Q.failureReport(run) : '';
  });

  handle('compare:start', (opts) => C.startCompare(opts));
  handle('compare:list', ({ projectId }) => C.listRuns(projectId));
  handle('compare:diff', ({ entryId }) => C.entryDiff(entryId));
  handle('compare:apply', ({ entryId }) => C.applyEntry(entryId));
  handle('compare:discard', ({ runId }) => C.discardRun(runId));
}

// Run the gate automatically when a session goes idle after changing files.
sessionEvents.on('status', (id, status) => {
  if (status === 'idle') setTimeout(() => Q.onSessionIdle(id), 500);
});
