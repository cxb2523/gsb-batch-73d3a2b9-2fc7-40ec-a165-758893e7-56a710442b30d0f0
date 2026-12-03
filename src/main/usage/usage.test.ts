import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection';
import { ftsQuery, toPlain } from '../history/history';
import { exportCsv, summary, tokensToday } from './usage';

function db() {
  const d = openDatabase(':memory:');
  d.prepare("INSERT INTO provider_profiles (id,label,base_url,created_at) VALUES ('or','OpenRouter','x',0)").run();
  const ins = d.prepare(
    'INSERT INTO usage_events (ts, session_id, workspace_id, provider_id, model_id, status_code, latency_ms, prompt_tokens, completion_tokens, error, was_fallback, streamed, rule_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  const now = Date.now();
  ins.run(now, 's1', 'w', 'or', 'm1', 200, 100, 10, 5, null, 0, 1, 'planner');
  ins.run(now, 's1', 'w', 'or', 'm1', 429, 50, null, null, 'rate', 0, 0, null);
  ins.run(now, 's2', 'w', 'or', 'm2', 200, 300, 20, 10, '=HYPERLINK("x")', 1, 1, 'executor');
  return d;
}

describe('usage summary', () => {
  it('aggregates totals, errors, 429s, fallbacks and groupings', () => {
    const s = summary(db(), 0, Date.now() + 1000);
    expect(s.totals).toEqual({ requests: 3, promptTokens: 30, completionTokens: 15, errors: 1, e429: 1, fallbacks: 1 });
    expect(s.byModel[0]).toMatchObject({ model: 'm1', requests: 2, avgLatencyMs: 75 });
    expect(s.byProvider[0]).toMatchObject({ label: 'OpenRouter', requests: 3, tokens: 45, e429: 1 });
    expect(s.byRule).toEqual(expect.arrayContaining([{ rule: 'planner', requests: 1 }]));
  });
  it('exports CSV safely (formula injection neutralised)', () => {
    const csv = exportCsv(db(), 0, Date.now() + 1000);
    expect(csv.split('\n')[0]).toMatch(/^time,session_id/);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('counts tokens today for budgets', () => {
    expect(tokensToday(db(), 'or')).toBe(45);
  });
});

describe('history helpers', () => {
  it('builds safe FTS queries', () => {
    expect(ftsQuery('foo "bar" AND')).toBe('"foo" "bar" "AND"*');
    expect(ftsQuery('   ')).toBeNull();
  });
  it('flattens carriage-return redraws and ANSI', () => {
    expect(toPlain('⠋ Thinking\r⠙ Thinking\rDone\x1b[0m\r\nnext')).toBe('Done\nnext');
  });
});
