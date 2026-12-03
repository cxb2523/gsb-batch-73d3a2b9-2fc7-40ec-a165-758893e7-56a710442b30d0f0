// MCP server management. Entries are written into each session's generated agent config.
// Secret env/header values are encrypted (safeStorage) and never written into any config file:
// the config references them as {env:AGENTBASE_MCP_…} and the value is only placed in the agent
// process environment.
import { randomUUID } from 'node:crypto';
import { INTERNAL_MCP_NAME } from '@shared/config';
import type { McpCheck, McpServer } from '@shared/types';
import type { McpServerSpec } from '../adapters/types';
import type { DB } from '../db/connection';
import { registerSecret } from '../log/redact';
import { getCipher } from '../providers/secrets';

interface Row {
  id: string;
  project_id: string | null;
  name: string;
  type: 'local' | 'remote';
  command_json: string;
  url: string | null;
  env_json: string;
  headers_json: string;
  secret_keys_json: string;
  enabled: number;
  preset: string | null;
}

const j = <T>(s: string, f: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return f;
  }
};

export const MCP_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/;

export class McpStore {
  constructor(private db: DB) {}

  private map(r: Row): McpServer {
    const set = (this.db.prepare('SELECT key FROM mcp_secrets WHERE server_id = ?').all(r.id) as { key: string }[]).map(
      (x) => x.key,
    );
    return {
      id: r.id,
      projectId: r.project_id,
      name: r.name,
      type: r.type,
      command: j(r.command_json, []),
      url: r.url,
      env: j(r.env_json, {}),
      headers: j(r.headers_json, {}),
      secretKeys: j(r.secret_keys_json, []),
      secretsSet: set,
      enabled: !!r.enabled,
      preset: r.preset,
    };
  }

  /** Global servers plus the project's own. */
  list(projectId?: string | null): McpServer[] {
    const rows = (
      projectId
        ? this.db
            .prepare('SELECT * FROM mcp_servers WHERE project_id IS NULL OR project_id = ? ORDER BY created_at')
            .all(projectId)
        : this.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at').all()
    ) as Row[];
    return rows.map((r) => this.map(r));
  }

  get(id: string): McpServer | undefined {
    const r = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
    return r && this.map(r);
  }

