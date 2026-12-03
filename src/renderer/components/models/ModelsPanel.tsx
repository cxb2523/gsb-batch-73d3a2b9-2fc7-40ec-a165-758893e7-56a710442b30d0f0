import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Info, Plus, X } from 'lucide-react';
import type { ChainEntry, Workspace } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useProviders } from '@/store/providers';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { attempt, toast } from '@/store/dialogs';
import { Button, Modal } from '../Overlays';
import { Badge, Field, inputCls, Meter } from '../ui';
import { RoutingEditor } from './RoutingEditor';

export function ModelsPanel({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { profiles, models, status, load } = useProviders();
  const project = useData((s) => s.projects.find((p) => p.id === workspace.projectId));
  const [chain, setChain] = useState<ChainEntry[] | null>(null);
  const [addProvider, setAddProvider] = useState('');
  const [addModel, setAddModel] = useState('');

  useEffect(() => {
    void load();
    void invoke('chain:get', { workspaceId: workspace.id }).then(setChain);
  }, [load, workspace.id]);

  const providerModels = useMemo(
    () =>
      models
        .filter((m) => m.providerId === addProvider)
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            Number(b.isFree) - Number(a.isFree) ||
            a.modelId.localeCompare(b.modelId),
        ),
    [models, addProvider],
  );

  const saveChain = (next: ChainEntry[]) => {
    setChain(next);
    void attempt(() => invoke('chain:set', { workspaceId: workspace.id, entries: next }));
  };
  const setWs = (patch: { modelMode?: 'gateway' | 'direct'; providerMode?: 'cloud' | 'local' }) =>
    void attempt(async () => {
      await invoke('workspaces:update', { id: workspace.id, ...patch });
      toast('Saved. Restart running sessions to apply a mode change.', 'info');
    });

  const label = (id: string) => profiles.find((p) => p.id === id)?.label ?? id;
  const privacy = (id: string) => profiles.find((p) => p.id === id)?.privacyClass;
  const chainProviders = [...new Set((chain ?? []).map((c) => c.providerId))];

  return (
    <Modal title={`Models · ${workspace.name}`} onClose={onClose} width={680}>
      <div className="space-y-4 px-4 py-3 text-[12.5px]">
        <fieldset>
          <legend className="mb-1.5 text-[12px] font-semibold">How agents reach models</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                [
                  'gateway',
                  'Through the AgentBase gateway',
                  'Fallback chain, smart routing, usage and limit meters. Keys stay inside AgentBase.',
                ],
                [
                  'direct',
                  'Direct (agent’s own providers)',
                  'The agent uses its own configuration, e.g. OpenCode’s built-in free models (they refuse proxied requests). No meters or fallback.',
                ],
              ] as const
            ).map(([v, t, d]) => (
              <label
                key={v}
                className={`cursor-pointer rounded-md border p-2 ${workspace.modelMode === v ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'}`}
              >
                <span className="flex items-center gap-2 font-medium">
                  <input
                    type="radio"
                    name="mode"
                    checked={workspace.modelMode === v}
                    onChange={() => setWs({ modelMode: v })}
                  />
                  {t}
                </span>
                <span className="mt-1 block text-[11.5px] text-faint">{d}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div
          className={workspace.modelMode === 'direct' ? 'pointer-events-none opacity-50' : ''}
          aria-disabled={workspace.modelMode === 'direct'}
        >
          <div className="mb-3 flex items-center gap-4">
            <span className="text-[12px] font-semibold">Providers</span>
            {(['cloud', 'local'] as const).map((m) => (
              <label key={m} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="scope"
                  checked={workspace.providerMode === m}
                  onChange={() => setWs({ providerMode: m })}
                />
                {m === 'cloud' ? 'Cloud and local' : 'Local only (Ollama, LM Studio, llama.cpp)'}
              </label>
            ))}
          </div>
          {project?.blockFreeCloud && (
            <div className="mb-3 flex gap-2 rounded-md bg-warn/10 p-2 text-[11.5px]">
              <Info size={13} className="mt-0.5 text-warn" /> Free cloud providers are blocked for this project; such
              entries are skipped.
            </div>
          )}

          <div className="mb-1.5 text-[12px] font-semibold">Fallback chain</div>
          <p className="mb-2 text-[11.5px] text-faint">
            Requests go to the first entry. On 429, 5xx or timeout the gateway retries with backoff, then moves down the
            list with the same conversation and shows a notice.
          </p>
          <ol className="mb-2 space-y-1">
            {(chain ?? []).map((e, i) => (
              <li
                key={`${e.providerId}/${e.modelId}/${i}`}
                className="flex items-center gap-2 rounded-md border border-line bg-bg px-2 py-1.5"
              >
                <span className="w-5 font-mono text-[11px] text-faint">{i + 1}.</span>
                <span className="flex-1 truncate">
                  <span className="text-muted">{label(e.providerId)}</span> /{' '}
                  <span className="font-mono">{e.modelId}</span>
                </span>
                {privacy(e.providerId) === 'local' ? (
                  <Badge tone="ok">local</Badge>
                ) : privacy(e.providerId) === 'free-cloud' ? (
                  <Badge tone="warn">free tier</Badge>
                ) : null}
                <button
                  aria-label="Move up"
                  disabled={i === 0}
                  className="text-faint hover:text-fg disabled:opacity-30"
                  onClick={() => {
                    const n = [...chain!];
                    [n[i - 1], n[i]] = [n[i]!, n[i - 1]!];
                    saveChain(n);
                  }}
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  aria-label="Move down"
                  disabled={i === chain!.length - 1}
                  className="text-faint hover:text-fg disabled:opacity-30"
                  onClick={() => {
                    const n = [...chain!];
                    [n[i + 1], n[i]] = [n[i]!, n[i + 1]!];
                    saveChain(n);
                  }}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  aria-label="Remove"
                  className="text-faint hover:text-err"
                  onClick={() => saveChain(chain!.filter((_, j) => j !== i))}
                >
                  <X size={13} />
                </button>
              </li>
            ))}
            {chain?.length === 0 && (
              <li className="rounded-md border border-dashed border-line p-2 text-[11.5px] text-faint">
                Empty: add at least one model to use gateway mode.
              </li>
            )}
          </ol>
          <div className="flex items-end gap-2">
            <Field label="Provider" className="w-48">
              <select
                className={inputCls}
                value={addProvider}
                onChange={(e) => {
                  setAddProvider(e.target.value);
                  setAddModel('');
                }}
              >
                <option value="">Choose…</option>
                {profiles
                  .filter((p) => workspace.providerMode === 'cloud' || p.privacyClass === 'local')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Model" className="flex-1">
              <input
                className={`${inputCls} font-mono`}
                list="agentbase-model-options"
                value={addModel}
                placeholder={
                  providerModels.length ? 'Pick or type a model id' : 'Type a model id (or fetch models in Settings)'
                }
                onChange={(e) => setAddModel(e.target.value)}
              />
              <datalist id="agentbase-model-options">
                {providerModels.slice(0, 300).map((m) => (
                  <option key={m.modelId} value={m.modelId}>
                    {[m.pinned ? '★' : '', m.isFree ? 'free' : ''].filter(Boolean).join(' ')}
                  </option>
                ))}
              </datalist>
            </Field>
            <Button
              disabled={!addProvider || !addModel.trim()}
              onClick={() => {
                saveChain([...(chain ?? []), { providerId: addProvider, modelId: addModel.trim() }]);
                setAddModel('');
              }}
            >
              <Plus size={12} /> Add
            </Button>
          </div>
          <button
            className="mt-1 text-[11.5px] text-accent hover:underline"
            onClick={() => {
              onClose();
              useUi.getState().setView('settings');
            }}
          >
            Manage providers, keys and model lists →
          </button>

          <RoutingEditor workspace={workspace} chain={chain ?? []} />

          {chainProviders.length > 0 && status && (
            <div className="mt-4">
              <div className="mb-1.5 text-[12px] font-semibold">Live limits</div>
              <div className="grid grid-cols-2 gap-3">
                {status.meters
                  .filter((m) => chainProviders.includes(m.providerId))
                  .map((m) => (
                    <div key={m.providerId} className="rounded-md border border-line p-2">
                      <div className="mb-1 flex justify-between text-[11.5px]">
                        <span>{m.label}</span>
                        <span className="text-faint">{m.errors429Today ? `${m.errors429Today}× 429 today` : ''}</span>
                      </div>
                      <Meter label="requests / min" value={m.rpm} max={m.rpmLimit} />
                      <div className="h-1.5" />
                      <Meter label="requests today" value={m.rpd} max={m.rpdLimit} />
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="flex justify-end border-t border-line px-4 py-3">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
