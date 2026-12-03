import { useState, type ReactNode } from 'react';
import { useSettings } from '@/store/settings';
import { attempt } from '@/store/dialogs';
import { Field, inputCls, Section, Toggle } from '@/components/ui';
import { Button } from '@/components/Overlays';
import { ProvidersPanel } from './settings/ProvidersPanel';
import { AboutPanel, LogsPanel } from './settings/LogsAbout';

type Tab = 'general' | 'providers' | string;

/** Extra settings tabs contributed by later modules (logs, about, …). */
export const settingsTabs: { id: Tab; label: string; render: () => ReactNode }[] = [];

export function SettingsView() {
  const [tab, setTab] = useState<Tab>('providers');
  const tabs = [
    { id: 'providers', label: 'Providers & models', render: () => <ProvidersPanel /> },
    { id: 'general', label: 'General', render: () => <GeneralSettings /> },
    { id: 'logs', label: 'Logs', render: () => <LogsPanel /> },
    { id: 'about', label: 'About & security', render: () => <AboutPanel /> },
    ...settingsTabs,
  ];
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]!;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex shrink-0 items-end gap-0.5 border-b border-line bg-panel px-2 pt-1.5"
        role="tablist"
        aria-label="Settings sections"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={t.id === current.id}
            onClick={() => setTab(t.id)}
            className={`rounded-t-md border border-b-0 px-3 py-1.5 text-[12px] ${
              t.id === current.id ? 'border-line bg-bg text-fg' : 'border-transparent text-muted hover:text-fg'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-3">{current.render()}</div>
    </div>
  );
}

function StatusDetectionSettings() {
  const { settings, update } = useSettings();
  const [patterns, setPatterns] = useState(settings.waitingPatterns.join('\n'));
  const [idle, setIdle] = useState(String(settings.statusIdleSeconds));
  const list = patterns
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean);
  const bad = list.filter((p) => {
    try {
      new RegExp(p);
      return false;
    } catch {
      return true;
    }
  });
  return (
    <Section title="Status detection">
      <p className="mb-3 text-[11.5px] text-faint">
        Status combines in-flight model requests through the gateway, how recently the terminal printed, the
        agent&apos;s own approval-prompt patterns (checked on the latest output burst only) and the exit code.
      </p>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Idle after (seconds of silence)">
          <input className={inputCls} inputMode="decimal" value={idle} onChange={(e) => setIdle(e.target.value)} />
        </Field>
        <Field
          label="Extra “waiting for you” patterns (regex, one per line)"
          className="col-span-2"
          hint={bad.length ? `Invalid: ${bad.join(', ')}` : 'Case-insensitive. Example: Approve this\\?'}
        >
          <textarea
            className={`${inputCls} h-20 font-mono`}
            value={patterns}
            onChange={(e) => setPatterns(e.target.value)}
          />
        </Field>
      </div>
      <Button
        small
        variant="primary"
        className="mt-2"
        disabled={bad.length > 0 || !(Number(idle) >= 0.5)}
        onClick={() =>
          void attempt(() => update({ statusIdleSeconds: Math.min(120, Number(idle)), waitingPatterns: list }), 'Saved')
        }
      >
        Save
      </Button>
    </Section>
  );
}

function GeneralSettings() {
  const { settings, update } = useSettings();
  const set = (patch: Parameters<typeof update>[0]) => void attempt(() => update(patch));
  return (
    <div className="max-w-2xl space-y-3 overflow-y-auto">
      <Section title="Appearance">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Theme">
            <select
              className={inputCls}
              value={settings.theme}
              onChange={(e) => set({ theme: e.target.value as 'dark' | 'light' })}
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </Field>
          <Field label="Accent colour">
            <input
              type="color"
              className="h-8 w-full cursor-pointer rounded-md border border-line bg-bg"
              value={settings.accent}
              onChange={(e) => set({ accent: e.target.value })}
            />
          </Field>
          <Field label="Terminal font size">
            <input
              type="number"
              min={8}
              max={32}
              className={inputCls}
              value={settings.terminalFontSize}
              onChange={(e) => set({ terminalFontSize: Math.min(32, Math.max(8, Number(e.target.value) || 13)) })}
            />
          </Field>
          <Field label="Terminal scrollback (lines)" hint="Capped to keep memory use predictable.">
            <input
              type="number"
              min={500}
              max={100000}
              step={500}
              className={inputCls}
              value={settings.scrollback}
              onChange={(e) => set({ scrollback: Math.min(100_000, Math.max(500, Number(e.target.value) || 5000)) })}
            />
          </Field>
        </div>
      </Section>
      <StatusDetectionSettings />
      <Section title="Notifications">
        <Toggle
          checked={settings.notifications}
          onChange={(v) => set({ notifications: v })}
          label="Desktop notification when a session is waiting for you"
        />
      </Section>
    </div>
  );
}
