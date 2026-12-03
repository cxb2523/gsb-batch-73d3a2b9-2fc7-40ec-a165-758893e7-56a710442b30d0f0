// Checkpoints stored in a *shadow* git repository kept in AgentBase's app data. The project's own
// .git directory, index, HEAD and branches are never touched, and non-git folders work too.
// Snapshot = `git add -A` into the shadow index (respects the project's .gitignore, includes
// untracked files) + write-tree + commit-tree, pinned by a hidden ref so it is never GC'd.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../util/exec';
import { resolveInside } from '../services/projectGuard';

/** Extra excludes for snapshots (heavy, regenerable folders) on top of the project's .gitignore. */
const DEFAULT_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.gradle/', '.next/cache/', '.turbo/'];

export interface ChangeEntry {
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  path: string;
}

export class ShadowRepo {
  readonly gitDir: string;

  constructor(
    baseDir: string,
    readonly root: string,
  ) {
    const id = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
    this.gitDir = join(baseDir, `${id}.git`);
  }

  private async git(args: string[], opts: { input?: string; allowFail?: boolean; env?: NodeJS.ProcessEnv } = {}) {
    const r = await run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...args], {
      cwd: this.root,
      timeoutMs: 120_000,
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        // The shadow repo must never pick up the project's own repository settings.
        GIT_CEILING_DIRECTORIES: this.root,
        ...opts.env,
      },
    });
    if (r.code !== 0 && !opts.allowFail)
      throw new Error(`git ${args[0]} failed: ${r.stderr.trim() || r.stdout.trim()}`);
    return r;
  }

  async ensure(): Promise<void> {
    if (existsSync(join(this.gitDir, 'HEAD'))) return;
    mkdirSync(this.gitDir, { recursive: true });
    const init = await run('git', ['init', '--quiet', '--bare', this.gitDir], { timeoutMs: 60_000 });
    if (init.code !== 0) throw new Error(`git init failed: ${init.stderr.trim()}`);
    await this.git(['config', 'core.bare', 'false']);
    await this.git(['config', 'core.autocrlf', 'false']);
    await this.git(['config', 'core.safecrlf', 'false']);
    await this.git(['config', 'gc.auto', '0']);
    await this.git(['config', 'user.name', 'AgentBase checkpoints']);
    await this.git(['config', 'user.email', 'checkpoints@agentbase.local']);
    mkdirSync(join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(join(this.gitDir, 'info', 'exclude'), DEFAULT_EXCLUDES.join('\n') + '\n');
  }

  /** Snapshot the current working tree. Returns the checkpoint commit sha. */
  async snapshot(message: string, refName: string): Promise<string> {
    return (await this.snapshotInfo(message, refName)).sha;
  }

  /** Like snapshot(), but reports whether anything changed since the previous checkpoint. */
  async snapshotInfo(
    message: string,
    refName: string,
  ): Promise<{ sha: string; changed: boolean; parent: string | null }> {
    await this.ensure();
    await this.git(['add', '--all', '--', '.']);
    const tree = (await this.git(['write-tree'])).stdout.trim();
    const parentRef = await this.git(['rev-parse', '--verify', '--quiet', refName], { allowFail: true });
    const parent = parentRef.code === 0 ? parentRef.stdout.trim() : null;
    if (parent) {
      const parentTree = (await this.git(['rev-parse', `${parent}^{tree}`])).stdout.trim();
      if (parentTree === tree) return { sha: parent, changed: false, parent };
    }
    const sha = (await this.git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message])).stdout.trim();
    await this.git(['update-ref', refName, sha]);
    return { sha, changed: true, parent };
  }

  /** Files that differ between two checkpoints (from → to). */
  async changes(from: string, to: string): Promise<ChangeEntry[]> {
    const r = await this.git(['diff', '--name-status', '--no-renames', '-z', from, to]);
    const parts = r.stdout.split('\0').filter(Boolean);
    const out: ChangeEntry[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2)
      out.push({ status: parts[i]![0] as ChangeEntry['status'], path: parts[i + 1]! });
    return out;
  }

  async diff(from: string, to: string, maxBytes = 300_000): Promise<string> {
    const r = await this.git(['diff', '--no-color', '--no-renames', from, to]);
    return r.stdout.length > maxBytes ? r.stdout.slice(0, maxBytes) + '\n… (diff truncated)\n' : r.stdout;
  }

  async stat(from: string | null, to: string): Promise<{ files: number; insertions: number; deletions: number }> {
    const r = await this.git(['diff', '--shortstat', from ?? EMPTY_TREE, to], { allowFail: true });
    const n = (re: RegExp) => Number(re.exec(r.stdout)?.[1] ?? 0);
    return { files: n(/(\d+) files? changed/), insertions: n(/(\d+) insertions?/), deletions: n(/(\d+) deletions?/) };
  }

  /**
   * Make the working tree match `target`: write every file from the checkpoint and delete files
   * that exist now (and are not ignored) but did not exist in it. The caller must snapshot first.
   */
  async restore(target: string, current: string): Promise<{ written: number; deleted: string[] }> {
    const changes = await this.changes(current, target);
    const deleted = changes.filter((c) => c.status === 'D').map((c) => c.path);
    const written = changes.filter((c) => c.status !== 'D').map((c) => c.path);
    if (written.length) {
      // Batch to stay under command-line limits.
      for (let i = 0; i < written.length; i += 200) {
        await this.git(['checkout', target, '--', ...written.slice(i, i + 200)]);
      }
    }
    for (const p of deleted) rmSync(resolveInside(this.root, p), { force: true });
    // Keep the shadow index in sync with the restored tree.
    await this.git(['read-tree', target]);
    return { written: written.length, deleted };
  }

  async exists(sha: string): Promise<boolean> {
    return (await this.git(['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code === 0;
  }
}

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
