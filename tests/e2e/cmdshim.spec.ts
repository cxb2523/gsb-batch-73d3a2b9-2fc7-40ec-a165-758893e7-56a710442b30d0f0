/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

// npm installs CLIs such as `opencode` on Windows as .cmd shims; they must start in a PTY.
test('a Windows .cmd shim agent starts in a real PTY with its arguments', async () => {
  test.skip(process.platform !== 'win32', 'Windows-only: .cmd shims');
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-cmd-'));
  const shim = join(dir, 'fake-agent.cmd');
  writeFileSync(shim, '@echo off\r\necho SHIM_OK %1 %2\r\n');
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate((p) => window.agentbase.invoke('projects:add', { path: p }), dir);
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;
    const s = await page.evaluate(
      ({ wsId, shim }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'shim',
          command: shim,
          args: ['--model', 'agentbase/x'],
          start: true,
        }),
      { wsId: ws.id, shim },
    );
    await expect
      .poll(() => page.evaluate((id) => window.agentbase.invoke('pty:scrollback', { id }).then((r) => r.data), s.id), {
        timeout: 15_000,
      })
      .toContain('SHIM_OK --model agentbase/x');
  } finally {
    await app.close();
  }
});
