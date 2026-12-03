import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { addAllowedRoot } from '../services/projectGuard';
import { ShadowRepo } from './shadow';

let root: string;
let shadowBase: string;
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agentbase-snap-'));
  shadowBase = mkdtempSync(join(tmpdir(), 'agentbase-shadow-'));
  addAllowedRoot(root);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(root, '.gitignore'), 'build/\n');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
});

describe('ShadowRepo checkpoints', () => {
  it('restores modified, deleted and created files without touching the project repo', async () => {
    writeFileSync(join(root, 'untracked.txt'), 'u1\n');
    mkdirSync(join(root, 'build'));
    writeFileSync(join(root, 'build', 'out.js'), 'ignored');
    const headBefore = git('rev-parse', 'HEAD').trim();
    const statusBefore = git('status', '--porcelain');

    const repo = new ShadowRepo(shadowBase, root);
    const c1 = await repo.snapshot('before turn', 'refs/hive/s1');

    // The "agent" edits, deletes and creates files.
    writeFileSync(join(root, 'a.txt'), 'two\n');
    unlinkSync(join(root, 'untracked.txt'));
    writeFileSync(join(root, 'new.txt'), 'created by agent\n');
    writeFileSync(join(root, 'build', 'out.js'), 'changed ignored');

    const now = await repo.snapshot('safety', 'refs/hive/s1');
    const changes = await repo.changes(now, c1);
    expect(changes).toEqual(
      expect.arrayContaining([
        { status: 'M', path: 'a.txt' },
        { status: 'A', path: 'untracked.txt' },
        { status: 'D', path: 'new.txt' },
      ]),
    );
    expect(await repo.diff(now, c1)).toContain('-two');

    const r = await repo.restore(c1, now);
    expect(r.deleted).toEqual(['new.txt']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(root, 'untracked.txt'), 'utf8')).toBe('u1\n');
    expect(existsSync(join(root, 'new.txt'))).toBe(false);
    // Ignored files are not part of checkpoints and are left alone.
    expect(readFileSync(join(root, 'build', 'out.js'), 'utf8')).toBe('changed ignored');

    // The user's repository is untouched: same HEAD, same index/status, no extra refs.
    expect(git('rev-parse', 'HEAD').trim()).toBe(headBefore);
    expect(git('status', '--porcelain')).toBe(statusBefore);
    expect(git('for-each-ref')).not.toContain('hive');
    expect(git('stash', 'list')).toBe('');

    // We can go forward again to the safety snapshot.
    const back = await repo.snapshot('safety 2', 'refs/hive/s1');
    await repo.restore(now, back);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('two\n');
    expect(existsSync(join(root, 'new.txt'))).toBe(true);
  });

  it('works for folders that are not git repositories', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'agentbase-plain-'));
    addAllowedRoot(plain);
    writeFileSync(join(plain, 'notes.md'), '# v1\n');
    const repo = new ShadowRepo(shadowBase, plain);
    const c1 = await repo.snapshot('v1', 'refs/hive/x');
    writeFileSync(join(plain, 'notes.md'), '# v2\n');
    const c2 = await repo.snapshot('v2', 'refs/hive/x');
    expect(await repo.stat(c1, c2)).toEqual({ files: 1, insertions: 1, deletions: 1 });
    await repo.restore(c1, c2);
    expect(readFileSync(join(plain, 'notes.md'), 'utf8')).toBe('# v1\n');
    expect(existsSync(join(plain, '.git'))).toBe(false);
  });
});
