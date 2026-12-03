import { describe, expect, it } from 'vitest';
import { DEFAULT_DETECTOR, StatusDetector } from './detector';

describe('isAgentBusy (turn boundary)', () => {
  const make = () => new StatusDetector({ ...DEFAULT_DETECTOR, waitingPatterns: [/\[y\/n\]/i] }, 0);

  it('keystroke echo does not count as the agent working', () => {
    const d = make();
    d.output('ready\r\n', 0);
    expect(d.isAgentBusy(5000)).toBe(false);
    // The user types; the TUI echoes each character right away.
    for (let t = 5000; t < 5500; t += 100) {
      d.input(t);
      d.output('x', t + 5);
    }
    expect(d.isAgentBusy(5600)).toBe(false);
  });

  it('agent output and in-flight requests mean busy; a prompt does not', () => {
    const d = make();
    d.output('thinking…', 100);
    expect(d.isAgentBusy(200)).toBe(true);
    d.setInflight(1, 10_000);
    expect(d.isAgentBusy(10_000)).toBe(true);
    d.setInflight(0, 10_001);
    d.output('Apply? [y/n] ', 20_000);
    expect(d.isAgentBusy(20_100)).toBe(false);
  });
});
