/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('history search and replay, command palette, usage dashboard, approvals-off badge', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate(
      (p) => window.agentbase.invoke('projects:add', { path: p }),
      mkdtempSync(join(tmpdir(), 'agentbase-ins-')),
    );
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;
    await page
      .getByRole('button', { name: /workspace 01/i })
      .first()
      .click();

    // A session whose args disable approvals, and which prints a distinctive word.
    const script =
      "process.stdout.write('the zanzibar deployment finished'+String.fromCharCode(10));setInterval(()=>{},1000)";
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'hist',
          command: 'node',
          args: ['-e', script, '--', '--auto'],
          start: true,
        }),
      { wsId: ws.id, script },
    );
    await expect(page.locator(`[data-session-id="${s.id}"]`)).toContainText('approvals off');

    // Full-text search finds it (indexing is batched).
    await expect
      .poll(
        () => page.evaluate(() => window.agentbase.invoke('history:search', { query: 'zanzib' }).then((h) => h.length)),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);
    const hits = await page.evaluate(() => window.agentbase.invoke('history:search', { query: 'zanzibar deployment' }));
    expect(hits[0]!.sessionId).toBe(s.id);
    expect(hits[0]!.snippet).toContain('«zanzibar»');
    // FTS syntax in user input is neutralised instead of throwing.
    await page.evaluate(() => window.agentbase.invoke('history:search', { query: 'NEAR( "unbalanced AND OR' }));

    // Command palette → History view → replay.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox').fill('histo');
    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Search transcripts' }).fill('zanzibar');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('list', { name: 'Search results' }).getByRole('button').first().click();
    await expect(page.getByRole('slider', { name: 'Replay position' })).toBeVisible();
    await expect(page.locator('.xterm-rows').last()).toContainText('zanzibar');
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/history.png` });

    // Usage dashboard renders.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox').fill('usage');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Requests per day by provider')).toBeVisible();
    const usage = await page.evaluate(() => window.agentbase.invoke('usage:summary', { from: 0, to: Date.now() }));
    expect(usage.totals.requests).toBeGreaterThanOrEqual(0);
  } finally {
    await app.close();
  }
});
