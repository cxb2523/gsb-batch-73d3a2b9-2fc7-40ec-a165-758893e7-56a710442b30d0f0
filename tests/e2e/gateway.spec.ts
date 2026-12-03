/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './app';

test('session traffic goes through the gateway with key injection, fallback and usage', async () => {
  // Fake providers: "flaky" always returns 429, "good" answers and checks the injected key.
  const seen: { auth?: string; model?: string } = {};
  const flaky = createServer((_q, r) => {
    r.writeHead(429, { 'content-type': 'application/json' });
    r.end('{"error":"slow down"}');
  });
  const good = createServer((q, r) => {
    let b = '';
    q.on('data', (c) => (b += c));
    q.on('end', () => {
      seen.auth = q.headers.authorization;
      seen.model = JSON.parse(b).model;
      r.writeHead(200, { 'content-type': 'application/json' });
      r.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'PONG' } }],
          usage: { prompt_tokens: 5, completion_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((res) => flaky.listen(0, '127.0.0.1', res));
  await new Promise<void>((res) => good.listen(0, '127.0.0.1', res));
  const url = (s: typeof good) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`;

  const { app, page } = await launchApp({ AGENTBASE_ALLOW_WEAK_KEYSTORE: '1' });
  try {
    await page.getByRole('button', { name: 'I understand' }).click();
    const projectDir = mkdtempSync(join(tmpdir(), 'agentbase-gw-'));
    const project = await page.evaluate((p) => window.agentbase.invoke('projects:add', { path: p }), projectDir);
    const ws = (await page.evaluate(() => window.agentbase.invoke('data:snapshot'))).workspaces.find(
      (w) => w.projectId === project.id,
    )!;

    const ids = await page.evaluate(
      async ({ a, b }) => {
        const pa = await window.agentbase.invoke('providers:upsert', {
          label: 'Flaky',
          baseURL: a,
          privacyClass: 'local',
        });
        const pb = await window.agentbase.invoke('providers:upsert', {
          label: 'Good',
          baseURL: b,
          privacyClass: 'local',
        });
        await window.agentbase.invoke('providers:setKey', { id: pb.id, key: 'test-provider-key-123' });
        return { a: pa.id, b: pb.id };
      },
      { a: url(flaky), b: url(good) },
    );
    await page.evaluate(
      ({ wsId, a, b }) =>
        Promise.all([
          window.agentbase.invoke('chain:set', {
            workspaceId: wsId,
            entries: [
              { providerId: a, modelId: 'm-a' },
              { providerId: b, modelId: 'm-b' },
            ],
          }),
          window.agentbase.invoke('workspaces:update', { id: wsId, modelMode: 'gateway' }),
        ]),
      { wsId: ws.id, ...ids },
    );

    // A "custom" agent that calls the OpenAI-compatible endpoint AgentBase hands it.
    const script = [
      'const NL=String.fromCharCode(10);',
      "process.stdout.write('KEY_VISIBLE:'+String(process.env.OPENAI_API_KEY).startsWith('agentbase_')+NL);",
      "fetch(process.env.OPENAI_BASE_URL+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+process.env.OPENAI_API_KEY},body:JSON.stringify({model:'agentbase-auto',messages:[{role:'user',content:'ping'}]})})",
      ".then(r=>r.json()).then(j=>process.stdout.write('ANSWER:'+j.choices[0].message.content+NL)).catch(e=>process.stdout.write('ERR:'+e.message+NL));",
      'setInterval(()=>{},1000);',
    ].join('');
    const s = await page.evaluate(
      ({ wsId, script }) =>
        window.agentbase.invoke('sessions:create', {
          workspaceId: wsId,
          adapterId: 'custom',
          taskTitle: 'gw',
          command: 'node',
          args: ['-e', script],
          start: true,
        }),
      { wsId: ws.id, script },
    );
    const out = () =>
      page.evaluate((id) => window.agentbase.invoke('pty:scrollback', { id }).then((r) => r.data), s.id);
    await expect.poll(out, { timeout: 20_000 }).toContain('ANSWER:PONG');
    expect(await out()).toContain('KEY_VISIBLE:true'); // the agent only ever sees a gateway token
    expect(seen.auth).toBe('Bearer test-provider-key-123');
    expect(seen.model).toBe('m-b');

    const status = await page.evaluate(() => window.agentbase.invoke('gateway:status'));
    const flakyMeter = status.meters.find((m) => m.providerId === ids.a)!;
    expect(flakyMeter.errors429Today).toBeGreaterThanOrEqual(1);
    if (process.env.AGENTBASE_SCREENSHOTS) {
      await page
        .getByRole('button', { name: /workspace 01/i })
        .first()
        .click();
      await page.getByRole('button', { name: /Gateway/ }).click();
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/models.png` });
    }
  } finally {
    await app.close();
    flaky.close();
    good.close();
  }
});
