// Claude Code adapter: runs the official, unmodified `claude` CLI in a terminal card.
//
// Sign-in stays entirely inside Claude Code. The user signs in with their own Claude account
// (`claude auth login`, run visibly in a terminal card) and Claude Code keeps its own
// credentials; AgentBase never reads, copies or stores them. Facts verified against the
// official docs on 2026-11-30:
//   https://code.claude.com/docs/en/authentication.md   (auth login/status, precedence)
//   https://code.claude.com/docs/en/legal-and-compliance.md (signing in to the unmodified
//     binary with your own subscription is allowed; credentials must not be intermediated)
//   https://code.claude.com/docs/en/cli-reference.md   (--resume, --continue, --mcp-config)
// Because subscription credentials may not be routed through other software, Claude Code
// sessions do not use AgentBase's gateway and are not driven headlessly.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, toSpawnSpec, which } from '../util/exec';
import type { AdapterDetection, AgentAdapter, LaunchContext, LaunchSpec, McpServerSpec, SkillDir } from './types';

/**
 * Inherited variables that would make Claude Code bill an API key (or another credential)
 * instead of the account the user signed in with. Removed for Claude Code sessions.
 */
const EOL_PARA = '\n\n';

export const CLAUDE_UNSET_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

export interface ClaudeAuthStatus {
  installed: boolean;
  loggedIn: boolean;
  /** none | claude.ai | oauth_token | api_key | api_key_helper | third_party */
  method?: string;
  plan?: string;
  email?: string;
  expiresAt?: string;
  error?: string;
}

/** Parses `claude auth status` JSON (pure, unit-tested). Only non-secret fields are kept. */
export function parseClaudeAuthStatus(stdout: string, code: number): Omit<ClaudeAuthStatus, 'installed'> {
  try {
    const j = JSON.parse(stdout.slice(stdout.indexOf('{'))) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return {
      loggedIn: j.loggedIn === true && code === 0,
      method: str(j.authMethod),
      plan: str(j.planTier) ?? str(j.subscriptionType),
      email: str(j.email),
      expiresAt: str(j.loginExpiresAt),
    };
  } catch {
    return { loggedIn: false, error: stdout.trim().slice(0, 200) || `claude auth status exited with ${code}` };
  }
}

/** Claude Code's --mcp-config format for AgentBase's MCP servers (pure, unit-tested). */
export function buildClaudeMcpConfig(servers: McpServerSpec[]): { mcpServers: Record<string, unknown> } {
  // Secrets are referenced as `{env:NAME}` (OpenCode syntax) so they never land in a config
  // file; Claude Code expands `${NAME}` instead.
  const refs = (o: Record<string, string> | undefined) =>
    o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.replace(/\{env:([A-Za-z0-9_]+)\}/g, '${$1}')]));
  const out: Record<string, unknown> = {};
  for (const s of servers) {
    if (!s.enabled) continue;
    if (s.type === 'local' && s.command?.length) {
      const [command, ...args] = s.command;
      out[s.name] = { type: 'stdio', command, args, ...(s.environment ? { env: refs(s.environment) } : {}) };
    } else if (s.type === 'remote' && s.url) {
      out[s.name] = { type: 'http', url: s.url, ...(s.headers ? { headers: refs(s.headers) } : {}) };
    }
  }
  return { mcpServers: out };
}

export class ClaudeCodeAdapter implements AgentAdapter {
  id = 'claude';
  label = 'Claude Code';
  namePrefix = 'claude';
  usesGateway = false;
  install = {
    command: 'npm',
    args: ['install', '-g', '@anthropic-ai/claude-code'],
    description: 'Installs Claude Code (npm package "@anthropic-ai/claude-code") globally with npm.',
  };
  // Claude Code's permission and choice prompts (matched on the latest quiet output burst).
  waitingPatterns = [
    /\bdo you want to (proceed|make this edit|create|run|allow|overwrite)\b[^\n]*\?/i,
    /❯\s*1\.\s*Yes\b/,
    /\b1\.\s*Yes\b[\s\S]{0,200}\b(2\.|No\b)/,
    /\[y\/n\]|\(y\/n\)/i,
    // Selection prompts (folder trust, choices): "Enter to confirm · Esc to cancel".
    /\benter to confirm\b/i,
  ];

  private cached: AdapterDetection | null = null;

  async detect(force = false): Promise<AdapterDetection> {
    if (this.cached && !force) return this.cached;
    const path = which('claude');
    if (!path) return (this.cached = { installed: false });
    const res = await run(path, ['--version'], { timeoutMs: 15_000 });
    const m = (res.stdout + res.stderr).match(/(\d+)\.(\d+)\.(\d+)/);
    this.cached = {
      installed: true,
      path,
      ...(m ? { version: m[0], major: Number(m[1]) } : {}),
      ...(res.code !== 0 ? { error: res.stderr.slice(0, 300) } : {}),
    };
    return this.cached;
  }

  /** Whether the user is signed in (runs `claude auth status`; nothing secret is returned). */
  async authStatus(): Promise<ClaudeAuthStatus> {
    const det = await this.detect();
    if (!det.installed || !det.path) return { installed: false, loggedIn: false };
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (CLAUDE_UNSET_ENV.includes(k.toUpperCase())) delete env[k];
    const res = await run(det.path, ['auth', 'status'], { timeoutMs: 20_000, env });
    return { installed: true, ...parseClaudeAuthStatus(res.stdout, res.code) };
  }

  async launch(ctx: LaunchContext): Promise<LaunchSpec> {
    const det = await this.detect();
    if (!det.installed || !det.path)
      throw new Error('Claude Code is not installed (binary "claude" not found on PATH).');
    const args: string[] = [];
    if (ctx.resume) args.push('--continue');

    let configPath: string | undefined;
    const mcp = buildClaudeMcpConfig(ctx.mcpServers);
    if (Object.keys(mcp.mcpServers).length) {
      mkdirSync(ctx.sessionDir, { recursive: true });
      configPath = join(ctx.sessionDir, 'claude-mcp.json');
      writeFileSync(configPath, JSON.stringify(mcp, null, 2), { mode: 0o600 });
      args.push('--mcp-config', configPath);
    }

    // Team instructions (and other AgentBase instruction files) go in as an appended system
    // prompt: Claude Code reads it like its own CLAUDE.md, and nothing is written to the project.
    const texts = ctx.instructions.filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8').trim());
    if (texts.length) {
      mkdirSync(ctx.sessionDir, { recursive: true });
      const file = join(ctx.sessionDir, 'claude-instructions.md');
      writeFileSync(file, texts.join(EOL_PARA), 'utf8');
      args.push('--append-system-prompt-file', file);
    }

    const spec = toSpawnSpec(det.path, args);
    return {
      file: spec.file,
      args: spec.args,
      verbatim: spec.verbatim,
      cwd: ctx.workspace.worktreePath ?? ctx.project.path,
      // Claude Code cannot replace its own executable while other instances run (Windows
      // locks it), so updating from here only fails noisily; it still updates elsewhere.
      env: { ...ctx.env, AGENTBASE_SESSION_ID: ctx.session.id, DISABLE_AUTOUPDATER: '1' },
      unsetEnv: CLAUDE_UNSET_ENV,
      display: ['claude', ...args].join(' '),
      ...(configPath ? { configPath } : {}),
    };
  }

  skillDirs(projectPath: string, home: string): SkillDir[] {
    return [
      { scope: 'project', source: 'claude', path: join(projectPath, '.claude', 'skills') },
      { scope: 'global', source: 'claude', path: join(home, '.claude', 'skills') },
    ];
  }
}
