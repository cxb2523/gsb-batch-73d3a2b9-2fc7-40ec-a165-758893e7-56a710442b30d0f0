// Skills manager: discover, validate, preview-then-install (never executes anything from a
// skill), create from a template, and map allow/ask/deny permissions into agent configs.
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import type {
  SkillInfo,
  SkillInstallPreview,
  SkillPermissionRule,
  SkillPermissionValue,
  SkillRef,
  SkillScope,
  SkillSource,
} from '@shared/types';
import { OpenCodeAdapter } from '../adapters/opencode';
import type { DB } from '../db/connection';
import { consumeConfirm, issueConfirm } from '../services/confirm';
import { isInside } from '../services/projectGuard';
import { run } from '../util/exec';
import { riskFlags, SKILL_NAME, skillTemplate, validateSkill } from './validate';

const adapter = new OpenCodeAdapter();
const MAX_FILES = 300;
const MAX_PREVIEW = 20 * 1024;

export function skillRoots(projectPath: string | null): { scope: SkillScope; source: SkillSource; path: string }[] {
  return adapter.skillDirs(projectPath ?? '', homedir()).filter((d) => d.scope === 'global' || projectPath);
}

/** Resolve a skill folder from its reference (never from a renderer-supplied path). */
export function skillDir(ref: SkillRef, projectPath: string | null): string {
  if (!SKILL_NAME.test(ref.name)) throw new Error('Invalid skill name');
  const root = skillRoots(projectPath).find((r) => r.scope === ref.scope && r.source === ref.source);
  if (!root) throw new Error('Unknown skill location');
  return join(root.path, ref.name);
}

function listFiles(dir: string, base = dir, out: string[] = []): string[] {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= MAX_FILES) break;
    if (d.name === '.git') continue;
    const p = join(dir, d.name);
    if (d.isSymbolicLink()) continue; // never follow links out of a skill
    if (d.isDirectory()) listFiles(p, base, out);
    else out.push(relative(base, p).split(sep).join('/'));
  }
  return out;
}

export function scanSkills(db: DB, projectId: string | null, projectPath: string | null): SkillInfo[] {
  const rules = permissionRules(db, projectId);
  const out: SkillInfo[] = [];
  for (const root of skillRoots(projectPath)) {
    if (!existsSync(root.path)) continue;
    for (const d of readdirSync(root.path, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const dir = join(root.path, d.name);
      const md = join(dir, 'SKILL.md');
      if (!existsSync(md)) continue;
      const text = readFileSync(md, 'utf8');
      const v = validateSkill(d.name, text);
      const files = listFiles(dir);
      out.push({
        scope: root.scope,
        source: root.source,
        name: d.name,
        projectId: root.scope === 'project' ? projectId : null,
        dir,
        title: v.name,
        description: v.description,
        errors: v.errors,
        warnings: v.warnings,
        flags: riskFlags(text, files),
        files,
        permission: effectivePermission(rules, d.name),
      });
    }
  }
  return out;
}

export function readSkill(ref: SkillRef, projectPath: string | null): string {
  return readFileSync(join(skillDir(ref, projectPath), 'SKILL.md'), 'utf8');
}

export function writeSkill(ref: SkillRef, projectPath: string | null, content: string): void {
  if (content.length > 512 * 1024) throw new Error('SKILL.md too large');
  const dir = skillDir(ref, projectPath);
  if (!existsSync(dir)) throw new Error('Skill not found');
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf8');
}

export function createSkill(
  ref: SkillRef,
  projectPath: string | null,
  opts: { description: string; folders: ('scripts' | 'references' | 'assets')[] },
): void {
  const dir = skillDir(ref, projectPath);
  if (existsSync(dir)) throw new Error('A skill with that name already exists here');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillTemplate(ref.name, opts.description), 'utf8');
  for (const f of opts.folders) {
    mkdirSync(join(dir, f), { recursive: true });
    writeFileSync(join(dir, f, '.gitkeep'), '');
  }
}

