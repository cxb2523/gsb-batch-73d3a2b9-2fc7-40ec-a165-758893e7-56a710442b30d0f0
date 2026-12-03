import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, KeyRound, Pin, Plus, RefreshCw, ShieldAlert, Trash2, Wifi } from 'lucide-react';
import type { ConnectionTest, PrivacyClass, ProviderProfile } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useProviders } from '@/store/providers';
import { attempt, confirmDialog, toast } from '@/store/dialogs';
import { Button } from '@/components/Overlays';
import { Badge, Field, inputCls } from '@/components/ui';

const PRIVACY_LABEL: Record<PrivacyClass, string> = {
  'free-cloud': 'Free cloud tier',
  'paid-cloud': 'Paid cloud',
  local: 'Local (on this machine)',
};

function isPlainHttpRemote(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

export function ProvidersPanel() {
  const { profiles, models, load } = useProviders();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => void load(), [load]);
  const selected = profiles.find((p) => p.id === selectedId) ?? profiles[0];

  return (
    <div className="flex min-h-0 flex-1 gap-3">
      <aside className="flex w-60 shrink-0 flex-col rounded-lg border border-line bg-panel">
        <div className="flex items-center border-b border-line px-3 py-2">
          <span className="mono-label flex-1 text-faint">Providers</span>
          <button
            className="rounded p-1 text-muted hover:bg-elev hover:text-fg"
            title="Add a custom OpenAI-compatible provider"
            aria-label="Add custom provider"
            onClick={() =>
              void attempt(async () => {
                const p = await invoke('providers:upsert', {
                  label: 'Custom provider',
                  baseURL: 'https://example.com/v1',
                  privacyClass: 'paid-cloud',
                });
                await load();
                setSelectedId(p.id);
              })
            }
          >
            <Plus size={14} />
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1">
          {profiles.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => setSelectedId(p.id)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] ${
                  selected?.id === p.id ? 'bg-elev text-fg' : 'text-muted hover:bg-elev hover:text-fg'
                }`}
              >
                <span className="flex-1 truncate">{p.label}</span>
                {p.hasKey && <KeyRound size={11} className="text-ok" aria-label="Key stored" />}
                <Badge tone={p.privacyClass === 'local' ? 'ok' : p.privacyClass === 'free-cloud' ? 'warn' : 'muted'}>
                  {p.privacyClass === 'local' ? 'local' : p.privacyClass === 'free-cloud' ? 'free' : 'paid'}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {selected && (
        <ProviderDetail
          key={selected.id}
          profile={selected}
          models={models.filter((m) => m.providerId === selected.id)}
          onChanged={load}
        />
      )}
    </div>
  );
}

function ProviderDetail({
  profile,
  models,
  onChanged,
}: {
  profile: ProviderProfile;
  models: ReturnType<typeof useProviders.getState>['models'];
  onChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    label: profile.label,
    baseURL: profile.baseURL,
    modelsURL: profile.modelsURL ?? '',
    privacyClass: profile.privacyClass,
    rpm: profile.rateLimitHints.rpm?.toString() ?? '',
    rpd: profile.rateLimitHints.rpd?.toString() ?? '',
    tpd: profile.rateLimitHints.tokensPerDay?.toString() ?? '',
    injectUsage: profile.injectUsage,
  });
  const [key, setKey] = useState('');
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [onlyFree, setOnlyFree] = useState(false);

  const dirty =
    form.label !== profile.label ||
    form.baseURL !== profile.baseURL ||
    form.modelsURL !== (profile.modelsURL ?? '') ||
    form.privacyClass !== profile.privacyClass ||
    form.rpm !== (profile.rateLimitHints.rpm?.toString() ?? '') ||
    form.rpd !== (profile.rateLimitHints.rpd?.toString() ?? '') ||
    form.tpd !== (profile.rateLimitHints.tokensPerDay?.toString() ?? '') ||
    form.injectUsage !== profile.injectUsage;

  const save = () =>
    attempt(async () => {
      await invoke('providers:upsert', {
        id: profile.id,
        label: form.label,
        baseURL: form.baseURL.trim().replace(/\/+$/, ''),
        modelsURL: form.modelsURL.trim() || null,
        privacyClass: form.privacyClass,
        rateLimitHints: {
          ...(form.rpm ? { rpm: Number(form.rpm) } : {}),
          ...(form.rpd ? { rpd: Number(form.rpd) } : {}),
          ...(form.tpd ? { tokensPerDay: Number(form.tpd) } : {}),
        },
        injectUsage: form.injectUsage,
      });
      await onChanged();
    }, 'Provider saved');

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    await attempt(fn);
    setBusy(null);
  };

  const shown = useMemo(
    () =>
      models
        .filter((m) => (!onlyFree || m.isFree) && (!filter || m.modelId.toLowerCase().includes(filter.toLowerCase())))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.modelId.localeCompare(b.modelId)),
    [models, filter, onlyFree],
  );

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      <div className="rounded-lg border border-line bg-panel p-3">
        <div className="mb-3 flex items-center gap-2">
          <h3 className="flex-1 text-[13px] font-semibold">{profile.label}</h3>
          {profile.builtin ? <Badge>built-in</Badge> : <Badge tone="accent">custom</Badge>}
          {!profile.builtin && (
            <Button
              small
              variant="ghost"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: `Remove ${profile.label}?`,
                    body: 'Its stored key and cached models are deleted.',
                    confirmLabel: 'Remove',
                    danger: true,
                  })
                )
                  await attempt(async () => {
                    await invoke('providers:remove', { id: profile.id });
                    await onChanged();
                  });
              }}
            >
              <Trash2 size={12} /> Remove
            </Button>
          )}
        </div>
        {profile.help && (
          <p className="selectable mb-3 rounded-md bg-panel-2 p-2 text-[11.5px] leading-relaxed text-muted">
            {profile.help}
          </p>
        )}
        {form.privacyClass === 'free-cloud' && (
          <div className="mb-3 flex gap-2 rounded-md border border-warn/40 bg-warn/10 p-2 text-[11.5px] text-fg">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-warn" />
            <span>
              <b>Privacy:</b> free tiers may use your prompts and code to train models, and their commercial terms can
              be unclear. Projects can block free cloud providers (right-click a project → Block free cloud providers).
            </span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name">
            <input
              className={inputCls}
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
            />
          </Field>
          <Field label="Kind">
            <select
              className={inputCls}
              value={form.privacyClass}
              onChange={(e) => setForm({ ...form, privacyClass: e.target.value as PrivacyClass })}
            >
              {Object.entries(PRIVACY_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Base URL (OpenAI-compatible)"
            className="col-span-2"
            hint="Requests go to <base URL>/chat/completions."
          >
            <input
              className={`${inputCls} font-mono`}
              value={form.baseURL}
              onChange={(e) => setForm({ ...form, baseURL: e.target.value })}
            />
          </Field>
          <Field label="Models URL (optional)" className="col-span-2" hint="Defaults to <base URL>/models.">
            <input
              className={`${inputCls} font-mono`}
              value={form.modelsURL}
              onChange={(e) => setForm({ ...form, modelsURL: e.target.value })}
            />
          </Field>
          <Field label="Requests / minute limit" hint="Unknown? Leave empty. The gateway still handles 429s.">
            <input
              className={inputCls}
              inputMode="numeric"
              value={form.rpm}
              onChange={(e) => setForm({ ...form, rpm: e.target.value.replace(/\D/g, '') })}
            />
          </Field>
          <Field label="Requests / day limit">
            <input
              className={inputCls}
              inputMode="numeric"
              value={form.rpd}
              onChange={(e) => setForm({ ...form, rpd: e.target.value.replace(/\D/g, '') })}
            />
          </Field>
          <Field
            label="Daily token budget (optional)"
            className="col-span-2"
            hint="The gateway stops using this provider for the rest of the day once reached (useful for paid providers)."
          >
            <input
              className={inputCls}
              inputMode="numeric"
              value={form.tpd}
              placeholder="e.g. 2000000"
              onChange={(e) => setForm({ ...form, tpd: e.target.value.replace(/\D/g, '') })}
            />
          </Field>
          <label className="col-span-2 flex items-center gap-2 text-[12px]">
            <input
              type="checkbox"
              checked={form.injectUsage}
              onChange={(e) => setForm({ ...form, injectUsage: e.target.checked })}
            />
            Ask for token usage in streamed responses (stream_options.include_usage)
          </label>
        </div>
        {isPlainHttpRemote(form.baseURL) && (
          <div className="mt-3 flex gap-2 text-[11.5px] text-warn">
            <AlertTriangle size={13} className="shrink-0" /> Plain http to a remote host: AgentBase will not send the
            API key over an unencrypted connection.
          </div>
        )}
        <div className="mt-3 flex gap-2">
          <Button variant="primary" small disabled={!dirty} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-line bg-panel p-3">
        <div className="mb-2 flex items-center gap-2">
          <KeyRound size={14} className="text-muted" />
          <h4 className="flex-1 text-[12.5px] font-semibold">API key</h4>
          {profile.hasKey ? (
            <Badge tone="ok">stored securely</Badge>
          ) : (
            <Badge>{profile.privacyClass === 'local' ? 'usually not needed' : 'not set'}</Badge>
          )}
        </div>
        <p className="mb-2 text-[11.5px] text-faint">
          Encrypted with your operating system&apos;s keychain (Electron safeStorage). It is only added to outgoing
          requests by the local gateway: agents, terminals and project files never see it, and it is never shown again
          here.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            void run('key', async () => {
              await invoke('providers:setKey', { id: profile.id, key });
              setKey('');
              await onChanged();
              toast('API key stored', 'success');
            });
          }}
        >
          <input
            type="password"
            autoComplete="off"
            className={`${inputCls} font-mono`}
            placeholder={profile.hasKey ? '•••••••• (enter a new key to replace)' : 'Paste API key'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-label="API key"
          />
          <Button type="submit" small disabled={!key.trim() || busy === 'key'}>
            Save key
          </Button>
          {profile.hasKey && (
            <Button
              type="button"
              small
              variant="ghost"
              onClick={() =>
                void run('clear', async () => {
                  await invoke('providers:clearKey', { id: profile.id });
                  await onChanged();
                })
              }
            >
              Clear
            </Button>
          )}
        </form>
      </div>

      <div className="rounded-lg border border-line bg-panel p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h4 className="flex-1 text-[12.5px] font-semibold">Connection &amp; models</h4>
          <Button
            small
            disabled={!!busy}
            onClick={() => void run('test', async () => setTest(await invoke('providers:test', { id: profile.id })))}
          >
            <Wifi size={12} /> {busy === 'test' ? 'Testing…' : 'Test connection'}
          </Button>
          <Button
            small
            disabled={!!busy}
            onClick={() =>
              void run('fetch', async () => {
                const r = await invoke('providers:fetchModels', { id: profile.id });
                setTest(r.test);
                await onChanged();
                toast(
                  `${r.models.length} models${r.source === 'opencode-cli' ? ' (from `opencode models`)' : ''}`,
                  'success',
                );
              })
            }
          >
            <RefreshCw size={12} /> {busy === 'fetch' ? 'Fetching…' : 'Fetch models'}
          </Button>
        </div>
        {test && (
          <div
            className={`mb-2 flex items-start gap-2 rounded-md p-2 text-[12px] ${test.ok ? 'bg-ok/10 text-fg' : 'bg-err/10 text-fg'}`}
            role="status"
          >
            {test.ok ? (
              <Check size={14} className="mt-0.5 text-ok" />
            ) : (
              <AlertTriangle size={14} className="mt-0.5 text-err" />
            )}
            <span className="selectable">
              {test.message}
              {test.sample.length > 0 && (
                <span className="block font-mono text-[11px] text-faint">{test.sample.join(', ')}</span>
              )}
            </span>
          </div>
        )}
        <div className="mb-2 flex items-center gap-2">
          <input
            className={`${inputCls} max-w-xs`}
            placeholder="Filter models"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            <input type="checkbox" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} /> free only
          </label>
          <span className="text-[11px] text-faint">{models.length} cached</span>
        </div>
        <div className="max-h-80 overflow-y-auto rounded-md border border-line">
          {shown.length === 0 ? (
            <div className="p-3 text-[12px] text-faint">
              No models cached. Use “Fetch models”. Lists are always fetched live, never hardcoded.
            </div>
          ) : (
            <table className="w-full text-[12px]">
              <tbody>
                {shown.slice(0, 400).map((m) => (
                  <tr key={m.modelId} className="border-b border-line last:border-0 hover:bg-panel-2">
                    <td className="px-2 py-1 font-mono">{m.modelId}</td>
                    <td className="px-2 py-1 text-faint">
                      {m.contextLength ? `${Math.round(m.contextLength / 1000)}k ctx` : ''}
                    </td>
                    <td className="w-20 px-2 py-1">
                      <button
                        className="w-full"
                        title="Toggle the free tag"
                        onClick={() =>
                          void attempt(async () => {
                            await invoke('models:setFlags', {
                              providerId: m.providerId,
                              modelId: m.modelId,
                              free: !m.isFree,
                            });
                            await onChanged();
                          })
                        }
                      >
                        {m.isFree ? <Badge tone="ok">free</Badge> : <Badge>tag free</Badge>}
                      </button>
                    </td>
                    <td className="w-8 px-2 py-1">
                      <button
                        aria-label={m.pinned ? 'Unpin' : 'Pin as favourite'}
                        title={m.pinned ? 'Unpin' : 'Pin as favourite'}
                        className={m.pinned ? 'text-accent' : 'text-faint hover:text-fg'}
                        onClick={() =>
                          void attempt(async () => {
                            await invoke('models:setFlags', {
                              providerId: m.providerId,
                              modelId: m.modelId,
                              pinned: !m.pinned,
                            });
                            await onChanged();
                          })
                        }
                      >
                        <Pin size={12} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="mt-2 text-[11px] text-faint">
          Free models and their limits change often and are frequently unpublished; AgentBase treats limits as unknown
          unless you set them above.
        </p>
      </div>
    </div>
  );
}
