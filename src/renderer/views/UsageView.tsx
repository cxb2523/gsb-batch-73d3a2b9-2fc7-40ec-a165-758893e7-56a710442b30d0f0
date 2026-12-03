import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, RefreshCw } from 'lucide-react';
import type { UsageSummary } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useProviders } from '@/store/providers';
import { attempt, toast } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { Button } from '@/components/Overlays';
import { Meter, Section } from '@/components/ui';

const RANGES = [
  { id: 1, label: 'Today' },
  { id: 7, label: '7 days' },
  { id: 30, label: '30 days' },
];
// Categorical palette with enough contrast in both themes.
const COLORS = ['#8b7cf6', '#22c55e', '#f59e0b', '#38bdf8', '#f472b6', '#a3e635', '#fb923c', '#94a3b8'];

const fmt = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function UsageView() {
  const [days, setDays] = useState(7);
  const [metric, setMetric] = useState<'requests' | 'tokens'>('requests');
  const [data, setData] = useState<UsageSummary | null>(null);
  const { status, load: loadProviders } = useProviders();

  const range = useCallback(() => {
    const to = Date.now();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    return { from: start.getTime(), to };
  }, [days]);

  const load = useCallback(async () => setData(await invoke('usage:summary', range())), [range]);
  useEffect(() => {
    void attempt(load);
    void loadProviders();
  }, [load, loadProviders]);

  const chart = useMemo(() => {
    if (!data) return { rows: [], providers: [] as string[] };
    const providers = [...new Set(data.byDay.map((d) => d.provider))];
    const byDay = new Map<string, Record<string, number | string>>();
    for (const d of data.byDay) {
      const row = byDay.get(d.day) ?? { day: d.day.slice(5) };
      row[d.provider] = (Number(row[d.provider] ?? 0) + (metric === 'requests' ? d.requests : d.tokens)) as number;
      byDay.set(d.day, row);
    }
    return { rows: [...byDay.values()], providers };
  }, [data, metric]);

  const t = data?.totals;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        right={
          <div className="flex items-center gap-1">
            {RANGES.map((r) => (
              <Button key={r.id} small variant={days === r.id ? 'primary' : 'ghost'} onClick={() => setDays(r.id)}>
                {r.label}
              </Button>
            ))}
            <Button small variant="ghost" onClick={() => void attempt(load)} aria-label="Refresh">
              <RefreshCw size={12} />
            </Button>
            <Button
              small
              onClick={() =>
                void attempt(async () => {
                  const path = await invoke('usage:exportCsv', range());
                  if (path) toast(`Exported to ${path}`, 'success');
                })
              }
            >
              <Download size={12} /> CSV
            </Button>
          </div>
        }
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <div className="grid grid-cols-6 gap-2">
          {[
            ['Requests', t?.requests],
            ['Prompt tokens', t?.promptTokens],
            ['Completion tokens', t?.completionTokens],
            ['Errors', t?.errors],
            ['429 rate limits', t?.e429],
            ['Fallbacks', t?.fallbacks],
          ].map(([label, v]) => (
            <div key={label as string} className="rounded-lg border border-line bg-panel p-3">
              <div className="text-[11px] text-faint">{label}</div>
              <div className="mt-1 font-mono text-[20px] tabular-nums">{fmt(Number(v ?? 0))}</div>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-faint">
          Counts every request that went through the AgentBase gateway (gateway-mode workspaces). Token counts appear
          when the provider reports them.
        </p>

        <Section
          title={`${metric === 'requests' ? 'Requests' : 'Tokens'} per day by provider`}
          actions={
            <div className="flex gap-1">
              {(['requests', 'tokens'] as const).map((m) => (
                <Button key={m} small variant={metric === m ? 'primary' : 'ghost'} onClick={() => setMetric(m)}>
                  {m}
                </Button>
              ))}
            </div>
          }
        >
          {chart.rows.length ? (
            <div className="h-64" role="img" aria-label={`Bar chart of ${metric} per day`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart.rows}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="day" stroke="var(--faint)" fontSize={11} />
                  <YAxis stroke="var(--faint)" fontSize={11} tickFormatter={fmt} />
                  <Tooltip
                    contentStyle={{ background: 'var(--elev)', border: '1px solid var(--border-strong)', fontSize: 12 }}
                    cursor={{ fill: 'var(--panel-2)' }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  {chart.providers.map((p, i) => (
                    <Bar key={p} dataKey={p} stackId="a" fill={COLORS[i % COLORS.length]} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="p-6 text-center text-[12px] text-faint">No gateway traffic in this range.</div>
          )}
        </Section>

        <Section title="Free-tier limit meters (live)">
          <div className="grid grid-cols-3 gap-3">
            {status?.meters
              .filter((m) => m.rpd || m.rpmLimit || m.rpdLimit)
              .map((m) => (
                <div key={m.providerId} className="rounded-md border border-line p-2">
                  <div className="mb-1 flex justify-between text-[12px]">
                    <span>{m.label}</span>
                    <span className="text-faint">{m.errors429Today ? `${m.errors429Today}× 429` : ''}</span>
                  </div>
                  <Meter label="requests / min" value={m.rpm} max={m.rpmLimit} />
                  <div className="h-1.5" />
                  <Meter label="requests today" value={m.rpd} max={m.rpdLimit} />
                </div>
              ))}
            {!status?.meters.some((m) => m.rpd || m.rpmLimit || m.rpdLimit) && (
              <div className="text-[12px] text-faint">
                No traffic today. Set known limits per provider in Settings → Providers to see headroom.
              </div>
            )}
          </div>
        </Section>

        <div className="grid grid-cols-2 gap-3">
          <Section title="By model">
            <table className="w-full text-[12px]">
              <thead className="text-left text-faint">
                <tr>
                  <th className="pb-1 font-normal">Model</th>
                  <th className="pb-1 text-right font-normal">Req</th>
                  <th className="pb-1 text-right font-normal">Tokens in/out</th>
                  <th className="pb-1 text-right font-normal">Err</th>
                  <th className="pb-1 text-right font-normal">Avg ms</th>
                </tr>
              </thead>
              <tbody className="font-mono tabular-nums">
                {data?.byModel.map((m) => (
                  <tr key={`${m.provider}/${m.model}`} className="border-t border-line">
                    <td className="max-w-0 truncate py-1 font-sans" title={`${m.provider} / ${m.model}`}>
                      <span className="text-faint">{m.provider} /</span> {m.model}
                    </td>
                    <td className="text-right">{m.requests}</td>
                    <td className="text-right">
                      {fmt(m.promptTokens)}/{fmt(m.completionTokens)}
                    </td>
                    <td className={`text-right ${m.errors ? 'text-err' : ''}`}>{m.errors}</td>
                    <td className="text-right">{m.avgLatencyMs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title="By session">
            <table className="w-full text-[12px]">
              <tbody className="font-mono tabular-nums">
                {data?.bySession.map((s) => (
                  <tr key={s.sessionId ?? 'none'} className="border-t border-line first:border-0">
                    <td className="py-1">{s.name}</td>
                    <td className="text-right">{s.requests} req</td>
                    <td className="text-right">{fmt(s.tokens)} tok</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data && data.byRule.length > 0 && (
              <div className="mt-3 text-[11.5px] text-muted">
                Routing: {data.byRule.map((r) => `${r.rule} ${r.requests}`).join(' · ')}
              </div>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
