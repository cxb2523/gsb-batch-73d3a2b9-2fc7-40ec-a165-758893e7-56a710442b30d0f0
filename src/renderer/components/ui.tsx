// Small shared form primitives.
import type { ReactNode } from 'react';

export function Field(props: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${props.className ?? ''}`}>
      <span className="mb-1 block text-[11.5px] text-muted">{props.label}</span>
      {props.children}
      {props.hint && <span className="mt-1 block text-[11px] text-faint">{props.hint}</span>}
    </label>
  );
}

export const inputCls =
  'w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] outline-none focus:border-accent disabled:opacity-60';

export function Section(props: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-panel">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <h3 className="flex-1 text-[12.5px] font-semibold">{props.title}</h3>
        {props.actions}
      </header>
      <div className="p-3">{props.children}</div>
    </section>
  );
}

export function Badge(props: { children: ReactNode; tone?: 'ok' | 'warn' | 'err' | 'accent' | 'muted' }) {
  const tone = {
    ok: 'bg-ok/15 text-ok',
    warn: 'bg-warn/15 text-warn',
    err: 'bg-err/15 text-err',
    accent: 'bg-accent/15 text-accent',
    muted: 'bg-panel-2 text-faint',
  }[props.tone ?? 'muted'];
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-px text-[10.5px] font-medium ${tone}`}>
      {props.children}
    </span>
  );
}

export function Meter(props: { value: number; max: number | null; label: string }) {
  const pct = props.max ? Math.min(100, (props.value / props.max) * 100) : 0;
  const color = pct >= 100 ? 'bg-err' : pct >= 80 ? 'bg-warn' : 'bg-ok';
  return (
    <div className="min-w-0">
      <div className="flex justify-between text-[10.5px] text-faint">
        <span>{props.label}</span>
        <span className="font-mono">
          {props.value}
          {props.max ? ` / ${props.max}` : ' (limit unknown)'}
        </span>
      </div>
      <div
        className="mt-0.5 h-1.5 overflow-hidden rounded bg-panel-2"
        role="meter"
        aria-valuenow={props.value}
        aria-valuemax={props.max ?? undefined}
        aria-label={props.label}
      >
        {props.max ? <div className={`h-full ${color}`} style={{ width: `${pct}%` }} /> : null}
      </div>
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[12px]">
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      {props.label}
    </label>
  );
}
