/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('memory files, skill install with preview, permissions and MCP secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentbase-ctx-'));
  // A third-party skill folder with a bundled script.
  const skillSrc = mkdtempSync(join(tmpdir(), 'agentbase-skill-src-'));
  mkdirSync(join(skillSrc, 'release-notes', 'scripts'), { recursive: true });
  writeFileSync(
    join(skillSrc, 'release-notes', 'SKILL.md'),
    '---\nname: release-notes\ndescription: Write release notes from git history\n---\n\n# Release notes\n\n```bash\ngit log --oneline\n```\n',
  );
  writeFileSync(join(skillSrc, 'release-notes', 'scripts', 'collect.sh'), 'echo collecting\n');

  const { app, page } = await launchApp({ AGENTBASE_ALLOW_WEAK_KEYSTORE: '1' });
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

    // Memory: plain files on disk.
    const rel = await page.evaluate(
      (id) => window.agentbase.invoke('memory:create', { projectId: id, name: 'architecture' }),
      project.id,
    );
    await page.evaluate(
      ({ id, rel }) =>
        window.agentbase.invoke('memory:append', { projectId: id, rel, text: 'Use SQLite for state', source: 'test' }),
      { id: project.id, rel },
    );
    await page.evaluate(
      (id) =>
        window.agentbase.invoke('memory:write', {
          projectId: id,
          rel: 'AGENTS.md',
          content: '# Rules\n- be careful\n',
        }),
      project.id,
    );
    expect(readFileSync(join(dir, '.agentbase', 'memory', 'architecture.md'), 'utf8')).toContain(
      'Use SQLite for state',
    );
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain('be careful');
    await expect(
      page.evaluate(
        (id) => window.agentbase.invoke('memory:read', { projectId: id, rel: '../secret.md' as never }),
        project.id,
      ),
    ).rejects.toThrow(/Invalid/);

    // Skills: preview flags the script, install needs the token.
    const preview = await page.evaluate(
      ({ src, id }) =>
        window.agentbase.invoke('skills:previewInstall', {
          source: { kind: 'local', path: src },
          scope: 'project',
          projectId: id,
        }),
      { src: skillSrc, id: project.id },
    );
    expect(preview.skills[0]!.name).toBe('release-notes');
    expect(preview.skills[0]!.flags.join(' ')).toMatch(/scripts\//);
    expect(preview.skills[0]!.files.map((f) => f.rel)).toContain('scripts/collect.sh');
    expect(existsSync(join(dir, '.opencode', 'skills', 'release-notes'))).toBe(false); // nothing installed by a preview
    await page.evaluate(
      ({ p, id }) =>
        window.agentbase.invoke('skills:install', {
          token: p.token,
          stagingId: p.stagingId,
          names: ['release-notes'],
          scope: 'project',
          projectId: id,
        }),
      { p: preview, id: project.id },
    );
    expect(existsSync(join(dir, '.opencode', 'skills', 'release-notes', 'SKILL.md'))).toBe(true);
    await page.evaluate(
      (id) =>
        window.agentbase.invoke('skills:setPermission', {
          projectId: id,
          agent: null,
          pattern: 'release-notes',
          permission: 'deny',
        }),
      project.id,
    );
    const skills = await page.evaluate((id) => window.agentbase.invoke('skills:scan', { projectId: id }), project.id);
    const rn = skills.find((s) => s.name === 'release-notes')!;
    expect(rn.errors).toEqual([]);
    expect(rn.permission).toBe('deny');

    // MCP: secret reaches the agent process env, never stored in plain text.
    const srv = await page.evaluate(
      (id) =>
        window.agentbase.invoke('mcp:upsert', {
          projectId: id,
          name: 'testsrv',
          type: 'local',
          command: ['node', 'server.js'],
          url: null,
          env: { MODE: 'ro' },
          headers: {},
          secretKeys: ['env:TOKEN'],
          enabled: true,
          preset: null,
        }),
      project.id,
    );
    await page.evaluate(
      (id) => window.agentbase.invoke('mcp:setSecret', { id, key: 'env:TOKEN', value: 'very-secret-token-value' }),
      srv.id,
    );
    const script =
      "process.stdout.write('LEN:'+String(process.env.AGENTBASE_MCP_TESTSRV_TOKEN||'').length+String.fromCharCode(10));setInterval(()=>{},1000)";
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'env',
          command: 'node',
          args: ['-e', script],
          start: true,
        }),
      { wsId: ws.id, script },
    );
    await expect
      .poll(() => page.evaluate((id) => window.agentbase.invoke('pty:scrollback', { id }).then((r) => r.data), s.id), {
        timeout: 10_000,
      })
      .toContain('LEN:23');
    const listed = await page.evaluate((id) => window.agentbase.invoke('mcp:list', { projectId: id }), project.id);
    expect(JSON.stringify(listed)).not.toContain('very-secret-token-value');

    await page.getByRole('tab', { name: 'Skills' }).click();
    await page
      .getByRole('button', { name: /release-notes/ })
      .first()
      .click();
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/skills.png` });
    await page.getByRole('tab', { name: 'MCP servers' }).click();
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/mcp.png` });
  } finally {
    await app.close();
  }
});
