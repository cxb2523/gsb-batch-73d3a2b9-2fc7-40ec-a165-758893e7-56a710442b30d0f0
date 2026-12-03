/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-git-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'shared.txt'), 'base\n');
  writeFileSync(join(dir, '.gitignore'), 'secret.log\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

// An "agent" that announces the file it edits, waits, then appends to it.
const writer = (label: string, delayMs: number) =>
  `const fs=require('fs');const NL=String.fromCharCode(10);setTimeout(()=>{process.stdout.write('Edit shared.txt'+NL);fs.appendFileSync('shared.txt','${label}'+NL)},${delayMs});setInterval(()=>{},1000)`;

test('two sessions editing one file raise a conflict; git panel attributes, stages, commits and discards', async () => {
  const repo = makeRepo();
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate((p) => window.agentbase.invoke('projects:add', { path: p }), repo);
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;
    await page
      .getByRole('button', { name: /workspace 01/i })
      .first()
      .click();

    const create = (script: string, title: string) =>
      page.evaluate(
        ({ wsId, script, title }) =>
          window.agentbase.invoke('sessions:create', {
            workspaceId: wsId,
            adapterId: 'custom',
            taskTitle: title,
            command: 'node',
            args: ['-e', script],
            start: true,
          }),
        { wsId: ws.id, script, title },
      );
    const a = await create(writer('A', 1500), 'writer A');
    const b = await create(writer('B', 5500), 'writer B');

    await expect
      .poll(() => page.evaluate(() => window.agentbase.invoke('claims:conflicts')), { timeout: 20_000 })
      .toHaveLength(1);
    const [conflict] = await page.evaluate(() => window.agentbase.invoke('claims:conflicts'));
    expect(conflict!.path).toBe('shared.txt');
    expect(new Set(conflict!.sessionIds)).toEqual(new Set([a.id, b.id]));
    await expect(page.getByRole('alert').filter({ hasText: 'shared.txt' })).toBeVisible();
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/conflict.png` });

    // Git panel: attribution chips, stage, commit.
    const status = await page.evaluate((id) => window.agentbase.invoke('git:status', { workspaceId: id }), ws.id);
    const file = status.files.find((f) => f.path === 'shared.txt')!;
    expect(new Set(file.sessionIds)).toEqual(new Set([a.id, b.id]));
    await page.getByRole('tab', { name: 'Git' }).click();
    await expect(page.getByText('shared.txt').first()).toBeVisible();
    if (process.env.AGENTBASE_SCREENSHOTS) {
      await page
        .getByRole('button', { name: /shared.txt/ })
        .first()
        .click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/git.png` });
    }

    // Destructive actions need a preview token.
    writeFileSync(join(repo, 'scratch.txt'), 'temp\n');
    await expect(
      page.evaluate(
        (id) =>
          window.agentbase.invoke('git:discard', { workspaceId: id, paths: ['scratch.txt'], token: 'x'.repeat(32) }),
        ws.id,
      ),
    ).rejects.toThrow(/Confirmation/);
    const preview = await page.evaluate(
      (id) => window.agentbase.invoke('git:discardPreview', { workspaceId: id, paths: ['scratch.txt'] }),
      ws.id,
    );
    expect(preview.items).toContain('delete  scratch.txt');
    await page.evaluate(
      ({ id, token }) => window.agentbase.invoke('git:discard', { workspaceId: id, paths: ['scratch.txt'], token }),
      { id: ws.id, token: preview.token },
    );

    await page.evaluate(
      (id) => window.agentbase.invoke('git:stage', { workspaceId: id, paths: ['shared.txt'] }),
      ws.id,
    );
    const sha = await page.evaluate(
      (id) => window.agentbase.invoke('git:commit', { workspaceId: id, message: 'merge A and B' }),
      ws.id,
    );
    expect(sha).toMatch(/^[0-9a-f]+$/);
    const after = await page.evaluate((id) => window.agentbase.invoke('git:status', { workspaceId: id }), ws.id);
    expect(after.files).toHaveLength(0);
    // Committing resolves the conflict.
    await expect.poll(() => page.evaluate(() => window.agentbase.invoke('claims:conflicts'))).toHaveLength(0);

    // Path traversal is rejected by the IPC schema.
    await expect(
      page.evaluate((id) => window.agentbase.invoke('fs:list', { workspaceId: id, rel: '../..' }), ws.id),
    ).rejects.toThrow(/Invalid/);
    const tree = await page.evaluate((id) => window.agentbase.invoke('fs:list', { workspaceId: id, rel: '' }), ws.id);
    expect(tree.map((n) => n.name)).toContain('shared.txt');
  } finally {
    await app.close();
  }
});
