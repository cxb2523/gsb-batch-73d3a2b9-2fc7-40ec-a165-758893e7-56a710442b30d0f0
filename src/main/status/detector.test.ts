import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OpenCodeAdapter } from '../adapters/opencode';
import { DEFAULT_DETECTOR, StatusDetector, stripAnsi } from './detector';

// Fixtures are hand-written approximations of OpenCode TUI output (JSONL of {t, d}); real
// recordings can be dropped into ./fixtures and asserted the same way.
function load(name: string): { t: number; d: string }[] {
  return readFileSync(join(__dirname, 'fixtures', name), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { t: number; d: string });
}

const patterns = new OpenCodeAdapter().waitingPatterns;
const make = () => new StatusDetector({ ...DEFAULT_DETECTOR, waitingPatterns: patterns }, 0);

function replay(d: StatusDetector, records: { t: number; d: string }[]): void {
  for (const r of records) d.output(r.d, r.t);
}

describe('stripAnsi', () => {
  it('removes CSI, OSC and control sequences', () => {
    expect(stripAnsi('\u001b[1mBold\u001b[0m \u001b]0;title\u0007ok\r\n')).toBe('Bold ok\n');
  });
});

describe('StatusDetector on recorded transcripts', () => {
  it('starting → working → waiting on a permission prompt, then working again after the user answers', () => {
    const d = make();
    expect(d.evaluate(0)).toBe('starting');
    const rec = load('opencode-permission.jsonl');
    replay(d, rec);
    const last = rec[rec.length - 1]!.t;
    expect(d.evaluate(last + 100)).toBe('working'); // not quiet long enough yet
    expect(d.evaluate(last + 700)).toBe('waiting');
    expect(d.evaluate(last + 10_000)).toBe('waiting'); // stays waiting, never decays to idle
    expect(d.input(last + 11_000)).toBe('working');
    expect(d.evaluate(last + 11_000 + 3000)).not.toBe('waiting');
  });

  it('a finished answer that merely mentions "allow" text goes idle, not waiting', () => {
    const d = make();
    const rec = load('opencode-working-idle.jsonl');
    replay(d, rec);
    const last = rec[rec.length - 1]!.t;
    expect(d.evaluate(last + 500)).toBe('working');
    // The text "allow once or allow always" appears in prose but not as a prompt pattern match.
    expect(d.evaluate(last + 3000)).toBe('idle');
  });

  it('in-flight gateway requests mean working even without output', () => {
    const d = make();
    d.output('hello', 10);
    expect(d.evaluate(5000)).toBe('idle');
    expect(d.setInflight(1, 5001)).toBe('working');
    expect(d.evaluate(60_000)).toBe('working');
    expect(d.setInflight(0, 60_001)).toBe('idle');
  });

  it('only the latest burst counts: an old prompt scrolled away does not re-trigger waiting', () => {
    const d = make();
    d.output('Permission required\r\nAllow once  Reject', 0);
    expect(d.evaluate(1000)).toBe('waiting');
    d.input(1500);
    d.output('running npm test…\r\n', 2000);
    d.output('All tests passed\r\n', 6000);
    expect(d.evaluate(9000)).toBe('idle');
  });

  it('maps exit codes', () => {
    expect(make().exit(0)).toBe('exited');
    expect(make().exit(3)).toBe('error');
  });

  it('a session that never prints goes from starting to idle', () => {
    const d = make();
    expect(d.evaluate(1000)).toBe('starting');
    expect(d.evaluate(DEFAULT_DETECTOR.startingTimeoutMs + 1)).toBe('idle');
  });

  it('computes the next deadline so the tracker can re-evaluate without polling', () => {
    const d = make();
    d.output('x', 100);
    expect(d.nextDeadline(100)).toBe(100 + DEFAULT_DETECTOR.waitingQuietMs);
    expect(d.nextDeadline(100 + DEFAULT_DETECTOR.waitingQuietMs)).toBe(100 + DEFAULT_DETECTOR.idleAfterMs);
    expect(d.nextDeadline(100 + DEFAULT_DETECTOR.idleAfterMs)).toBeNull();
  });
});
