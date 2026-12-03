// Restricts file access to folders the user opened as projects (and their worktrees).
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

const roots = new Set<string>();

function canonical(p: string): string {
  let out = resolve(p);
  try {
    out = realpathSync.native(out);
  } catch {
    /* path may not exist yet (new file); keep the resolved form */
  }
  return process.platform === 'win32' || process.platform === 'darwin' ? out.toLowerCase() : out;
}

export function setAllowedRoots(paths: string[]): void {
  roots.clear();
  for (const p of paths) roots.add(canonical(p));
}

export function addAllowedRoot(path: string): void {
  roots.add(canonical(path));
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(canonical(root), canonical(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Throws unless `target` is inside an opened project root. Returns the resolved path. */
export function assertAllowed(target: string): string {
  const abs = resolve(target);
  for (const r of roots) if (isInside(r, abs)) return abs;
  throw new Error(`Access denied: ${abs} is outside the opened projects`);
}

/** Resolve a project-relative path and ensure it cannot escape the root (../, absolute, symlinks). */
export function resolveInside(root: string, rel: string): string {
  const abs = resolve(root, rel);
  if (!isInside(root, abs)) throw new Error(`Path escapes project: ${rel}`);
  return abs;
}