// ---------------------------------------------------------------- install (preview first)

const staging = new Map<string, { dir: string; origin: string; created: number }>();

function stagingBase(): string {
  try {
    return join(app.getPath('temp'), 'agentbase-skill-staging');
  } catch {
    return join(tmpdir(), 'agentbase-skill-staging');
  }
}

/** github.com/owner/repo[/tree/<ref>/<path>] or owner/repo[/path] */
export function parseGithubSource(input: string): { owner: string; repo: string; ref: string | null; path: string } {
  const s = input
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/^github\.com\//, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  const parts = s.split('/');
  if (parts.length < 2 || !/^[\w.-]+$/.test(parts[0]!) || !/^[\w.-]+$/.test(parts[1]!))
    throw new Error('Expected a GitHub URL or owner/repo[/path]');
  let ref: string | null = null;
  let rest = parts.slice(2);
  if ((rest[0] === 'tree' || rest[0] === 'blob') && rest[1]) {
    ref = rest[1];
    rest = rest.slice(2);
  }
  if (ref && !/^[\w./-]+$/.test(ref)) throw new Error('Invalid ref');
  if (rest.some((p) => p === '..')) throw new Error('Invalid path');
  return { owner: parts[0]!, repo: parts[1]!, ref, path: rest.join('/').replace(/\/SKILL\.md$/i, '') };
}

function findSkillDirs(base: string, depth = 0): string[] {
  if (depth > 4 || !existsSync(base)) return [];
  if (existsSync(join(base, 'SKILL.md'))) return [base];
  const out: string[] = [];
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (d.isDirectory() && d.name !== '.git' && d.name !== 'node_modules')
      out.push(...findSkillDirs(join(base, d.name), depth + 1));
  }
  return out;
}

