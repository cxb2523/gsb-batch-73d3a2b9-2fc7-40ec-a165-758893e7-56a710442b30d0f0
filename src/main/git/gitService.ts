// Git operations for a workspace root (project folder or its worktree). All arguments are
// passed as arrays through simple-git; paths are checked against the root.
import { readFileSync, statSync } from 'node:fs';
import { simpleGit, type SimpleGit } from 'simple-git';
import type { GitBranch, GitFile, GitStatus } from '@shared/types';
import { resolveInside } from '../services/projectGuard';
import { run } from '../util/exec';

export function git(root: string): SimpleGit {
  return simpleGit({ baseDir: root, maxConcurrentProcesses: 4, trimmed: false });
}

export async function isRepo(root: string): Promise<boolean> {
  try {
    return await git(root).checkIsRepo();
  } catch {
    return false;
  }
}

function groupOf(index: string, wd: string): GitFile['group'] {
  if (index === 'U' || wd === 'U' || (index === 'A' && wd === 'A') || (index === 'D' && wd === 'D'))
    return 'conflicted';
  if (index === '?' && wd === '?') return 'untracked';
  if (index !== ' ' && index !== '?') return 'staged';
  return 'unstaged';
}

export async function status(root: string, touchesFor: (path: string) => string[]): Promise<GitStatus> {
  if (!(await isRepo(root))) {
    return { isRepo: false, root, branch: null, tracking: null, ahead: 0, behind: 0, detached: false, files: [] };
  }
  const s = await git(root).status(['--untracked-files=all']);
  const files: GitFile[] = [];
  for (const f of s.files) {
    const g = groupOf(f.index, f.working_dir);
    const base = {
      path: f.path,
      ...(f.from ? { from: f.from } : {}),
      index: f.index,
      workingDir: f.working_dir,
      sessionIds: touchesFor(f.path),
    };
    // A file can be both staged and modified again: show it in both groups.
    if (g === 'staged' && f.working_dir !== ' ') {
      files.push({ ...base, group: 'staged' }, { ...base, group: 'unstaged' });
    } else files.push({ ...base, group: g });
  }
  return {
    isRepo: true,
    root,
    branch: s.current,
    tracking: s.tracking,
    ahead: s.ahead,
    behind: s.behind,
    detached: s.detached,
    files,
  };
}

const MAX_DIFF_FILE = 512 * 1024;

/** Unified diff for one file. Untracked files are rendered as a "new file" diff. */
export async function fileDiff(root: string, path: string, staged: boolean): Promise<string> {
  resolveInside(root, path);
  const g = git(root);
  const st = await g.status(['--untracked-files=all', '--', path]);
  const f = st.files.find((x) => x.path === path);
  if (f && f.index === '?' && !staged) {
    const abs = resolveInside(root, path);
    const size = statSync(abs).size;
    if (size > MAX_DIFF_FILE)
      return `diff --git a/${path} b/${path}\nnew file (${Math.round(size / 1024)} KB, too large to preview)\n`;
    const content = readFileSync(abs);
    if (content.includes(0)) return `diff --git a/${path} b/${path}\nnew file mode 100644\nBinary file\n`;
    const lines = content.toString('utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return [
      `diff --git a/${path} b/${path}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${path}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((l) => `+${l}`),
      '',
    ].join('\n');
  }
  return g.diff([...(staged ? ['--cached'] : []), '--no-color', '--', path]);
}

export async function stage(root: string, paths: string[]): Promise<void> {
  paths.forEach((p) => resolveInside(root, p));
  await git(root).add(['--', ...paths]);
}

export async function unstage(root: string, paths: string[]): Promise<void> {
  paths.forEach((p) => resolveInside(root, p));
  const g = git(root);
  // `git restore --staged` fails before the first commit; fall back to rm --cached.
  try {
    await g.raw(['restore', '--staged', '--', ...paths]);
  } catch {
    await g.raw(['rm', '--cached', '-r', '--quiet', '--', ...paths]);
  }
}

export async function commit(root: string, message: string): Promise<string> {
  const r = await git(root).commit(message);
  if (!r.commit) throw new Error('Nothing to commit (stage changes first).');
  return r.commit;
}

export async function branches(root: string): Promise<GitBranch[]> {
  const b = await git(root).branch(['-a']);
  return b.all
    .filter((n) => !n.endsWith('/HEAD'))
    .map((name) => ({ name, current: name === b.current, remote: name.startsWith('remotes/') }));
}

export async function checkout(root: string, branch: string): Promise<void> {
  if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new Error('Invalid branch name');
  const s = await git(root).status();
  if (s.files.some((f) => f.index !== '?' || f.working_dir !== '?')) {
    // Refuse to carry tracked changes across branches silently.
    if (!s.isClean())
      throw new Error('You have uncommitted changes. Commit or create a checkpoint before switching branches.');
  }
  await git(root).checkout(branch.replace(/^remotes\/[^/]+\//, ''));
}

export async function createBranch(root: string, name: string, checkoutAfter: boolean): Promise<void> {
  if (!/^[\w./-]+$/.test(name) || name.startsWith('-') || name.includes('..')) throw new Error('Invalid branch name');
  if (checkoutAfter) await git(root).checkoutLocalBranch(name);
  else await git(root).branch([name]);
}

/** What "discard changes" would do, for the preview. */
export async function discardPlan(
  root: string,
  paths: string[],
): Promise<{ tracked: string[]; untracked: string[]; diff: string }> {
  paths.forEach((p) => resolveInside(root, p));
  const s = await git(root).status(['--untracked-files=all']);
  const tracked: string[] = [];
  const untracked: string[] = [];
  for (const p of paths) {
    const f = s.files.find((x) => x.path === p);
    if (!f) continue;
    if (f.index === '?' && f.working_dir === '?') untracked.push(p);
    else tracked.push(p);
  }
  const diff = tracked.length
    ? await git(root)
        .diff(['HEAD', '--no-color', '--', ...tracked])
        .catch(() => '')
    : '';
  return { tracked, untracked, diff: diff.slice(0, 200_000) };
}

export async function discard(root: string, plan: { tracked: string[]; untracked: string[] }): Promise<void> {
  const g = git(root);
  if (plan.tracked.length) {
    await g.raw(['restore', '--staged', '--worktree', '--source=HEAD', '--', ...plan.tracked]).catch(async () => {
      await g.raw(['checkout', 'HEAD', '--', ...plan.tracked]);
    });
  }
  if (plan.untracked.length) await g.raw(['clean', '-f', '--', ...plan.untracked]);
}

/** Optional: create a pull request with the GitHub CLI (pushes the current branch first). */
export async function createPullRequest(root: string, title: string, body: string): Promise<string> {
  const branch = (await git(root).status()).current;
  if (!branch) throw new Error('Detached HEAD: switch to a branch first.');
  await git(root).push(['-u', 'origin', branch]);
  const r = await run('gh', ['pr', 'create', '--title', title, '--body', body, '--head', branch], {
    cwd: root,
    timeoutMs: 120_000,
  });
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'gh pr create failed');
  return r.stdout.trim().split('\n').pop() ?? '';
}
