import type { EventMap, EventName, InvokeChannel, InvokeReq, InvokeRes } from '@shared/ipc/contract';

/** True when running inside Electron with the preload bridge (false in plain-browser previews). */
export const hasBridge = typeof window !== 'undefined' && 'agentbase' in window;

export function invoke<C extends InvokeChannel>(channel: C, payload?: InvokeReq<C>): Promise<InvokeRes<C>> {
  if (!hasBridge) return Promise.reject(new Error('IPC bridge unavailable'));
  return window.agentbase.invoke(channel, payload);
}

export function on<E extends EventName>(event: E, cb: (payload: EventMap[E]) => void): () => void {
  if (!hasBridge) return () => {};
  return window.agentbase.on(event, cb);
}

export const platform = hasBridge ? window.agentbase.platform : 'browser';
export const isMac = platform === 'darwin';
export const modKey = isMac ? '⌘' : 'Ctrl';