export async function previewInstall(
  source: { kind: 'github'; url: string } | { kind: 'local'; path: string },
  targetRoot: string,
): Promise<SkillInstallPreview> {
  mkdirSync(stagingBase(), { recursive: true });
  const dir = mkdtempSync(join(stagingBase(), 'st-'));
  let searchFrom: string;
  let origin: string;
  try {
    if (source.kind === 'github') {
      const g = parseGithubSource(source.url);
      origin = `github.com/${g.owner}/${g.repo}${g.ref ? `@${g.ref}` : ''}${g.path ? `/${g.path}` : ''}`;
      // Plain shallow clone: no hooks run on clone, LFS smudge disabled, no submodules.
      const r = await run(
        'git',
        [
          '-c',
          'protocol.file.allow=never',
          'clone',
          '--depth',
          '1',
          '--no-tags',
          ...(g.ref ? ['--branch', g.ref] : []),
          `https://github.com/${g.owner}/${g.repo}.git`,
          join(dir, 'repo'),
        ],
        { timeoutMs: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } },
      );
      if (r.code !== 0) throw new Error(`Download failed: ${r.stderr.trim().split('\n').pop()}`);
      searchFrom = resolve(join(dir, 'repo'), g.path || '.');
      if (!isInside(join(dir, 'repo'), searchFrom)) throw new Error('Invalid path');
    } else {
      const src = resolve(source.path);
      if (!statSync(src).isDirectory()) throw new Error('Not a folder');
      origin = src;
      cpSync(src, join(dir, 'local'), {
        recursive: true,
        dereference: false,
        filter: (p) => !p.includes(`${sep}.git${sep}`) && !p.endsWith(`${sep}.git`),
      });
      searchFrom = join(dir, 'local');
    }
    const found = findSkillDirs(searchFrom);
    if (!found.length) throw new Error('No SKILL.md found at that location');
    const stagingId = randomUUID();
    staging.set(stagingId, { dir, origin, created: Date.now() });
    const skills = found.slice(0, 50).map((d) => {
      const name = d.split(sep).pop()!;
      const skillMd = readFileSync(join(d, 'SKILL.md'), 'utf8');
      const files = listFiles(d);
      return {
        name,
        skillMd,
        files: files.map((rel) => {
          const p = join(d, rel);
          const size = statSync(p).size;
          const buf = size <= MAX_PREVIEW ? readFileSync(p) : null;
          return { rel, size, preview: buf && !buf.includes(0) ? buf.toString('utf8') : null };
        }),
        flags: riskFlags(skillMd, files),
        errors: validateSkill(name, skillMd).errors,
        exists: existsSync(join(targetRoot, name)),
      };
    });
    return { token: issueConfirm('skills:install', { stagingId }), stagingId, origin, skills };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

/** Copy previewed skills (and only those) into the target location. Nothing is executed. */
export function install(token: string, stagingId: string, names: string[], targetRoot: string): string[] {
  consumeConfirm(token, 'skills:install', { stagingId });
  const st = staging.get(stagingId);
  if (!st) throw new Error('Preview expired. Preview the install again.');
  try {
    const found = findSkillDirs(st.dir);
    const installed: string[] = [];
    mkdirSync(targetRoot, { recursive: true });
    for (const name of names) {
      if (!SKILL_NAME.test(name)) throw new Error(`Invalid skill name: ${name}`);
      const src = found.find((d) => d.split(sep).pop() === name);
      if (!src) throw new Error(`Skill ${name} was not in the preview`);
      const dest = join(targetRoot, name);
      if (existsSync(dest)) throw new Error(`${name} is already installed there (remove it first)`);
      cpSync(src, dest, { recursive: true, dereference: false, filter: (p) => !p.includes(`${sep}.git`) });
      installed.push(name);
    }
    return installed;
  } finally {
    rmSync(st.dir, { recursive: true, force: true });
    staging.delete(stagingId);
  }
}

// ---------------------------------------------------------------- permissions

export function permissionRules(db: DB, projectId: string | null): SkillPermissionRule[] {
  return (
    db
      .prepare(
        'SELECT * FROM skill_permissions WHERE project_id IS NULL OR project_id = ? ORDER BY project_id IS NOT NULL, pattern',
      )
      .all(projectId) as {
      id: string;
      project_id: string | null;
      agent: string | null;
      pattern: string;
      permission: SkillPermissionValue;
    }[]
  ).map((r) => ({ id: r.id, projectId: r.project_id, agent: r.agent, pattern: r.pattern, permission: r.permission }));
}

function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );
  return re.test(name);
}

/** Last matching rule wins (OpenCode semantics); project rules come after global ones. */
export function effectivePermission(rules: SkillPermissionRule[], name: string): SkillPermissionValue | null {
  let out: SkillPermissionValue | null = null;
  for (const r of rules) if (!r.agent && globMatch(r.pattern, name)) out = r.permission;
  return out;
}

export function setPermission(
  db: DB,
  rule: { projectId: string | null; agent: string | null; pattern: string; permission: SkillPermissionValue | null },
): void {
  const where = 'project_id IS ? AND agent IS ? AND pattern = ?';
  db.prepare(`DELETE FROM skill_permissions WHERE ${where}`).run(rule.projectId, rule.agent, rule.pattern);
  if (rule.permission) {
    db.prepare('INSERT INTO skill_permissions (id, project_id, agent, pattern, permission) VALUES (?,?,?,?,?)').run(
      randomUUID(),
      rule.projectId,
      rule.agent,
      rule.pattern,
      rule.permission,
    );
  }
}

export function targetRootFor(scope: SkillScope, projectPath: string | null): string {
  const r = skillRoots(projectPath).find((x) => x.scope === scope && x.source === 'opencode');
  if (!r) throw new Error('Open a project to install project-scoped skills');
  return r.path;
}

export function cleanupStaging(): void {
  rmSync(stagingBase(), { recursive: true, force: true });
}
