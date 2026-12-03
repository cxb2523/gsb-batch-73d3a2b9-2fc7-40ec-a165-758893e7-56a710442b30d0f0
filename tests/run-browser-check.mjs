// Runs tests/browser/chain-check.html in the installed Chrome/Edge headless and
// reads the rendered result from `--dump-dom`. The check page exercises the
// REAL Web Audio implementation (with a connect/disconnect call recorder) and
// renders PASS/FAIL lines into the DOM.
//
//   npm run test:browser
//
// A dedicated temporary --user-data-dir is used. Headless --dump-dom exits on
// its own after printing the DOM; as a backstop the spawned process tree is
// torn down by its recorded PID only (system taskkill, /PID ... /T), and the
// profile directory is removed. No global process kills are performed.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start_static_server, server_url, REPO_ROOT } from './static-server.mjs';

const CHECK_PATH = '/tests/browser/chain-check.html';
const RUN_TIMEOUT_MS = 90000;

function find_browser() {
	const candidates = [
		process.env.COMET_BROWSER,
		process.env.CHROME_BIN,
		'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
		'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
	].filter(Boolean);
	return candidates.find((candidate) => {
		try {
			return fs.existsSync(candidate);
		} catch {
			return false;
		}
	});
}

function decode_html(text) {
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

function parse_result(dom) {
	const banner_match = dom.match(/<h1 id="result"[^>]*>([\s\S]*?)<\/h1>/);
	const log_match = dom.match(/<pre id="log">([\s\S]*?)<\/pre>/);
	const banner = banner_match ? decode_html(banner_match[1]).trim() : '(result banner missing)';
	const log = log_match ? decode_html(log_match[1]).trim() : '';
	const lines = log
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const pass_lines = lines.filter((line) => line.startsWith('PASS'));
	const fail_lines = lines.filter((line) => line.startsWith('FAIL'));
	const all_passed = /^ALL\s+\d+\s+CHECKS\s+PASSED/.test(banner) && fail_lines.length === 0 && pass_lines.length > 0;
	return { banner, lines, pass_count: pass_lines.length, fail_count: fail_lines.length, all_passed };
}

function kill_tree_by_pid(pid) {
	try {
		const system_taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
		execFileSync(system_taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
	} catch {
		/* process already exited or cleanup unsupported */
	}
}

async function main() {
	const browser_path = find_browser();
	if (!browser_path) {
		console.error('Could not find Chrome or Edge. Set CHROME_BIN or COMET_BROWSER to the browser executable.');
		process.exit(2);
	}

	const server = await start_static_server(REPO_ROOT, 0);
	const page_url = server_url(server, CHECK_PATH);
	const profile_dir = path.join(os.tmpdir(), `comet-chain-check-${process.pid}-${Date.now()}`);
	fs.mkdirSync(profile_dir, { recursive: true });

	const browser_args = [
		'--headless=new',
		'--disable-gpu',
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-extensions',
		'--disable-background-networking',
		'--virtual-time-budget=10000',
		`--user-data-dir=${profile_dir}`,
		'--dump-dom',
		page_url
	];

	const child = spawn(browser_path, browser_args, { stdio: ['ignore', 'pipe', 'pipe'] });
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (chunk) => {
		stdout += chunk.toString();
	});
	child.stderr.on('data', (chunk) => {
		stderr += chunk.toString();
	});

	let timed_out = false;
	const timeout = setTimeout(() => {
		timed_out = true;
		try {
			child.kill();
		} catch {
			/* noop */
		}
		kill_tree_by_pid(child.pid);
	}, RUN_TIMEOUT_MS);

	const exit_code = await new Promise((resolve) => {
		child.on('exit', (code) => resolve(code));
	});
	clearTimeout(timeout);

	let result = null;
	try {
		result = parse_result(stdout);
	} catch (error) {
		console.error('Failed to parse browser output:', error.message);
	}

	if (timed_out) {
		console.error(`Browser check timed out after ${RUN_TIMEOUT_MS / 1000}s.`);
	}
	if (result) {
		for (const line of result.lines) {
			console.log(line);
		}
		console.log(`\nReal-browser check (${path.basename(browser_path)}): ${result.pass_count} PASS / ${result.fail_count} FAIL — ${result.banner}`);
	} else {
		console.error('No check result could be parsed from browser DOM.');
	}
	if (stderr.trim()) {
		// Chrome prints benign crashpad/GPU noise; only show the tail on failure.
		if (!result || !result.all_passed || timed_out) {
			console.error('--- browser stderr (tail) ---\n' + stderr.slice(-1500));
		}
	}

	try {
		server.close();
	} catch {
		/* noop */
	}
	try {
		fs.rmSync(profile_dir, { recursive: true, force: true });
	} catch {
		/* profile cleanup is best-effort */
	}

	process.exit(timed_out || !result || !result.all_passed ? 1 : 0);
}

main();
