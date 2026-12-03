/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('add a project, run a real PTY session, reply to it, restart and persist', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'agentbase-proj-'));
  const { app, page, userData } = await launchApp();
  let sessionId: string | undefined;
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate((p) => window.agentbase.invoke('projects:add', { path: p }), projectDir);
    await expect(page.getByText(project.name, { exact: true })).toBeVisible();

    const snap = await page.evaluate(() => window.agentbase.invoke('data:snapshot'));
    const ws = snap.workspaces.find((w) => w.projectId === project.id)!;
    await page
      .getByRole('button', { name: /workspace 01/i })
      .first()
      .click();

    // A tiny echo program stands in for an agent CLI (no shell involved).
    const script =
      "const NL=String.fromCharCode(10);process.stdout.write('READY'+NL);process.stdin.on('data',d=>process.stdout.write('GOT:'+d.toString().trim()+NL))";
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'echo test',
          command: 'node',
          args: ['-e', script],
          start: true,
        }),
      { wsId: ws.id, script },
    );
    sessionId = s.id;
    const card = page.locator(`[data-session-id="${s.id}"]`);
    await expect(card).toBeVisible();

    const scrollback = () =>
      page.evaluate((id) => window.agentbase.invoke('pty:scrollback', { id }).then((r) => r.data), s.id);
    await expect.poll(scrollback, { timeout: 15_000 }).toContain('READY');

    await card.getByRole('textbox', { name: /Reply to/ }).fill('hello agentbase');
    await card.getByRole('textbox', { name: /Reply to/ }).press('Enter');
    await expect.poll(scrollback, { timeout: 10_000 }).toContain('GOT:hello agentbase');

    // Restart creates a new run; output appears again.
    await page.evaluate((id) => window.agentbase.invoke('sessions:restart', { id }), s.id);
    await expect
      .poll(async () => ((await scrollback()).match(/READY/g) ?? []).length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);

    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/sessions.png` });
  } finally {
    await app.close();
  }

  // Relaunch with the same data: the session persists and is offered for resume.
  const second = await launchApp({ AGENTBASE_USER_DATA: userData });
  try {
    const snap = await second.page.evaluate(() => window.agentbase.invoke('data:snapshot'));
    expect(snap.sessions.map((x) => x.id)).toContain(sessionId!);
    const resumable = await second.page.evaluate(() => window.agentbase.invoke('sessions:resumable'));
    expect(resumable).toContain(sessionId!);
  } finally {
    await second.app.close();
  }
});
