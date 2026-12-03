import { Braces, MessageSquareCode, SquareTerminal } from 'lucide-react';

/** Original per-adapter marks (no third-party logos), tinted with the adapter colour. */
export function AgentIcon({ adapterId, size = 15 }: { adapterId: string; size?: number }) {
  if (adapterId === 'opencode')
    return <Braces size={size} strokeWidth={2.2} className="shrink-0 text-agent-opencode" aria-hidden />;
  if (adapterId === 'claude')
    return <MessageSquareCode size={size} strokeWidth={2} className="shrink-0 text-agent-claude" aria-hidden />;
  return <SquareTerminal size={size} strokeWidth={2} className="shrink-0 text-agent-custom" aria-hidden />;
}

export function agentLabel(adapterId: string, command?: string | null): string {
  if (adapterId === 'opencode') return 'OpenCode';
  if (adapterId === 'claude') return 'Claude Code';
  return command
    ? command
        .split(/[\\/]/)
        .pop()!
        .replace(/\.(exe|cmd|bat)$/i, '')
    : 'Custom';
}

export const AGENT_COLOR: Record<string, string> = {
  opencode: 'var(--agent-opencode)',
  custom: 'var(--agent-custom)',
  claude: 'var(--agent-claude)',
};
