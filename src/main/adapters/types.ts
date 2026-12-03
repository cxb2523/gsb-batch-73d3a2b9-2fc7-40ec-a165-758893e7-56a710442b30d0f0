import type { Project, Session, Workspace } from '@shared/types';

export interface AdapterDetection {
  installed: boolean;
  path?: string;
  version?: string;
  /** Major version, when the adapter cares (OpenCode V1 vs V2 differ in config format). */
  major?: number;
  error?: string;
}

/** OpenAI-compatible endpoint (the local gateway) an agent should talk to. */
export interface GatewayTarget {
  baseURL: string;
  token: string; // per-session gateway token, NOT a provider API key
  providerId: string; // id used inside the agent's config
  providerName: string;
  defaultModel: string | null;
  models: string[];
}

export interface McpServerSpec {
  name: string;
  type: 'local' | 'remote';
  command?: string[];
  environment?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
}

export type SkillPermission = 'allow' | 'deny' | 'ask';

export interface LaunchContext {
  session: Session;
  project: Project;
  workspace: Workspace;
  /** Per-session directory in app temp space for generated config (never inside the project). */
  sessionDir: string;
  resume: boolean;
  gateway: GatewayTarget | null;
  mcpServers: McpServerSpec[];
  skillPermissions: { pattern: string; permission: SkillPermission; agent?: string }[];
  /** Extra environment for the agent process (e.g. MCP secrets referenced as {env:NAME}). */
  env: Record<string, string>;
  /** Instruction files/globs for the agent (project memory, team instructions). */
  instructions: string[];
}

export interface LaunchSpec {
  file: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  /** Windows: pass args to the PTY as one pre-quoted command line (cmd.exe shims). */
  verbatim?: boolean;
  /** Human-readable description of what will run (shown in the UI, never contains secrets). */
  display: string;
  /** Generated config written for transparency (path), if any. */
  configPath?: string;
  /** "provider/model" the generated config selects (e.g. the gateway's auto model). */
  defaultModel?: string;
  /** Inherited environment variables to remove for this agent. */
  unsetEnv?: string[];
}

export interface SkillDir {
  scope: 'project' | 'global';
  source: 'opencode' | 'claude' | 'agents';
  path: string;
}

export interface AgentAdapter {
  id: string;
  label: string;
  /** Prefix for generated session names, e.g. "opencode" -> "opencode 01". */
  namePrefix: string;
  detect(force?: boolean): Promise<AdapterDetection>;
  install?: { command: string; args: string[]; description: string };
  launch(ctx: LaunchContext): Promise<LaunchSpec>;
  /** Patterns (applied to ANSI-stripped recent output) meaning "the agent waits for the user". */
  waitingPatterns: RegExp[];
  skillDirs(projectPath: string, home: string): SkillDir[];
  /** Whether the adapter honours the gateway (custom commands may not). */
  usesGateway: boolean;
  /** "chat": AgentBase renders a native chat on top of a headless server; default "terminal". */
  ui?: 'terminal' | 'chat';
  serverLaunch?(ctx: LaunchContext, port: number): Promise<LaunchSpec>;
}
