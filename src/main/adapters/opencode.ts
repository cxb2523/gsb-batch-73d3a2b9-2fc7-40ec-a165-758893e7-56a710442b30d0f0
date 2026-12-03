// OpenCode adapter. Facts verified against the official docs on 2026-11-30:
//   V1 (npm `opencode-ai`): https://opencode.ai/v1/docs/{config,providers,mcp-servers,permissions,skills,cli}
//   V2 (npm `@opencode/cli`): https://opencode.ai/docs/{config,providers,mcp-servers,permissions,skills}
// Both install a binary named `opencode` and read OPENCODE_CONFIG_CONTENT (V1: documented;
// V2: present in packages/cli/src/server-process.ts). The generated config never contains a
// provider API key: it points at the local gateway with a per-session gateway token.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, toSpawnSpec, which } from '../util/exec';
import type { AdapterDetection, AgentAdapter, LaunchContext, LaunchSpec, SkillDir } from './types';

export function parseOpencodeVersion(out: string): { version?: string; major?: number } {
  const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return {};
  return { version: m[0], major: Number(m[1]) };
}

/** Build the OpenCode config object for this session (pure, unit-tested). */
export function buildOpencodeConfig(ctx: LaunchContext, major: number): Record<string, unknown> {
  const v2 = major >= 2;
  const cfg: Record<string, unknown> = { $schema: 'https://opencode.ai/config.json' };
  const gw = ctx.gateway;

  if (gw) {
    const models = Object.fromEntries(
      (gw.models.length ? gw.models : gw.defaultModel ? [gw.defaultModel] : []).map((m) => [m, { name: m }]),
    );
    if (v2) {
      cfg.providers = {
        [gw.providerId]: {
          name: gw.providerName,
          package: 'aisdk:@ai-sdk/openai-compatible',
          settings: { baseURL: gw.baseURL, apiKey: gw.token },
          models,
        },
      };
    } else {
      cfg.provider = {
        [gw.providerId]: {
          npm: '@ai-sdk/openai-compatible',
          name: gw.providerName,
          options: { baseURL: gw.baseURL, apiKey: gw.token },
          models,
        },
      };
    }
    if (gw.defaultModel) cfg.model = `${gw.providerId}/${gw.defaultModel}`;
  }

  if (ctx.mcpServers.length) {
    const servers = Object.fromEntries(
      ctx.mcpServers.map((s) => {
        const base =
          s.type === 'local'
            ? { type: 'local', command: s.command ?? [], ...(s.environment ? { environment: s.environment } : {}) }
            : { type: 'remote', url: s.url, ...(s.headers ? { headers: s.headers } : {}) };
        return [s.name, v2 ? { ...base, disabled: !s.enabled } : { ...base, enabled: s.enabled }];
      }),
    );
    cfg.mcp = v2 ? { servers } : servers;
  }

  if (ctx.skillPermissions.length) {
    if (v2) {
      cfg.permissions = ctx.skillPermissions
        .filter((p) => !p.agent)
        .map((p) => ({ action: 'skill', resource: p.pattern, effect: p.permission }));
      const perAgent = ctx.skillPermissions.filter((p) => p.agent);
      if (perAgent.length) {
        const agents: Record<string, { permissions: unknown[] }> = {};
        for (const p of perAgent) {
          (agents[p.agent!] ??= { permissions: [] }).permissions.push({
            action: 'skill',
            resource: p.pattern,
            effect: p.permission,
          });
        }
        cfg.agents = agents;
      }
    } else {
      const skill: Record<string, string> = {};
      const agent: Record<string, { permission: { skill: Record<string, string> } }> = {};
      for (const p of ctx.skillPermissions) {
        if (p.agent) (agent[p.agent] ??= { permission: { skill: {} } }).permission.skill[p.pattern] = p.permission;
        else skill[p.pattern] = p.permission;
      }
      if (Object.keys(skill).length) cfg.permission = { skill };
      if (Object.keys(agent).length) cfg.agent = agent;
    }
  }

  if (ctx.instructions.length) cfg.instructions = ctx.instructions;
  return cfg;
}

