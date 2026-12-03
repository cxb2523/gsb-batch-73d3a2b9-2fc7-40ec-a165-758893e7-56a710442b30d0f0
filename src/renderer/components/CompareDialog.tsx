import { useEffect, useMemo, useState } from 'react';
import { Check, GitCompare, Trash2 } from 'lucide-react';
import type { CompareRun, Workspace } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useProviders } from '@/store/providers';
import { useData } from '@/store/data';
import { attempt, confirmDialog } from '@/store/dialogs';
import { Button, Modal } from './Overlays';
import { DiffView } from './DiffView';
import { StatusDot } from './StatusDot';
import { Field, inputCls } from './ui';

export function CompareDialog({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const [runs, setRuns] = useState<CompareRun[]>([]);
  const [view, setView] = useState<string | null>(null);
  const load = () => void invoke('compare:list', { projectId: workspace.projectId }).then(setRuns);
  useEffect(load, [workspace.projectId]);
  const run = runs.find((r) => r.id === view);
  return (
    <Modal title="Compare models" onClose={onClose} width={run ? 1200 : 720}>
      {run ? (
        <CompareResults run={run} onBack={() => setView(null)} onChanged={load} />
      ) : (
        <div className="space-y-4 px-4 py-3">
          <NewCompare
            workspace={workspace}
            onStarted={(r) => {
              load();
              setView(r.id);
            }}
          />
          {runs.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-semibold">Previous comparisons</div>
              {runs.map((r) => (
                <button
                  key={r.id}
                  onClick={() => setView(r.id)}
                  className="mb-1 flex w-full items-center gap-2 rounded-md border border-line p-2 text-left text-[12px] hover:border-accent"
                >
                  <GitCompare size={13} className="text-accent" />
                  <span className="flex-1 truncate">{r.prompt}</span>
                  <span className="text-faint">
                    {r.entries.length} models · {new Date(r.createdAt).toLocaleString()}
                  </span>
                  {r.appliedEntry && <Check size={13} className="text-ok" />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function NewCompare({ workspace, onStarted }: { workspace: Workspace; onStarted: (r: CompareRun) => void }) {
  const { profiles, models } = useProviders();
  const [prompt, setPrompt] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const options = useMemo(
    () =>
      models
        .filter((m) => m.pinned || m.isFree)
        .slice(0, 200)
        .map((m) => `${m.providerId}::${m.modelId}`),
    [models],
  );
  const label = (k: string) => {
    const [p, m] = k.split('::');
    return `${profiles.find((x) => x.id === p)?.label ?? p} / ${m}`;
  };
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-muted">
        Sends the same prompt to each model in parallel. Each runs as its own OpenCode session in its own git worktree
        (through the gateway, with exactly that model), so results don&apos;t collide. Compare the diffs, then apply one
        to <b>{workspace.name}</b>.
      </p>
      <Field label="Prompt">
        <textarea
          className={`${inputCls} h-24`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Add input validation to the signup form"
        />
      </Field>
      <Field
        label="Models (2–6)"
        hint="Pinned and free models from Settings → Providers. Add any other as provider::model."
      >
        <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-line bg-bg p-1.5">
          {[...new Set([...options, ...picked])].map((k) => (
            <label key={k} className="flex items-center gap-2 text-[12px]">
              <input
                type="checkbox"
                checked={picked.includes(k)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, k] : picked.filter((x) => x !== k))}
              />
              <span className="font-mono">{label(k)}</span>
            </label>
          ))}
          {!options.length && !picked.length && (
            <div className="p-1 text-[11.5px] text-faint">Pin or fetch models in Settings → Providers first.</div>
          )}
        </div>
      </Field>
      <div className="flex gap-2">
        <input
          className={`${inputCls} font-mono`}
          placeholder="openrouter::some/model:free"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
        />
        <Button
          disabled={!/^[^:]+::.+$/.test(custom)}
          onClick={() => {
            setPicked([...picked, custom.trim()]);
            setCustom('');
          }}
        >
          Add
        </Button>
      </div>
      <div className="flex justify-end">
        <Button
          variant="primary"
          disabled={busy || !prompt.trim() || picked.length < 1 || picked.length > 6}
          onClick={async () => {
            setBusy(true);
            const r = await attempt(() =>
              invoke('compare:start', {
                baseWorkspaceId: workspace.id,
                prompt,
                adapterId: 'opencode',
                models: picked.map((k) => {
                  const [providerId, modelId] = k.split('::');
                  return { providerId: providerId!, modelId: modelId! };
                }),
              }),
            );
            setBusy(false);
            if (r) onStarted(r);
          }}
        >
          {busy ? 'Starting…' : `Start ${picked.length || ''} sessions`}
        </Button>
      </div>
    </div>
  );
}

function CompareResults({ run, onBack, onChanged }: { run: CompareRun; onBack: () => void; onChanged: () => void }) {
  const sessions = useData((s) => s.sessions);
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  const refresh = () =>
    Promise.all(
      run.entries.map(
        async (e) =>
          [e.id, await invoke('compare:diff', { entryId: e.id }).catch((x: Error) => `# ${x.message}`)] as const,
      ),
    ).then((pairs) => setDiffs(Object.fromEntries(pairs)));
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.id]);
  return (
    <div className="flex max-h-[80vh] flex-col">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[12px]">
        <Button small variant="ghost" onClick={onBack}>
          ← Back
        </Button>
        <span className="flex-1 truncate text-muted">{run.prompt}</span>
        <Button small onClick={() => void refresh()}>
          Refresh diffs
        </Button>
        <Button
          small
          variant="ghost"
          onClick={async () => {
            if (
              await confirmDialog({
                title: 'Discard this comparison?',
                body: 'Its sessions are stopped and its worktrees removed (a safety checkpoint is taken first; branches are kept).',
                confirmLabel: 'Discard',
                danger: true,
              })
            ) {
              await attempt(() => invoke('compare:discard', { runId: run.id }));
              onChanged();
              onBack();
            }
          }}
        >
          <Trash2 size={12} /> Discard
        </Button>
      </div>
      <div
        className="grid min-h-0 flex-1 gap-2 overflow-auto p-2"
        style={{ gridTemplateColumns: `repeat(${run.entries.length}, minmax(320px, 1fr))` }}
      >
        {run.entries.map((e) => {
          const s = sessions.find((x) => x.id === e.sessionId);
          const d = diffs[e.id] ?? '';
          const files = (d.match(/^diff --git/gm) ?? []).length;
          return (
            <section
              key={e.id}
              className="flex min-h-0 flex-col rounded-lg border border-line"
              aria-label={`Result of ${e.label}`}
            >
              <header className="flex items-center gap-2 border-b border-line px-2 py-1.5">
                {s && <StatusDot status={s.status} />}
                <span className="flex-1 truncate font-mono text-[12px]">{e.label}</span>
                <span className="text-[11px] text-faint">{files} file(s)</span>
                <Button
                  small
                  variant={run.appliedEntry === e.id ? 'default' : 'primary'}
                  disabled={!files}
                  onClick={async () => {
                    if (
                      !(await confirmDialog({
                        title: `Apply ${e.label}'s changes?`,
                        body: 'The diff is applied to the base workspace as uncommitted changes (a safety checkpoint is taken first). Review them in the Git tab.',
                        confirmLabel: 'Apply',
                      }))
                    )
                      return;
                    await attempt(() => invoke('compare:apply', { entryId: e.id }), 'Applied. Review in the Git tab.');
                    onChanged();
                  }}
                >
                  {run.appliedEntry === e.id ? <Check size={12} /> : null}{' '}
                  {run.appliedEntry === e.id ? 'Applied' : 'Pick'}
                </Button>
              </header>
              <div className="min-h-0 flex-1 overflow-auto">
                <DiffView diff={d} />
              </div>
            </section>
          );
        })}
      </div>
      {run.entries.some((e) => !sessions.some((s) => s.id === e.sessionId)) && (
        <p className="px-4 pb-2 text-[11px] text-faint">Some comparison sessions were closed.</p>
      )}
    </div>
  );
}
