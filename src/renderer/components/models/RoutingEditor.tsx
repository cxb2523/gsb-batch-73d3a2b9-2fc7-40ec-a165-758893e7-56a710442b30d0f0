import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ChainEntry, RoutingRule, Workspace } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useProviders } from '@/store/providers';
import { attempt } from '@/store/dialogs';
import { Button } from '../Overlays';
import { inputCls, Toggle } from '../ui';

type Draft = Omit<RoutingRule, 'id'>;

/** Planner/executor routing: rules are visible, editable and evaluated top to bottom. */
export function RoutingEditor({ workspace, chain }: { workspace: Workspace; chain: ChainEntry[] }) {
  const profiles = useProviders((s) => s.profiles);
  const [rules, setRules] = useState<Draft[] | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    void invoke('routing:get', { workspaceId: workspace.id }).then((r) => setRules(r.map(({ id: _id, ...x }) => x)));
  }, [workspace.id]);
  const change = (next: Draft[]) => {
    setRules(next);
    setDirty(true);
  };
  const entryKey = (e: { providerId: string; modelId: string }) => `${e.providerId}::${e.modelId}`;
  const label = (k: string) => {
    const [p, m] = k.split('::');
    return `${profiles.find((x) => x.id === p)?.label ?? p} / ${m}`;
  };
  const choices = [...new Set(chain.map(entryKey))];

  return (
    <div className="mt-4">
      <div className="mb-1.5 flex items-center gap-3">
        <span className="text-[12px] font-semibold">Smart routing (planner / executor)</span>
        <Toggle
          checked={workspace.routingEnabled}
          onChange={(v) => void attempt(() => invoke('workspaces:update', { id: workspace.id, routingEnabled: v }))}
          label="enabled"
        />
      </div>
      <p className="mb-2 text-[11.5px] text-faint">
        The first matching rule picks the model for a request; the fallback chain still applies after it.
        &quot;Planning&quot; = open-ended questions (plan, design, why, review…); &quot;Execution&quot; = the
        agent&apos;s tool loop (last message is a tool result) and routine edits.
      </p>
      <div className="space-y-1.5">
        {(rules ?? []).map((r, i) => (
          <div
            key={i}
            className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-bg p-1.5 text-[12px]"
          >
            <input
              type="checkbox"
              aria-label="Rule enabled"
              checked={r.enabled}
              onChange={(e) => change(rules!.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))}
            />
            <input
              className={`${inputCls} w-28`}
              value={r.name}
              onChange={(e) => change(rules!.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
            />
            <select
              className={`${inputCls} w-28`}
              value={r.match.kind ?? 'any'}
              onChange={(e) =>
                change(
                  rules!.map((x, j) => (j === i ? { ...x, match: { ...x.match, kind: e.target.value as 'any' } } : x)),
                )
              }
            >
              <option value="planning">planning</option>
              <option value="execution">execution</option>
              <option value="any">any</option>
            </select>
            <input
              className={`${inputCls} w-36 font-mono`}
              placeholder="text regex (optional)"
              value={r.match.textPattern ?? ''}
              onChange={(e) =>
                change(
                  rules!.map((x, j) =>
                    j === i ? { ...x, match: { ...x.match, textPattern: e.target.value || undefined } } : x,
                  ),
                )
              }
            />
            <span className="text-faint">→</span>
            <select
              className={`${inputCls} min-w-0 flex-1`}
              value={entryKey(r)}
              onChange={(e) => {
                const [providerId, modelId] = e.target.value.split('::');
                change(rules!.map((x, j) => (j === i ? { ...x, providerId: providerId!, modelId: modelId! } : x)));
              }}
            >
              {[...new Set([entryKey(r), ...choices])].map((k) => (
                <option key={k} value={k}>
                  {label(k)}
                </option>
              ))}
            </select>
            <button
              aria-label="Remove rule"
              className="text-faint hover:text-err"
              onClick={() => change(rules!.filter((_, j) => j !== i))}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <Button
          small
          disabled={!chain.length}
          onClick={() =>
            change([
              ...(rules ?? []),
              {
                name: 'rule',
                match: { kind: 'any' },
                providerId: chain[0]!.providerId,
                modelId: chain[0]!.modelId,
                enabled: true,
              },
            ])
          }
        >
          <Plus size={12} /> Rule
        </Button>
        <Button
          small
          variant="ghost"
          disabled={chain.length < 2}
          title="Planning → first chain entry (strong); execution → last chain entry (cheap/free)"
          onClick={() =>
            change([
              {
                name: 'planner',
                match: { kind: 'planning' },
                providerId: chain[0]!.providerId,
                modelId: chain[0]!.modelId,
                enabled: true,
              },
              {
                name: 'executor',
                match: { kind: 'execution' },
                providerId: chain[chain.length - 1]!.providerId,
                modelId: chain[chain.length - 1]!.modelId,
                enabled: true,
              },
            ])
          }
        >
          Planner/executor preset
        </Button>
        <span className="flex-1" />
        <Button
          small
          variant="primary"
          disabled={!dirty}
          onClick={() =>
            void attempt(async () => {
              await invoke('routing:set', { workspaceId: workspace.id, rules: rules ?? [] });
              setDirty(false);
            }, 'Routing rules saved')
          }
        >
          Save rules
        </Button>
      </div>
    </div>
  );
}
