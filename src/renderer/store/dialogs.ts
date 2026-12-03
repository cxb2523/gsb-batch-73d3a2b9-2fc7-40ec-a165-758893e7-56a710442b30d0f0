// Promise-based dialogs, toasts and context menus rendered by <Overlays/>.
import { create } from 'zustand';
import type { ReactNode } from 'react';

export type ToastKind = 'info' | 'success' | 'warn' | 'error';
export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

export interface ConfirmOpts {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}
export interface PromptOpts {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  multiline?: boolean;
}
export interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

interface DialogState {
  toasts: Toast[];
  confirm: (ConfirmOpts & { resolve: (ok: boolean) => void }) | null;
  prompt: (PromptOpts & { resolve: (v: string | null) => void }) | null;
  menu: { x: number; y: number; items: MenuItem[] } | null;
}

export const useDialogs = create<DialogState>(() => ({ toasts: [], confirm: null, prompt: null, menu: null }));

let toastId = 0;
export function toast(text: string, kind: ToastKind = 'info', ms = 4500): void {
  const id = ++toastId;
  useDialogs.setState((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, text }] }));
  setTimeout(() => useDialogs.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

export function confirmDialog(opts: ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => useDialogs.setState({ confirm: { ...opts, resolve } }));
}

export function promptDialog(opts: PromptOpts): Promise<string | null> {
  return new Promise((resolve) => useDialogs.setState({ prompt: { ...opts, resolve } }));
}

export function openMenu(x: number, y: number, items: MenuItem[]): void {
  useDialogs.setState({ menu: { x, y, items } });
}

/** Run an async action and surface failures as an error toast. */
export async function attempt<T>(fn: () => Promise<T>, okText?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (okText) toast(okText, 'success');
    return r;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 7000);
    return undefined;
  }
}
