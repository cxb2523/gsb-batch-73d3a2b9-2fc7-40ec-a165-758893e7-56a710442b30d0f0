import { describe, expect, it } from 'vitest';
import { assertCmdSafe, run, toSpawnSpec, which } from './exec';

describe('exec helpers', () => {
  it('finds node on PATH', () => {
    expect(which('node')).toBeTruthy();
    expect(which('definitely-not-a-real-binary-xyz')).toBeNull();
  });

  it('rejects cmd.exe metacharacters', () => {
    for (const bad of ['a&b', 'a|b', 'x"y', '%PATH%', 'a\nb', '^', 'a>b']) expect(() => assertCmdSafe(bad)).toThrow();
    expect(() => assertCmdSafe('--model agentbase/qwen-2.5:7b')).not.toThrow();
  });

  it('passes non-shim executables through unchanged', () => {
    expect(toSpawnSpec('/usr/bin/git', ['status'])).toEqual({ file: '/usr/bin/git', args: ['status'] });
  });

  it.runIf(process.platform === 'win32')('wraps .cmd shims through cmd.exe', () => {
    const spec = toSpawnSpec('C:\\npm\\opencode.cmd', ['--continue']);
    expect(spec.file.toLowerCase()).toContain('cmd.exe');
    expect(spec.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(() => toSpawnSpec('C:\\npm\\opencode.cmd', ['x & calc'])).toThrow();
  });

  it('runs a program without a shell and captures output', async () => {
    const r = await run(process.execPath, ['-e', 'process.stdout.write("ok")'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('ok');
  });
});
