import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, ShieldCheck } from 'lucide-react';
import type { AppInfo, LogEntry } from '@shared/types';
import { invoke, on } from '@/lib/ipc';
import { Button } from '@/components/Overlays';
import { Section } from '@/components/ui';

const LEVELS: LogEntry['level'][] = ['debug', 'info', 'warn', 'error'];

export function LogsPanel() {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [min, setMin] = useState<LogEntry['level']>('info');
  const [filter, setFilter] = useState('');
  useEffect(() => {
    void invoke('log:tail', { limit: 2000 }).then(setEntries);
    return on('log:entry', (e) => setEntries((x) => [...x.slice(-1999), e]));
  }, []);
  const shown = useMemo(
    () =>
      entries
        .filter((e) => LEVELS.indexOf(e.level) >= LEVELS.indexOf(min))
        .filter(
          (e) =>
            !filter ||
            `${e.scope} ${e.msg} ${JSON.stringify(e.data ?? '')}`.toLowerCase().includes(filter.toLowerCase()),
        )
        .slice(-800)
        .reverse(),
    [entries, min, filter],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2">
        <select
          className="rounded border border-line bg-bg px-2 py-1 text-[12px]"
          value={min}
          onChange={(e) => setMin(e.target.value as LogEntry['level'])}
          aria-label="Minimum level"
        >
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {l}+
            </option>
          ))}
        </select>
        <input
          className="flex-1 rounded border border-line bg-bg px-2 py-1 text-[12px]"
          placeholder="Filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter logs"
        />
        <Button small onClick={() => void invoke('app:openPath', { which: 'logs' })}>
          <FolderOpen size={12} /> Log folder
        </Button>
      </div>
      <p className="text-[11px] text-faint">
        Structured logs with secrets redacted (known key formats, every stored API key, and sensitive fields).
      </p>
      <div className="selectable min-h-0 flex-1 overflow-auto rounded-md border border-line bg-bg p-2 font-mono text-[11.5px]">
        {shown.map((e, i) => (
          <div key={i} className="whitespace-pre-wrap">
            <span className="text-faint">{new Date(e.ts).toLocaleTimeString()} </span>
            <span className={e.level === 'error' ? 'text-err' : e.level === 'warn' ? 'text-warn' : 'text-muted'}>
              {e.level.padEnd(5)}{' '}
            </span>
            <span className="text-accent">{e.scope}</span> {e.msg}
            {e.data !== undefined && <span className="text-faint"> {JSON.stringify(e.data)}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AboutPanel() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [paths, setPaths] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    void invoke('app:info').then(setInfo);
    void invoke('app:paths').then(setPaths);
  }, []);
  return (
    <div className="max-w-2xl space-y-3 overflow-y-auto">
      <Section title="About">
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-[12px]">
          <dt className="text-faint">Version</dt>
          <dd className="font-mono">{info?.version}</dd>
          <dt className="text-faint">Electron / Node</dt>
          <dd className="font-mono">
            {info?.electron} / {info?.node}
          </dd>
          <dt className="text-faint">Platform</dt>
          <dd className="font-mono">{info?.platform}</dd>
          {paths &&
            Object.entries(paths).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-faint">{k}</dt>
                <dd className="selectable truncate font-mono" title={v}>
                  {v}
                </dd>
              </div>
            ))}
        </dl>
        <Button small className="mt-2" onClick={() => void invoke('app:openPath', { which: 'userData' })}>
          <FolderOpen size={12} /> Open data folder
        </Button>
      </Section>
      <Section title="Security model">
        <ul className="space-y-1.5 text-[12px] text-muted">
          {[
            'The renderer is sandboxed (contextIsolation on, nodeIntegration off) and loads no remote content; every IPC payload is validated.',
            'API keys and MCP secrets are encrypted with the OS keychain; the local gateway injects them. Terminals and config files only ever see per-session tokens or {env:…} references.',
            'Nothing from model output is executed automatically. Skill scripts are never run by AgentBase, and MCP health checks only run when you click.',
            'Agents run with your privileges. Keep their approval prompts on; cards show a red "approvals off" badge when they are disabled.',
            'Destructive actions show a preview and need a short-lived confirmation token. AgentBase takes a checkpoint first, so nothing is deleted without a restorable snapshot.',
          ].map((t) => (
            <li key={t} className="flex gap-2">
              <ShieldCheck size={13} className="mt-0.5 shrink-0 text-ok" /> {t}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
