// SKILL.md parsing, validation and risk flags (pure, unit-tested).
// Rules from https://opencode.ai/v1/docs/skills (verified 2026-11-30): `name` and `description`
// are required; name is 1–64 chars of lowercase letters/digits with single hyphens and must
// match the folder name; description is 1–1024 chars. (OpenCode V2 only recommends these.)
import { parse as parseYaml } from 'yaml';

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function parseFrontmatter(text: string): {
  data: Record<string, unknown> | null;
  body: string;
  error: string | null;
} {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: null, body: text, error: 'Missing YAML frontmatter (--- … ---) at the top of SKILL.md' };
  try {
    const data = parseYaml(m[1]!) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return { data: null, body: text.slice(m[0].length), error: 'Frontmatter must be a YAML mapping' };
    return { data: data as Record<string, unknown>, body: text.slice(m[0].length), error: null };
  } catch (err) {
    return { data: null, body: text, error: `Invalid YAML frontmatter: ${(err as Error).message.split('\n')[0]}` };
  }
}

export function validateSkill(
  folderName: string,
  text: string,
): { errors: string[]; warnings: string[]; name: string | null; description: string | null } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { data, error } = parseFrontmatter(text);
  if (error) return { errors: [error], warnings, name: null, description: null };
  const name = typeof data!.name === 'string' ? data!.name : null;
  const description = typeof data!.description === 'string' ? data!.description : null;
  if (!name) errors.push('Frontmatter is missing `name`');
  else {
    if (name.length < 1 || name.length > 64) errors.push('`name` must be 1–64 characters');
    if (!SKILL_NAME.test(name)) errors.push('`name` must be lowercase letters and digits separated by single hyphens');
    if (name !== folderName) errors.push(`\`name\` ("${name}") must match its folder name ("${folderName}")`);
  }
  if (!description) errors.push('Frontmatter is missing `description`');
  else if (description.length > 1024) errors.push('`description` must be at most 1024 characters');
  if (!SKILL_NAME.test(folderName)) warnings.push('Folder name is not a valid skill name');
  for (const k of Object.keys(data!)) {
    if (!['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'].includes(k))
      warnings.push(`Unknown frontmatter field \`${k}\``);
  }
  return { errors, warnings, name, description };
}

const RISKS: [RegExp, string][] = [
  [/```(?:bash|sh|shell|zsh|powershell|pwsh|cmd|bat|console)\b/i, 'contains shell code blocks'],
  [
    /\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n]*\|\s*(sh|bash|iex|python|node)\b/i,
    'downloads and pipes into an interpreter',
  ],
  [/\brm\s+-[a-z]*r[a-z]*f|\bRemove-Item\b[^\n]*-Recurse|\bdel\s+\/[sq]/i, 'contains recursive delete commands'],
  [/\b(chmod\s+\+x|sudo\b|Set-ExecutionPolicy)/i, 'changes permissions or elevates privileges'],
  [/\b(ssh-keygen|\.ssh\/|id_rsa|AWS_SECRET|GITHUB_TOKEN|api[_-]?key)\b/i, 'mentions credentials or keys'],
  [/\b(npx|pip install|npm i(nstall)?|cargo install|go install)\b/i, 'installs or runs packages'],
];

/** Flags for untrusted skills: scripts, shell commands and other risky instructions. */
export function riskFlags(skillMd: string, files: string[]): string[] {
  const flags: string[] = [];
  const scripts = files.filter((f) => f.startsWith('scripts/'));
  if (scripts.length) flags.push(`bundles ${scripts.length} script file${scripts.length === 1 ? '' : 's'} (scripts/)`);
  const exec = files.filter(
    (f) => /\.(sh|bash|ps1|bat|cmd|exe|py|js|mjs|ts|rb|pl)$/i.test(f) && !f.startsWith('scripts/'),
  );
  if (exec.length) flags.push(`contains executable files outside scripts/: ${exec.slice(0, 5).join(', ')}`);
  for (const [re, label] of RISKS) if (re.test(skillMd)) flags.push(`SKILL.md ${label}`);
  return flags;
}

export function skillTemplate(name: string, description: string): string {
  return `---
name: ${name}
description: ${description.replace(/\n/g, ' ')}
---

# ${name}

## When to use this skill

Describe the situations where the agent should load this skill.

## Instructions

1. Step-by-step guidance for the agent.
2. Reference files in \`references/\` when helpful.

## Notes

- Scripts in \`scripts/\` are never run automatically by AgentBase. The agent asks before running them.
`;
}
