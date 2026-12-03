// Shared launcher for Electron smoke tests. Requires `npm run build` first.
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function launchApp(
  extraEnv: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), 'agentbase-e2e-'));
  const app = await electron.launch({
    // Linux CI has no keyring: use Chromium's basic password store for tests only.
    args: ['.', ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, AGENTBASE_USER_DATA: userData, AGENTBASE_E2E: '1', ...extraEnv } as Record<string, string>,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, userData };
}
