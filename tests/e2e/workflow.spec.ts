/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-wf-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(dir, 'README.md'), '# app\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

test('quality gate, compare mode and routing rules', async () => {
  const dir = repo();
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

    // --- quality gate: passes only when ok.txt exists
    await page.evaluate(
      (id) =>
        window.agentbase.invoke('quality:setConfig', {
          projectId: id,
          steps: [
            { name: 'check', command: 'node', args: ['-e', "process.exit(require('fs').existsSync('ok.txt')?0:1)"] },
          ],
        }),
      project.id,
    );
    const writer =
      "require('fs').writeFileSync('feature.txt','x');process.stdout.write('wrote'+String.fromCharCode(10));setInterval(()=>{},1000)";
    const s = await page.evaluate(
      ({ wsId, writer }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'gate',
          command: 'node',
          args: ['-e', writer],
          start: true,
        }),
      { wsId: ws.id, writer },
    );
    const latest = () => page.evaluate((id) => window.agentbase.invoke('quality:latest', { workspaceId: id }), ws.id);
    await expect
      .poll(async () => (await latest()).find((r) => r.sessionId === s.id)?.passed, { timeout: 20_000 })
      .toBe(false);
    await expect(page.locator(`[data-session-id="${s.id}"]`)).toContainText('Gate failed: check');
    writeFileSync(join(dir, 'ok.txt'), 'ok');
    const manual = await page.evaluate((id) => window.agentbase.invoke('quality:run', { sessionId: id }), s.id);
    expect(manual?.passed).toBe(true);
    await expect(page.locator(`[data-session-id="${s.id}"]`)).toContainText('Ready for review');
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/quality.png` });
    await page.evaluate((id) => window.agentbase.invoke('sessions:close', { id }), s.id);
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'gate files'], { cwd: dir });

    // --- routing rules round-trip
    const prov = await page.evaluate(() =>
      window.agentbase.invoke('providers:upsert', {
        label: 'Fake local',
        baseURL: 'http://127.0.0.1:9/v1',
        privacyClass: 'local',
      }),
    );
    await page.evaluate(
      ({ wsId, pid }) =>
        window.agentbase.invoke('routing:set', {
          workspaceId: wsId,
          rules: [
            { name: 'planner', match: { kind: 'planning' }, providerId: pid, modelId: 'big', enabled: true },
            { name: 'executor', match: { kind: 'execution' }, providerId: pid, modelId: 'small', enabled: true },
          ],
        }),
      { wsId: ws.id, pid: prov.id },
    );
    const rules = await page.evaluate((id) => window.agentbase.invoke('routing:get', { workspaceId: id }), ws.id);
    expect(rules.map((r) => r.name)).toEqual(['planner', 'executor']);

    // --- compare: two "models", each in its own worktree; the agent writes an answer when prompted
    const agent =
      "process.stdin.on('data',()=>{require('fs').writeFileSync('answer.txt',String(Math.random()));process.stdout.write('ANSWERED'+String.fromCharCode(10))});setInterval(()=>{},1000)";
    const run = await page.evaluate(
      ({ wsId, pid, agent }) =>
        window.agentbase.invoke('compare:start', {
          baseWorkspaceId: wsId,
          prompt: 'Write the answer',
          adapterId: 'custom',
          command: 'node',
          args: ['-e', agent],
          models: [
            { providerId: pid, modelId: 'model-a' },
            { providerId: pid, modelId: 'model-b' },
          ],
        }),
      { wsId: ws.id, pid: prov.id, agent },
    );
    expect(run.entries).toHaveLength(2);
    for (const e of run.entries) {
      await expect
        .poll(() => page.evaluate((id) => window.agentbase.invoke('compare:diff', { entryId: id }), e.id), {
          timeout: 25_000,
        })
        .toContain('answer.txt');
    }
    await page.evaluate((id) => window.agentbase.invoke('compare:apply', { entryId: id }), run.entries[0]!.id);
    expect(existsSync(join(dir, 'answer.txt'))).toBe(true);
    const applied = readFileSync(join(dir, 'answer.txt'), 'utf8');
    expect(Number(applied)).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await page.getByRole('button', { name: /Write the answer/ }).click();
    await expect(page.getByRole('region', { name: 'Result of model-a' })).toContainText('answer.txt');
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/compare.png` });
    await page.keyboard.press('Escape');

    const wts = run.entries.map((e) => e.workspaceId);
    await page.evaluate((id) => window.agentbase.invoke('compare:discard', { runId: id }), run.id);
    const snap = await page.evaluate(() => window.agentbase.invoke('data:snapshot'));
    expect(snap.workspaces.filter((w) => wts.includes(w.id))).toHaveLength(0);
  } finally {
    await app.close();
  }
});
