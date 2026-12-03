/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('a reply checkpoints the turn; undo last agent turn previews and restores every file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-cp-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(dir, 'a.txt'), 'original\n');
  writeFileSync(join(dir, 'b.txt'), 'keep me\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const head = git('rev-parse', 'HEAD').trim();

  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate((p) => window.agentbase.invoke('projects:add', { path: p }), dir);
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;
    await page
      .getByRole('button', { name: /workspace 01/i })
      .first()
      .click();

    // A pretend agent: on input it edits a.txt, deletes b.txt and creates new.txt.
    const script =
      "const fs=require('fs');const NL=String.fromCharCode(10);process.stdout.write('ready'+NL);" +
      "process.stdin.on('data',()=>{fs.writeFileSync('a.txt','agent edit'+NL);fs.unlinkSync('b.txt');fs.writeFileSync('new.txt','agent file'+NL);process.stdout.write('DONE'+NL)})";
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'cp',
          command: 'node',
          args: ['-e', script],
          start: true,
        }),
      { wsId: ws.id, script },
    );
    const status = () =>
      page.evaluate(
        (id) => window.agentbase.invoke('data:snapshot').then((d) => d.sessions.find((x) => x.id === id)!.status),
        s.id,
      );
    await expect.poll(status, { timeout: 10_000 }).toBe('idle');

    const card = page.locator(`[data-session-id="${s.id}"]`);
    await card.getByRole('textbox', { name: /Reply to/ }).fill('do the task');
    await card.getByRole('textbox', { name: /Reply to/ }).press('Enter');
    const out = () =>
      page.evaluate((id) => window.agentbase.invoke('pty:scrollback', { id }).then((r) => r.data), s.id);
    await expect.poll(out, { timeout: 10_000 }).toContain('DONE');
    expect(existsSync(join(dir, 'new.txt'))).toBe(true);

    const list = await page.evaluate((id) => window.agentbase.invoke('checkpoint:list', { sessionId: id }), s.id);
    expect(list.some((c) => c.kind === 'turn')).toBe(true);

    // Undo through the UI: preview dialog lists every change, then restore.
    await card.getByRole('button', { name: 'Undo last agent turn' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('revert  a.txt');
    await expect(dialog).toContainText('delete  new.txt');
    await expect(dialog).toContainText('restore b.txt');
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/undo.png` });
    await dialog.getByRole('button', { name: 'Restore' }).click();

    await expect.poll(() => readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('original\n');
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('keep me\n');
    expect(existsSync(join(dir, 'new.txt'))).toBe(false);

    // A safety checkpoint of the pre-restore state exists, and the user's repo is untouched.
    const after = await page.evaluate((id) => window.agentbase.invoke('checkpoint:list', { sessionId: id }), s.id);
    expect(after.some((c) => c.kind === 'safety')).toBe(true);
    expect(git('rev-parse', 'HEAD').trim()).toBe(head);
    expect(git('status', '--porcelain')).toBe('');
    expect(git('for-each-ref')).not.toContain('hive');
  } finally {
    await app.close();
  }
});
