// Prepare native modules for Electron:
//  - better-sqlite3 is rebuilt for the Electron ABI.
//  - node-pty ships N-API prebuilds (ABI-stable) and is not rebuilt, but on macOS its
//    `spawn-helper` binary can lose its execute bit during npm install ("posix_spawnp failed").
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { rebuild } from '@electron/rebuild';

const require = createRequire(import.meta.url);

function fixSpawnHelper() {
  if (process.platform === 'win32') return;
  let root;
  try {
    root = dirname(require.resolve('node-pty/package.json'));
  } catch {
    return;
  }
  const candidates = [join(root, 'build', 'Release', 'spawn-helper')];
  const prebuilds = join(root, 'prebuilds');
  if (existsSync(prebuilds)) {
    for (const d of readdirSync(prebuilds)) candidates.push(join(prebuilds, d, 'spawn-helper'));
  }
  for (const f of candidates) {
    if (existsSync(f)) {
      chmodSync(f, 0o755);
      console.log(`[rebuild-native] made executable: ${f}`);
    }
  }
}

fixSpawnHelper();

if (process.env.AGENTBASE_SKIP_REBUILD) {
  console.log('[rebuild-native] skipped (AGENTBASE_SKIP_REBUILD)');
  process.exit(0);
}

const electronVersion = require('electron/package.json').version;

try {
  await rebuild({
    buildPath: process.cwd(),
    electronVersion,
    onlyModules: ['better-sqlite3'],
    force: true,
  });
  console.log(`[rebuild-native] better-sqlite3 rebuilt for Electron ${electronVersion}`);
} catch (err) {
  console.error('[rebuild-native] failed:', err?.message ?? err);
  process.exit(1);
}
