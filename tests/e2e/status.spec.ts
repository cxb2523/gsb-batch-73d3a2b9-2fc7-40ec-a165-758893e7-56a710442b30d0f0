/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('status goes working → waiting on a prompt → exited after the reply', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate(
      (p) => window.agentbase.invoke('projects:add', { path: p }),
      mkdtempSync(join(tmpdir(), 'agentbase-st-')),
    );
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;
    await page
      .getByRole('button', { name: /workspace 01/i })
      .first()
      .click();

    const script =
      "const NL=String.fromCharCode(10);process.stdout.write('working on it'+NL);setTimeout(()=>process.stdout.write('Apply the change? [y/n] '),800);" +
      "process.stdin.on('data',d=>{process.stdout.write(NL+'ok, applied'+NL);setTimeout(()=>process.exit(0),300)})";
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'status',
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

    await expect.poll(status, { timeout: 10_000 }).toBe('waiting');
    await expect(page.getByRole('button', { name: /1 session waiting for you/ })).toBeVisible();
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/waiting.png` });

    const card = page.locator(`[data-session-id="${s.id}"]`);
    await card.getByRole('textbox', { name: /Reply to/ }).fill('y');
    await card.getByRole('textbox', { name: /Reply to/ }).press('Enter');
    await expect.poll(status, { timeout: 10_000 }).toBe('exited');
    await expect(page.getByRole('button', { name: /waiting for you/ })).toHaveCount(0);
  } finally {
    await app.close();
  }
});
