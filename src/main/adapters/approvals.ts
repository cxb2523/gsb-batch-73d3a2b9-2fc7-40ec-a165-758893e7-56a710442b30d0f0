// Detect when an agent's own approval prompts are switched off, so AgentBase can show a visible
// warning. Looks at CLI flags and OpenCode's documented permission settings.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BYPASS_FLAGS = /^--(auto|yolo|dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|full-auto)$/;

export function flagsDisableApprovals(args: string[]): string | null {
  const f = args.find((a) => BYPASS_FLAGS.test(a));
  return f ? `launched with ${f}` : null;
}

/** Strip // and /* *\/ comments and trailing commas (JSONC) outside of strings. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'));
}

/** OpenCode V1 `permission: "allow"` / `{ "*": "allow" }`, or V2 `permissions: [{action:"*", effect:"allow"}]`. */
export function configDisablesApprovals(cfg: unknown): boolean {
  if (!cfg || typeof cfg !== 'object') return false;
  const c = cfg as { permission?: unknown; permissions?: unknown };
  if (c.permission === 'allow') return true;
  if (c.permission && typeof c.permission === 'object') {
    const p = c.permission as Record<string, unknown>;
    if (p['*'] === 'allow' && (p.bash === undefined || p.bash === 'allow')) return true;
  }
  if (Array.isArray(c.permissions)) {
    return c.permissions.some(
      (r) =>
        r &&
        typeof r === 'object' &&
        (r as { action?: unknown }).action === '*' &&
        (r as { effect?: unknown }).effect === 'allow' &&
        !(r as { resource?: unknown }).resource,
    );
  }
  return false;
}

export function opencodeApprovalsOff(projectPath: string, args: string[]): string | null {
  const flag = flagsDisableApprovals(args);
  if (flag) return flag;
  const files = [
    join(projectPath, 'opencode.json'),
    join(projectPath, 'opencode.jsonc'),
    join(projectPath, '.opencode', 'opencode.json'),
    join(homedir(), '.config', 'opencode', 'opencode.json'),
    join(homedir(), '.config', 'opencode', 'opencode.jsonc'),
  ];
  for (const f of files) {
    if (!existsSync(f)) continue;
    try {
      if (configDisablesApprovals(parseJsonc(readFileSync(f, 'utf8')))) return `permissions set to "allow" in ${f}`;
    } catch {
      /* unreadable config: OpenCode will report it */
    }
  }
  if (process.env.OPENCODE_PERMISSION) {
    try {
      if (configDisablesApprovals({ permission: JSON.parse(process.env.OPENCODE_PERMISSION) }))
        return 'OPENCODE_PERMISSION allows everything';
    } catch {
      /* ignore */
    }
  }
  return null;
}
