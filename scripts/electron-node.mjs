// Run a Node script with Electron's runtime (ELECTRON_RUN_AS_NODE) so native modules built
// for Electron (better-sqlite3) load in unit tests exactly as in the app.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const [script, ...args] = process.argv.slice(2);
if (!script) {
  console.error('usage: node scripts/electron-node.mjs <script> [...args]');
  process.exit(2);
}

const child = spawn(electronPath, [script, ...args], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'test' },
});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
