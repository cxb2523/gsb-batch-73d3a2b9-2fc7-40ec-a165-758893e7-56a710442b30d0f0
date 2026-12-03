/**
 * Bundle test/verify-thumbnails.mjs together with the real TypeScript
 * thumbnail modules (alias `obsidian` to a local stub) and run it with Node.
 *
 * Usage: node test/run-verification.mjs   (or: npm run verify)
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const buildDir = path.join(here, '.build');
const outfile = path.join(buildDir, 'verify-thumbnails.mjs');

fs.mkdirSync(buildDir, { recursive: true });

await build({
  entryPoints: [path.join(here, 'verify-thumbnails.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile,
  logLevel: 'info',
  alias: {
    obsidian: path.join(here, 'fakes', 'obsidian-stub.mjs'),
  },
});

const result = spawnSync(process.execPath, [outfile], {
  stdio: 'inherit',
  cwd: root,
});

process.exit(result.status ?? 0);
