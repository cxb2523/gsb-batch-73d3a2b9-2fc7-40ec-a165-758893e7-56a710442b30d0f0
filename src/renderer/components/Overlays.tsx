import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { useDialogs } from '@/store/dialogs';

export function Overlays() {
  return (
    <>
      <ConfirmModal />
      <PromptModal />
      <ContextMenu />
      <Toasts />
    </>
  );
}

export function Modal(props: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" onMouseDown={props.onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        className="flex max-h-[85vh] flex-col rounded-lg border border-line-strong bg-panel shadow-2xl"
        style={{ width: props.width ?? 440 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="border-b border-line px-4 py-3 text-[13px] font-semibold">{props.title}</div>
        <div className="min-h-0 flex-1 overflow-auto">{props.children}</div>
      </div>
    </div>
  );
}

export function Button(
  props: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'danger' | 'ghost' | 'default';
    small?: boolean;
  },
) {
  const { variant = 'default', small, className = '', ...rest } = props;
  const styles = {
    primary: 'bg-accent text-accent-fg hover:brightness-110 border-transparent',
    danger: 'bg-err text-white hover:brightness-110 border-transparent',
    ghost: 'border-transparent text-muted hover:bg-elev hover:text-fg',
    default: 'border-line-strong bg-elev text-fg hover:border-faint',
  }[variant];
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
        small ? 'px-2 py-0.5 text-[11.5px]' : 'px-3 py-1.5 text-[12px]'
      } ${styles} ${className}`}
    />
  );
}

function ConfirmModal() {
  const c = useDialogs((s) => s.confirm);
  if (!c) return null;
  const done = (ok: boolean) => {
    useDialogs.setState({ confirm: null });
    c.resolve(ok);
  };
  return (
    <Modal title={c.title} onClose={() => done(false)} width={520}>
      <div className="selectable px-4 py-3 text-[12.5px] text-muted">{c.body}</div>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
        <Button onClick={() => done(false)}>Cancel</Button>
        <Button variant={c.danger ? 'danger' : 'primary'} onClick={() => done(true)} autoFocus>
          {c.confirmLabel ?? 'Confirm'}
        </Button>
      </div>
    </Modal>
  );
}

function PromptModal() {
  const p = useDialogs((s) => s.prompt);
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    if (p) {
      setValue(p.initial ?? '');
      setTimeout(() => ref.current?.select(), 0);
    }
  }, [p]);
  if (!p) return null;
  const done = (v: string | null) => {
    useDialogs.setState({ prompt: null });
    p.resolve(v);
  };
  const Field = p.multiline ? 'textarea' : 'input';
  return (
    <Modal title={p.title} onClose={() => done(null)}>
      <form
        className="px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          done(value);
        }}
      >
        {p.label && <div className="mb-1.5 text-[12px] text-muted">{p.label}</div>}
        <Field
          ref={ref}
          value={value}
          rows={p.multiline ? 6 : undefined}
          placeholder={p.placeholder}
          onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(e.target.value)}
          onKeyDown={(e: React.KeyboardEvent) => {
            if (p.multiline && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) done(value);
          }}
          className="w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12.5px] outline-none focus:border-accent"
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" onClick={() => done(null)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            OK
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ContextMenu() {
  const m = useDialogs((s) => s.menu);
  useEffect(() => {
    if (!m) return;
    const close = () => useDialogs.setState({ menu: null });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [m]);
  if (!m) return null;
  const left = Math.min(m.x, window.innerWidth - 200);
  const top = Math.min(m.y, window.innerHeight - m.items.length * 28 - 12);
  return (
    <div
      role="menu"
      className="fixed z-50 min-w-[180px] rounded-md border border-line-strong bg-elev py-1 shadow-xl"
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {m.items.map((it) => (
        <button
          key={it.label}
          role="menuitem"
          disabled={it.disabled}
          className={`block w-full px-3 py-1.5 text-left text-[12px] disabled:opacity-40 ${
            it.danger ? 'text-err hover:bg-err/10' : 'text-fg hover:bg-panel-2'
          }`}
          onClick={() => {
            useDialogs.setState({ menu: null });
            it.onClick();
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

function Toasts() {
  const toasts = useDialogs((s) => s.toasts);
  const icon = { info: Info, success: CheckCircle2, warn: AlertTriangle, error: XCircle };
  const color = { info: 'text-accent', success: 'text-ok', warn: 'text-warn', error: 'text-err' };
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 flex-col gap-2" aria-live="polite">
      {toasts.map((t) => {
        const Icon = icon[t.kind];
        return (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2 rounded-md border border-line-strong bg-elev px-3 py-2 shadow-xl"
          >
            <Icon size={15} className={`mt-0.5 shrink-0 ${color[t.kind]}`} />
            <span className="selectable text-[12px] break-words">{t.text}</span>
          </div>
        );
      })}
    </div>
  );
}
