// "agentbase" MCP server: a dependency-free stdio JSON-RPC bridge spawned by agent CLIs (one per
// session). It forwards tool calls to AgentBase's local gateway, authenticated with the session's
// own token, so an agent can only act as itself. Environment: AGENTBASE_TEAM_URL, AGENTBASE_TEAM_TOKEN.
import { createInterface } from 'node:readline';

const URL_BASE = process.env.AGENTBASE_TEAM_URL ?? '';
const TOKEN = process.env.AGENTBASE_TEAM_TOKEN ?? '';
const PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'list_sessions',
    description: 'List the agent sessions in your AgentBase workspace (name, status, task, lead).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_message',
    description: 'Send a short message to a teammate session (by name, e.g. "opencode 02"). Delivered when it is idle.',
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string', description: 'Session name' }, text: { type: 'string' } },
      required: ['to', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_messages',
    description: 'Read your unread team messages.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'assign_task',
    description: 'Create a task on the team board and optionally assign it to a teammate session.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Session name, or empty for unassigned' },
        title: { type: 'string' },
        details: { type: 'string' },
      },
      required: ['title', 'details'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_result',
    description: 'Mark a task assigned to you as done, with a short summary of the result.',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' }, summary: { type: 'string' } },
      required: ['task_id', 'summary'],
      additionalProperties: false,
    },
  },
];

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (!URL_BASE || !TOKEN)
    throw new Error('AgentBase team bridge is not configured (missing AGENTBASE_TEAM_URL/AGENTBASE_TEAM_TOKEN).');
  const res = await fetch(`${URL_BASE}/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(args ?? {}),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: unknown; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return typeof body.result === 'string' ? body.result : JSON.stringify(body.result, null, 2);
}

export async function handle(msg: {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}): Promise<unknown> {
  const { id, method, params } = msg;
  if (id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params?.protocolVersion as string) ?? PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'agentbase', version: '1.0.0' },
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    case 'tools/call': {
      const name = String(params?.name ?? '');
      if (!TOOLS.some((t) => t.name === name))
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${name}` } };
      try {
        const text = await callTool(name, (params?.arguments as Record<string, unknown>) ?? {});
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: (err as Error).message }], isError: true },
        };
      }
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

if (process.env.AGENTBASE_BRIDGE_MAIN !== '0') {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    void handle(msg).then((r) => r && send(r));
  });
  rl.on('close', () => process.exit(0));
}
