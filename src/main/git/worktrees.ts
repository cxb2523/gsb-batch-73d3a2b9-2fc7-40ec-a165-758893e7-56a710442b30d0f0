// Optional git worktree per workspace: parallel agents work on separate checkouts/branches.
// Worktrees live next to the project (`<project>.worktrees/<slug>`), never inside it.
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { git, isRepo } from './gitService';

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace'
  );
}

export function worktreeLocation(projectPath: string, workspaceName: string): { path: string; branch: string } {
  const slug = slugify(workspaceName);
  return {
    path: join(dirname(projectPath), `${basename(projectPath)}.worktrees`, slug),
    branch: `agentbase/${slug}`,
  };
}

export async function createWorktree(
  projectPath: string,
  workspaceName: string,
): Promise<{ path: string; branch: string }> {
  if (!(await isRepo(projectPath))) throw new Error('The project is not a git repository (run "git init" first).');
  const g = git(projectPath);
  const log = await g.log({ maxCount: 1 }).catch(() => null);
  if (!log?.latest)
    throw new Error('The repository has no commits yet. Make an initial commit before creating worktrees.');
  let { path, branch } = worktreeLocation(projectPath, workspaceName);
  for (let i = 2; existsSync(path); i++) ({ path, branch } = worktreeLocation(projectPath, `${workspaceName}-${i}`));
  mkdirSync(dirname(path), { recursive: true });
  const exists = (await g.branchLocal()).all.includes(branch);
  await g.raw(['worktree', 'add', ...(exists ? [path, branch] : ['-b', branch, path, 'HEAD'])]);
  return { path, branch };
}

export async function worktreeDirty(path: string): Promise<string[]> {
  if (!existsSync(path)) return [];
  const s = await git(path).status(['--untracked-files=all']);
  return s.files.map((f) => f.path);
}

/** Removes the worktree checkout. The branch is kept so no commits are lost. */
export async function removeWorktree(projectPath: string, path: string, force: boolean): Promise<void> {
  await git(projectPath).raw(['worktree', 'remove', ...(force ? ['--force'] : []), path]);
  await git(projectPath).raw(['worktree', 'prune']);
}
