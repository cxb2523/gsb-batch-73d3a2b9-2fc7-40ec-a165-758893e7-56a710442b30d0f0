// Preload: the ONLY bridge between renderer and main. Exposes a narrow, typed API.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { EVENT_NAMES, invokeContract } from '@shared/ipc/contract';
import type { AgentBaseApi } from './api';

const channels = new Set(Object.keys(invokeContract));
const events = new Set<string>(EVENT_NAMES);

const api: AgentBaseApi = {
  platform: process.platform,
  osVersion: (() => {
    try {
      return process.getSystemVersion();
    } catch {
      return '';
    }
  })(),
  async invoke(channel, payload) {
    if (!channels.has(channel)) throw new Error(`Unknown IPC channel: ${channel}`);
    const result = await ipcRenderer.invoke(channel, payload);
    if (!result || typeof result !== 'object') throw new Error('Malformed IPC response');
    if (!result.ok) throw new Error(result.error);
    return result.data;
  },
  on(event, cb) {
    if (!events.has(event)) throw new Error(`Unknown IPC event: ${event}`);
    const listener = (_e: Electron.IpcRendererEvent, payload: unknown) => cb(payload as never);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
  pathForFile(file) {
    return webUtils.getPathForFile(file);
  },
};

contextBridge.exposeInMainWorld('agentbase', api);
