// Cross-platform executable resolution and safe argument handling. Never builds shell strings
// from untrusted input: on Windows, .cmd/.bat shims must run through cmd.exe, so arguments are
// validated against cmd metacharacters first.
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

const isWin = process.platform === 'win32';

export function which(cmd: string, envPath = process.env.PATH ?? process.env.Path ?? ''): string | null {
  const exts = isWin
    ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.toLowerCase())]
    : [''];
  const candidates =
    isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')
      ? [cmd]
      : envPath
          .split(delimiter)
          .filter(Boolean)
          .map((d) => join(d, cmd));
  for (const base of candidates) {
    for (const ext of exts) {
      const p = base + ext;
      try {
        if (!statSync(p).isFile()) continue;
        if (!isWin) accessSync(p, constants.X_OK);
        if (isWin && ext === '' && !extname(p)) continue; // extension-less files are not runnable on Windows
        return p;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

const CMD_UNSAFE = /[\r\n"%!^&|<>()]/;

/** Check an argument is safe to pass through cmd.exe (Windows .cmd/.bat shims). */
export function assertCmdSafe(arg: string): void {
  if (CMD_UNSAFE.test(arg))
    throw new Error(`Argument contains characters not allowed for a Windows .cmd launcher: ${arg}`);
}

export interface SpawnSpec {
  file: string;
  args: string[];
  /** Windows: args are a pre-quoted cmd.exe command line and must be passed through verbatim. */
  verbatim?: boolean;
}

/** Turn (resolved executable, args) into something CreateProcess / execvp can run directly. */
export function toSpawnSpec(resolved: string, args: string[]): SpawnSpec {
  if (isWin && /\.(cmd|bat)$/i.test(resolved)) {
    args.forEach(assertCmdSafe);
    assertCmdSafe(resolved);
    const comspec = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe';
    const quote = (s: string) => (/[\s]/.test(s) ? `"${s}"` : s);
    return { file: comspec, args: ['/d', '/s', '/c', `"${[resolved, ...args].map(quote).join(' ')}"`], verbatim: true };
  }
  return { file: resolved, args };
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run a program (no shell) and capture output. Resolves even on non-zero exit. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<RunResult> {
  const resolved = which(cmd) ?? cmd;
  const spec = toSpawnSpec(resolved, args);
  return new Promise((resolve) => {
    execFile(
      spec.file,
      spec.args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 60_000,
        env: opts.env ?? process.env,
        maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: !!spec.verbatim, // cmd.exe line is pre-quoted
      },
      (err, stdout, stderr) => {
        const code = err
          ? typeof (err as { code?: unknown }).code === 'number'
            ? (err as { code: number }).code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) });
      },
    );
  });
}
