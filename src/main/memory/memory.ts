// Project memory: plain markdown files on disk, visible and editable. No opaque database.
//   <project>/AGENTS.md            (read natively by OpenCode)
//   <project>/.agentbase/memory/*.md    (passed to agents as instruction files)
import { shell } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_DIR } from '@shared/config';
import type { MemoryFile } from '@shared/types';

export const MEMORY_DIR = `${PROJECT_DIR}/memory`;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,80}\.md$/;
const MAX = 2 * 1024 * 1024;

/** Only AGENTS.md or a flat .md file under .agentbase/memory is addressable. */
export function memoryPath(projectRoot: string, rel: string): string {
  if (rel === 'AGENTS.md') return join(projectRoot, 'AGENTS.md');
  const prefix = `${MEMORY_DIR}/`;
  if (!rel.startsWith(prefix)) throw new Error('Not a memory file');
  const name = rel.slice(prefix.length);
  if (!NAME.test(name) || name.includes('..')) throw new Error('Invalid memory file name');
  return join(projectRoot, PROJECT_DIR, 'memory', name);
}

export function listMemory(projectRoot: string): MemoryFile[] {
  const out: MemoryFile[] = [];
  const agents = join(projectRoot, 'AGENTS.md');
  out.push(
    existsSync(agents)
      ? {
          rel: 'AGENTS.md',
          name: 'AGENTS.md',
          size: statSync(agents).size,
          mtime: statSync(agents).mtimeMs,
          exists: true,
        }
      : { rel: 'AGENTS.md', name: 'AGENTS.md', size: 0, mtime: 0, exists: false },
  );
  const dir = join(projectRoot, PROJECT_DIR, 'memory');
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)
      .filter((n) => NAME.test(n))
      .sort()) {
      const st = statSync(join(dir, f));
      if (st.isFile()) out.push({ rel: `${MEMORY_DIR}/${f}`, name: f, size: st.size, mtime: st.mtimeMs, exists: true });
    }
  }
  return out;
}

export function readMemory(projectRoot: string, rel: string): string {
  const p = memoryPath(projectRoot, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

export function writeMemory(projectRoot: string, rel: string, content: string): void {
  if (Buffer.byteLength(content) > MAX) throw new Error('Memory file too large (2 MB limit)');
  const p = memoryPath(projectRoot, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content, 'utf8');
}

export function createMemory(projectRoot: string, name: string): string {
  const file = name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
  const rel = `${MEMORY_DIR}/${file}`;
  const p = memoryPath(projectRoot, rel);
  if (existsSync(p)) throw new Error('A memory file with that name already exists');
  writeMemory(projectRoot, rel, `# ${file.replace(/\.md$/i, '')}\n\n`);
  return rel;
}

/** "Add to memory": append a dated snippet (e.g. selected terminal text). */
export function appendMemory(projectRoot: string, rel: string, text: string, source: string): void {
  const p = memoryPath(projectRoot, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const block = `\n## ${stamp} · from ${source}\n\n${text.trim().includes('\n') ? '```\n' + text.trim() + '\n```' : text.trim()}\n`;
  if (!existsSync(p)) writeFileSync(p, `# ${rel === 'AGENTS.md' ? 'Agent instructions' : 'Notes'}\n`, 'utf8');
  appendFileSync(p, block, 'utf8');
}

/** Moves the file to the OS trash (recoverable) instead of deleting it. */
export async function trashMemory(projectRoot: string, rel: string): Promise<void> {
  if (rel === 'AGENTS.md') throw new Error('AGENTS.md cannot be removed from here');
  await shell.trashItem(memoryPath(projectRoot, rel));
}

/** Instruction globs for agents (AGENTS.md is read natively by OpenCode). */
export function memoryInstructions(projectRoot: string): string[] {
  const dir = join(projectRoot, PROJECT_DIR, 'memory');
  return existsSync(dir) && readdirSync(dir).some((n) => NAME.test(n)) ? [`${MEMORY_DIR}/*.md`] : [];
}
