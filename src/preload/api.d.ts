import type { EventMap, EventName, InvokeChannel, InvokeReq, InvokeRes } from '../shared/ipc/contract';

export interface AgentBaseApi {
  platform: string;
  /** OS version, e.g. "10.0.26200" on Windows (the build number tunes the terminal for ConPTY). */
  osVersion: string;
  invoke<C extends InvokeChannel>(channel: C, payload?: InvokeReq<C>): Promise<InvokeRes<C>>;
  on<E extends EventName>(event: E, cb: (payload: EventMap[E]) => void): () => void;
  /** Absolute path of a File dropped onto the window (drag-and-drop folders). */
  pathForFile(file: File): string;
}

declare global {
  interface Window {
    agentbase: AgentBaseApi;
  }
}
