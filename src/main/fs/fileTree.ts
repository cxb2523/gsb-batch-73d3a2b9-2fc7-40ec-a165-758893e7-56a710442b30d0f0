// Lazy file tree that respects .gitignore files (root and per directory).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ignore, { type Ignore } from 'ignore';
import type { FileNode } from '@shared/types';
import { resolveInside } from '../services/projectGuard';

const ALWAYS_HIDDEN = new Set(['.git']);
const cache = new Map<string, { ig: Ignore; at: number }>();

function matcherFor(root: string, relDir: string): Ignore {
  const key = `${root}\0${relDir}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.ig;
  const ig = ignore();
  // Collect .gitignore files from root down to this directory; patterns are re-based.
  const parts = relDir ? relDir.split('/') : [];
  for (let i = 0; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    const file = join(root, dir, '.gitignore');
    if (!existsSync(file)) continue;
    const lines = readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.startsWith('#'));
    ig.add(
      dir
        ? lines.map((l) => {
            const neg = l.startsWith('!');
            const body = neg ? l.slice(1) : l;
            const anchored = body.startsWith('/')
              ? body.slice(1)
              : body.includes('/') && !body.endsWith('/')
                ? body
                : `**/${body}`;
            return `${neg ? '!' : ''}${dir}/${anchored}`;
          })
        : lines,
    );
  }
  cache.set(key, { ig, at: Date.now() });
  return ig;
}

export function listDir(
  root: string,
  relDir: string,
  showIgnored: boolean,
  touches: (rel: string) => string[],
): FileNode[] {
  const abs = resolveInside(root, relDir || '.');
  const ig = matcherFor(root, relDir);
  const out: FileNode[] = [];
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    if (ALWAYS_HIDDEN.has(d.name)) continue;
    const rel = relDir ? posix.join(relDir, d.name) : d.name;
    const dir = d.isDirectory();
    const ignored = ig.ignores(dir ? `${rel}/` : rel);
    if (ignored && !showIgnored) continue;
    out.push({ name: d.name, rel, dir, ignored, sessionIds: dir ? [] : touches(rel) });
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

export function isIgnored(root: string, rel: string): boolean {
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  return matcherFor(root, dir).ignores(rel);
}
