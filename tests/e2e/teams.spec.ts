/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

// Pretend agents that use the same team API the agentbase MCP bridge calls.
const call =
  "const call=(tool,args)=>fetch(process.env.AGENTBASE_TEAM_URL+'/'+tool,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+process.env.AGENTBASE_TEAM_TOKEN},body:JSON.stringify(args)}).then(r=>r.json());const NL=String.fromCharCode(10);";
const worker =
  call +
  "process.stdout.write('worker ready'+NL);process.stdin.on('data',d=>{const t=String(d);const i=t.indexOf('task [');if(i>=0)call('report_result',{task_id:t.slice(i+6,i+14),summary:'docs written'}).then(r=>process.stdout.write('REPORTED '+JSON.stringify(r)+NL))});setInterval(()=>{},1000)";
const lead =
  call +
  "setTimeout(()=>call('assign_task',{to:'node 01',title:'Write docs',details:'Document the API'}).then(r=>process.stdout.write('ASSIGNED '+JSON.stringify(r)+NL)),1500);process.stdin.on('data',d=>process.stdout.write('LEAD GOT: '+String(d)+NL));setInterval(()=>{},1000)";

test('a lead delegates a task through the team API; the worker reports back', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const project = await page.evaluate(
      (p) => window.agentbase.invoke('projects:add', { path: p }),
      mkdtempSync(join(tmpdir(), 'agentbase-team-')),
    );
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
    const w = await create(worker, 'worker');
    const l = await create(lead, 'lead');
    await page.evaluate(
      (id) => window.agentbase.invoke('team:setLead', { sessionId: id, mission: 'Ship the docs' }),
      l.id,
    );

    const out = (id: string) =>
      page.evaluate((x) => window.agentbase.invoke('pty:scrollback', { id: x }).then((r) => r.data), id);
    await expect.poll(() => out(l.id), { timeout: 15_000 }).toContain('ASSIGNED {"result"');
    await expect.poll(() => out(w.id), { timeout: 20_000 }).toContain('REPORTED {"result"');
    const tasks = await page.evaluate((id) => window.agentbase.invoke('team:tasks', { workspaceId: id }), ws.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: 'Write docs',
      status: 'done',
      result: 'docs written',
      assignee: w.id,
      creator: l.id,
    });
    // The lead is told when it is idle.
    await expect.poll(() => out(l.id), { timeout: 20_000 }).toContain('is done');

    const msgs = await page.evaluate((id) => window.agentbase.invoke('team:messages', { workspaceId: id }), ws.id);
    expect(msgs.map((m) => [m.from, m.to])).toEqual([
      [l.id, w.id],
      [w.id, l.id],
    ]);
    // Agents cannot impersonate: the team API rejects an unknown token.
    const { port } = await page.evaluate(() => window.agentbase.invoke('gateway:status'));
    const denied = await fetch(`http://127.0.0.1:${port}/agentbase/team/list_sessions`, {
      method: 'POST',
      headers: { authorization: 'Bearer agentbase_not_a_real_token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(denied.status).toBe(401);

    await page.getByRole('tab', { name: 'Agent Team' }).click();
    await expect(page.getByRole('region', { name: 'Task board' })).toContainText('Write docs');
    await expect(page.getByRole('region', { name: 'Message log' })).toContainText('docs written');
    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/team.png` });
  } finally {
    await app.close();
  }
});
