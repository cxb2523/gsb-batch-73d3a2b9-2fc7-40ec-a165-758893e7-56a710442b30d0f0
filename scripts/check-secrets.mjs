#!/usr/bin/env node
// Secret / hygiene scanner used by the pre-commit hook and CI.
//   node scripts/check-secrets.mjs --staged   -> scan files staged for commit (index contents)
//   node scripts/check-secrets.mjs --all      -> scan every tracked file
// A line containing the marker "agentbase-secret-scan: allow" is skipped (use only for test fixtures).
// No dependencies; works on Windows, macOS and Linux.

import { execFileSync } from 'node:child_process';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOW_MARKER = 'agentbase-secret-scan: allow';

const SECRET_PATTERNS = [
  ['Private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/],
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI-style API key', /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{32,}/],
  ['OpenRouter API key', /\bsk-or-v1-[a-f0-9]{32,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['NVIDIA API key', /\bnvapi-[A-Za-z0-9_-]{30,}/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ['Generic assigned secret', /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][A-Za-z0-9_\-/+=]{24,}["']/i],
];

const FORBIDDEN_PATHS = [
  ['.env file', (p) => /(^|\/)\.env(\..+)?$/.test(p) && !/\.env\.example$/.test(p)],
  ['private key / certificate file', (p) => /\.(pem|key|p12|pfx)$/i.test(p)],
  [
    'build output',
    (p) =>
      (/^(dist|out|release|build)\//.test(p) && p !== 'build/icon.png') || // the app icon is a source asset
      /(^|\/)node_modules\//.test(p),
  ],
  ['database file', (p) => /\.(sqlite|db)(-wal|-shm|-journal)?$/i.test(p)],
  ['release binary', (p) => /\.(exe|dmg|AppImage|deb|rpm|msi|snap)$/i.test(p)],
];

function git(args, opts = {}) {
  return execFileSync('git', args, { maxBuffer: 256 * 1024 * 1024, ...opts });
}

const mode = process.argv.includes('--all') ? 'all' : 'staged';

const files =
  mode === 'all'
    ? git(['ls-files', '-z']).toString('utf8').split('\0').filter(Boolean)
    : git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).toString('utf8').split('\0').filter(Boolean);

const problems = [];

for (const file of files) {
  const posix = file.replace(/\\/g, '/');
  for (const [label, test] of FORBIDDEN_PATHS) {
    if (test(posix)) problems.push(`${posix}: ${label} must not be committed`);
  }

  let buf;
  try {
    buf = mode === 'all' ? git(['show', `HEAD:${posix}`]) : git(['show', `:${posix}`]);
  } catch {
    continue; // deleted / unreadable (e.g. --all before first commit)
  }

  if (buf.length > MAX_FILE_BYTES) {
    problems.push(`${posix}: ${(buf.length / 1024 / 1024).toFixed(1)} MB exceeds the 5 MB limit`);
    continue;
  }
  if (buf.includes(0)) continue; // binary

  const lines = buf.toString('utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.includes(ALLOW_MARKER)) return;
    for (const [label, re] of SECRET_PATTERNS) {
      if (re.test(line)) problems.push(`${posix}:${i + 1}: possible ${label}`);
    }
  });
}

if (problems.length) {
  console.error('\nSecret/hygiene check FAILED:\n');
  for (const p of problems) console.error('  - ' + p);
  console.error(
    "\nRemove the value (use the app's encrypted key storage or an untracked .env)." +
      '\nIf a real secret was already pushed, rotate it immediately.\n',
  );
  process.exit(1);
}
console.log(`Secret/hygiene check passed (${files.length} file(s), mode: ${mode}).`);
