import { ClaudeCodeAdapter } from './claude';
import { CustomAdapter } from './custom';
import { OpenCodeAdapter } from './opencode';
import type { AgentAdapter } from './types';

const adapters = new Map<string, AgentAdapter>();

export function registerAdapter(a: AgentAdapter): void {
  adapters.set(a.id, a);
}

export function getAdapter(id: string): AgentAdapter {
  const a = adapters.get(id);
  if (!a) throw new Error(`Unknown agent adapter: ${id}`);
  return a;
}

export function listAdapters(): AgentAdapter[] {
  return [...adapters.values()];
}

registerAdapter(new OpenCodeAdapter());
registerAdapter(new ClaudeCodeAdapter());
registerAdapter(new CustomAdapter());
