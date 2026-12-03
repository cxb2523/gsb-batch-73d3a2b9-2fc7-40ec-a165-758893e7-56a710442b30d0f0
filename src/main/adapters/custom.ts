// "Custom command" adapter: runs any program the user names, with argument arrays (no shell).
import { toSpawnSpec, which } from '../util/exec';
import type { AdapterDetection, AgentAdapter, LaunchContext, LaunchSpec, SkillDir } from './types';

export class CustomAdapter implements AgentAdapter {
  id = 'custom';
  label = 'Custom command';
  namePrefix = 'shell';
  usesGateway = false;
  waitingPatterns = [/\[y\/n\]|\(y\/n\)/i, /\bpress enter\b/i, /\bcontinue\?\s*$/im];

  async detect(): Promise<AdapterDetection> {
    return { installed: true };
  }

  async launch(ctx: LaunchContext): Promise<LaunchSpec> {
    const command = ctx.session.command?.trim();
    if (!command) throw new Error('Custom session has no command');
    const resolved = which(command);
    if (!resolved) throw new Error(`Command not found on PATH: ${command}`);
    const spec = toSpawnSpec(resolved, ctx.session.args);
    const env: Record<string, string> = { ...ctx.env, AGENTBASE_SESSION_ID: ctx.session.id };
    if (ctx.gateway) {
      // Offered for OpenAI-compatible tools that honour these variables; the value is a gateway token.
      env.OPENAI_BASE_URL = ctx.gateway.baseURL;
      env.OPENAI_API_KEY = ctx.gateway.token;
    }
    return {
      file: spec.file,
      args: spec.args,
      verbatim: spec.verbatim,
      cwd: ctx.workspace.worktreePath ?? ctx.project.path,
      env,
      display: [command, ...ctx.session.args].join(' '),
    };
  }

  skillDirs(): SkillDir[] {
    return [];
  }
}

export function defaultShell(): { command: string; args: string[] } {
  if (process.platform === 'win32') return { command: 'powershell.exe', args: ['-NoLogo'] };
  return { command: process.env.SHELL || '/bin/bash', args: ['-l'] };
}
