/// <reference lib="dom" />
import type {} from '../../src/preload/api';
import { expect, test } from '@playwright/test';
import { launchApp } from './app';

test('app shell renders with rail, sidebar, tabs and security settings', async () => {
  const { app, page } = await launchApp();
  try {
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Projects' })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Workspace views' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible();

    // Renderer must not have Node access.
    const hasRequire = await page.evaluate(() => typeof (globalThis as { require?: unknown }).require);
    expect(hasRequire).toBe('undefined');
    // Typed bridge is present and validated.
    const info = await page.evaluate(() => window.agentbase.invoke('app:info'));
    expect(info.name).toBe('AgentBase');
    await expect(
      page.evaluate(() => window.agentbase.invoke('settings:set', { theme: 'neon' } as never)),
    ).rejects.toThrow(/Invalid payload/);

    if (process.env.AGENTBASE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.AGENTBASE_SCREENSHOTS}/shell.png` });
  } finally {
    await app.close();
  }
});