  upsert(s: Omit<McpServer, 'id' | 'secretsSet'> & { id?: string }): McpServer {
    if (!MCP_NAME.test(s.name)) throw new Error('Name: letters, digits, "-" and "_" only');
    if (s.name === INTERNAL_MCP_NAME)
      throw new Error(`"${INTERNAL_MCP_NAME}" is reserved for the built-in agent-team server`);
    if (s.type === 'local' && !s.command.length) throw new Error('A local server needs a command');
    if (s.type === 'remote' && !s.url) throw new Error('A remote server needs a URL');
    const id = s.id ?? randomUUID();
    const exists = !!this.get(id);
    const vals = [
      s.projectId,
      s.name,
      s.type,
      JSON.stringify(s.command),
      s.url,
      JSON.stringify(s.env),
      JSON.stringify(s.headers),
      JSON.stringify(s.secretKeys),
      s.enabled ? 1 : 0,
      s.preset,
    ];
    if (exists) {
      this.db
        .prepare(
          'UPDATE mcp_servers SET project_id=?, name=?, type=?, command_json=?, url=?, env_json=?, headers_json=?, secret_keys_json=?, enabled=?, preset=? WHERE id=?',
        )
        .run(...vals, id);
    } else {
      this.db
        .prepare(
          'INSERT INTO mcp_servers (project_id, name, type, command_json, url, env_json, headers_json, secret_keys_json, enabled, preset, id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(...vals, id, Date.now());
    }
    return this.get(id)!;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  }

  setEnabled(id: string, enabled: boolean): void {
    this.db.prepare('UPDATE mcp_servers SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }

  setSecret(id: string, key: string, value: string): void {
    const s = this.get(id);
    if (!s || !s.secretKeys.includes(key)) throw new Error('Unknown secret field');
    this.db
      .prepare(
        'INSERT INTO mcp_secrets (server_id, key, ciphertext) VALUES (?,?,?) ON CONFLICT(server_id, key) DO UPDATE SET ciphertext = excluded.ciphertext',
      )
      .run(id, key, getCipher().encryptString(value));
    registerSecret(value);
  }

  secret(id: string, key: string): string | null {
    const r = this.db.prepare('SELECT ciphertext FROM mcp_secrets WHERE server_id = ? AND key = ?').get(id, key) as
      { ciphertext: Buffer } | undefined;
    if (!r) return null;
    const v = getCipher().decryptString(r.ciphertext);
    registerSecret(v);
    return v;
  }
}

const envName = (serverName: string, key: string) =>
  `AGENTBASE_MCP_${serverName}_${key.replace(/^(env|header):/, '')}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');

/**
 * Build agent-config entries for enabled servers. Returns the specs plus the extra process
 * environment that carries secret values (referenced from the config as {env:NAME}).
 */
export function buildMcpSpecs(
  store: McpStore,
  servers: McpServer[],
  projectPath: string,
): { specs: McpServerSpec[]; env: Record<string, string> } {
  const specs: McpServerSpec[] = [];
  const env: Record<string, string> = {};
  for (const s of servers.filter((x) => x.enabled)) {
    const environment: Record<string, string> = { ...s.env };
    const headers: Record<string, string> = { ...s.headers };
    for (const key of s.secretKeys) {
      const value = store.secret(s.id, key);
      if (value === null) continue;
      const name = envName(s.name, key);
      env[name] = value;
      if (key.startsWith('env:')) environment[key.slice(4)] = `{env:${name}}`;
      else headers[key.slice(7)] = `{env:${name}}`;
    }
    specs.push(
      s.type === 'local'
        ? {
            name: s.name,
            type: 'local',
            command: s.command.map((a) => a.replace('{project}', projectPath)),
            ...(Object.keys(environment).length ? { environment } : {}),
            enabled: true,
          }
        : {
            name: s.name,
            type: 'remote',
            url: s.url ?? '',
            ...(Object.keys(headers).length ? { headers } : {}),
            enabled: true,
          },
    );
  }
  return { specs, env };
}

/**
 * Health check: a real MCP handshake (initialize + tools/list). Only run when the user clicks
 * "Check", after seeing the exact command, because it starts the server process.
 */
export async function checkServer(store: McpStore, s: McpServer, cwd: string): Promise<McpCheck> {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const client = new Client({ name: 'agentbase-health-check', version: '1.0.0' });
  const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Timed out after 30 s')), 30_000));
  try {
    if (s.type === 'local') {
      const { StdioClientTransport, getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js');
      const { which } = await import('../util/exec');
      const env: Record<string, string> = { ...getDefaultEnvironment(), ...s.env };
      for (const key of s.secretKeys.filter((k) => k.startsWith('env:'))) {
        const v = store.secret(s.id, key);
        if (v !== null) env[key.slice(4)] = v;
      }
      const [cmd, ...args] = s.command.map((a) => a.replace('{project}', cwd));
      const resolved = which(cmd!) ?? cmd!;
      const transport = new StdioClientTransport({ command: resolved, args, env, cwd, stderr: 'pipe' });
      await Promise.race([client.connect(transport), timeout]);
    } else {
      const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
      const headers: Record<string, string> = { ...s.headers };
      for (const key of s.secretKeys.filter((k) => k.startsWith('header:'))) {
        const v = store.secret(s.id, key);
        if (v !== null) headers[key.slice(7)] = v;
      }
      const transport = new StreamableHTTPClientTransport(new URL(s.url!), { requestInit: { headers } });
      await Promise.race([client.connect(transport), timeout]);
    }
    const tools = await Promise.race([client.listTools(), timeout]);
    const names = tools.tools.map((t) => t.name);
    return { ok: true, tools: names, message: `Healthy: ${names.length} tool${names.length === 1 ? '' : 's'}` };
  } catch (err) {
    return { ok: false, tools: [], message: (err as Error).message.slice(0, 400) };
  } finally {
    await client.close().catch(() => undefined);
  }
}
