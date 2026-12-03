/**
 * Entry point for tests/lifecycle-harness.html.
 * Runs the A1-A6 scenario, renders a human-readable report, and publishes
 * the machine-readable result at window.__VERIFICATION_RESULT__ for the
 * zero-dependency CDP runner (tests/run-verification.mjs).
 */
import { runLifecycleChecks } from './lifecycle-scenario.js';

function renderReport(result) {
  const summary = document.getElementById('summary');
  const list = document.getElementById('check-list');
  const fatal = document.getElementById('fatal');
  const raw = document.getElementById('raw-json');

  if (result.fatalError) {
    fatal.style.display = 'block';
    fatal.textContent = result.fatalError;
  }

  summary.textContent = result.ok
    ? `PASS — ${result.passedChecks}/${result.totalChecks} 项检查通过`
    : `FAIL — ${result.passedChecks}/${result.totalChecks} 项检查通过`;
  summary.className = result.ok ? 'pass' : 'fail';
  document.title = result.ok ? 'VERIFICATION_PASS' : 'VERIFICATION_FAIL';

  list.innerHTML = '';
  for (const c of result.checks || []) {
    const li = document.createElement('li');
    li.className = c.ok ? 'pass' : 'fail';

    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.textContent = c.ok ? '✓' : '✗';

    const body = document.createElement('span');
    const name = document.createElement('div');
    name.textContent = `[${c.id}] ${c.name}`;
    body.appendChild(name);
    if (c.detail) {
      const detail = document.createElement('div');
      detail.className = 'detail';
      detail.textContent = c.detail;
      body.appendChild(detail);
    }

    li.appendChild(mark);
    li.appendChild(body);
    list.appendChild(li);
  }

  raw.textContent = JSON.stringify(result, null, 2);
}

try {
  const result = await runLifecycleChecks();
  window.__VERIFICATION_RESULT__ = result;
  renderReport(result);
} catch (err) {
  const result = {
    ok: false,
    fatalError: String(err && err.stack ? err.stack : err),
    checks: [],
    audits: []
  };
  window.__VERIFICATION_RESULT__ = result;
  renderReport(result);
}