export class OpenCodeAdapter implements AgentAdapter {
  id = 'opencode';
  label = 'OpenCode';
  namePrefix = 'opencode';
  usesGateway = true;
  install = {
    command: 'npm',
    args: ['install', '-g', 'opencode-ai'],
    description: 'Installs OpenCode (V1, npm package "opencode-ai") globally with npm.',
  };
  // Matched only against the latest output burst before the terminal went quiet. They target
  // prompt UI (button rows, y/n questions), not prose that merely mentions "allow".
  waitingPatterns = [
    /\bpermission required\b/i,
    /\ballow once\b[\s\S]{0,120}\b(reject|deny)\b/i,
    /\bdo you want to (proceed|continue|run|allow)\b[^\n]*\?/i,
    /\[y\/n\]|\(y\/n\)/i,
  ];

  private cached: AdapterDetection | null = null;

  async detect(force = false): Promise<AdapterDetection> {
    if (this.cached && !force) return this.cached;
    const path = which('opencode');
    if (!path) return (this.cached = { installed: false });
    const res = await run(path, ['--version'], { timeoutMs: 15_000 });
    const v = parseOpencodeVersion(res.stdout + res.stderr);
    this.cached = { installed: true, path, ...v, ...(res.code !== 0 ? { error: res.stderr.slice(0, 300) } : {}) };
    return this.cached;
  }

  async launch(ctx: LaunchContext): Promise<LaunchSpec> {
    const det = await this.detect();
    if (!det.installed || !det.path)
      throw new Error('OpenCode is not installed (binary "opencode" not found on PATH).');
    const major = det.major ?? 1;
    const cfg = buildOpencodeConfig(ctx, major);
    mkdirSync(ctx.sessionDir, { recursive: true });
    const configPath = join(ctx.sessionDir, 'opencode.json');
    writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });

    const args: string[] = [];
    if (major >= 2) args.push('--standalone'); // private server so per-session env/config apply
    if (ctx.resume) {
      if (ctx.session.resumeRef) args.push('--session', ctx.session.resumeRef);
      else args.push('--continue');
    }
    if (major < 2 && typeof cfg.model === 'string') args.push('--model', cfg.model);

    const spec = toSpawnSpec(det.path, args);
    return {
      file: spec.file,
      args: spec.args,
      verbatim: spec.verbatim,
      cwd: ctx.workspace.worktreePath ?? ctx.project.path,
      env: {
        ...ctx.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg),
        AGENTBASE_SESSION_ID: ctx.session.id,
      },
      display: ['opencode', ...args].join(' '),
      configPath,
    };
  }

  ui = 'chat' as const;

  /**
   * Headless mode for AgentBase's native chat: `opencode serve` (verified with 1.19.6) on a
   * loopback port, with the same generated config as the terminal launch.
   */
  async serverLaunch(ctx: LaunchContext, port: number): Promise<LaunchSpec> {
    const det = await this.detect();
    if (!det.installed || !det.path)
      throw new Error('OpenCode is not installed (binary "opencode" not found on PATH).');
    const major = det.major ?? 1;
    const cfg = buildOpencodeConfig(ctx, major);
    mkdirSync(ctx.sessionDir, { recursive: true });
    const configPath = join(ctx.sessionDir, 'opencode.json');
    writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    const args = ['serve', '--port', String(port), '--hostname', '127.0.0.1'];
    const spec = toSpawnSpec(det.path, args);
    return {
      file: spec.file,
      args: spec.args,
      verbatim: spec.verbatim,
      cwd: ctx.workspace.worktreePath ?? ctx.project.path,
      env: { ...ctx.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg), AGENTBASE_SESSION_ID: ctx.session.id },
      display: ['opencode', ...args].join(' '),
      configPath,
      defaultModel: typeof cfg.model === 'string' ? cfg.model : undefined,
    };
  }

  skillDirs(projectPath: string, home: string): SkillDir[] {
    return [
      { scope: 'project', source: 'opencode', path: join(projectPath, '.opencode', 'skills') },
      { scope: 'project', source: 'claude', path: join(projectPath, '.claude', 'skills') },
      { scope: 'project', source: 'agents', path: join(projectPath, '.agents', 'skills') },
      { scope: 'global', source: 'opencode', path: join(home, '.config', 'opencode', 'skills') },
      { scope: 'global', source: 'claude', path: join(home, '.claude', 'skills') },
      { scope: 'global', source: 'agents', path: join(home, '.agents', 'skills') },
    ];
  }
}
