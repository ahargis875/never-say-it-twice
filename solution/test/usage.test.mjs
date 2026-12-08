import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countSession, touch, unusedRules, rulesForFile } from '../lib/usage.mjs';
import { handle } from '../lib/hooks.mjs';
import { readState, writeState } from '../lib/state.mjs';
import { main } from '../lib/cli.mjs';
import { tempRepo, fakeIo } from './helpers.mjs';

async function addRule(root, obj) {
  const io = fakeIo({ cwd: root, stdin: JSON.stringify({ why: 'reason', quote: 'q', ...obj }) });
  await main(['add'], io);
  return io.stdout[0].match(/r-[0-9a-f]+/)[0];
}

const day = 24 * 60 * 60 * 1000;
const rule = (id, scope, saidAt, extra = {}) => ({ id, status: 'active', text: `rule ${id}`, scope, said_at: saidAt, history: [], ...extra });

test('a scoped rule that never applies is offered for retirement; others are not', () => {
  const t0 = new Date('2026-01-01T00:00:00Z');
  const state = {};
  countSession(state, t0);
  const rules = [
    rule('r-used', { paths: ['api/**'] }, t0.toISOString()),
    rule('r-idle', { tasks: ['billing'] }, t0.toISOString()),
    rule('r-glob', { global: true }, t0.toISOString()),
    rule('r-broke', { commands: ['deploy'] }, t0.toISOString(), { history: [{ at: new Date(t0.getTime() + 40 * day).toISOString(), event: 'broken' }] }),
  ];
  for (let i = 0; i < 25; i++) { countSession(state, t0); if (i % 5 === 0) touch(state, ['r-used'], new Date(t0.getTime() + (i + 20) * day)); }
  const now = new Date(t0.getTime() + 50 * day);
  assert.deepEqual(unusedRules(rules, state, now).map((u) => u.rule.id), ['r-idle']);
  assert.deepEqual(unusedRules(rules, state, new Date(t0.getTime() + 10 * day)), [], 'not before 30 days of history');
  assert.deepEqual(rulesForFile(rules, '/repo', '/repo/api/users.js').map((r) => r.id), ['r-used']);
});

test('hooks count sessions and mark delivered rules; session start asks about idle ones', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Billing totals use integer cents', scope: { tasks: ['billing'] } });
  await addRule(root, { text: 'Checkout never retries payments', scope: { tasks: ['checkout'] } });
  await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' });
  await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'fix the billing export' });
  const st = readState(root);
  assert.equal(st.use.sessions, 1);
  const ids = Object.keys(st.use.rules);
  assert.equal(ids.length, 1, 'only the billing rule applied');
  // Pretend 40 days and 25 sessions passed with only billing work.
  st.use.since = new Date(Date.now() - 40 * day).toISOString();
  st.use.sessions = 26;
  st.use.rules[ids[0]] = { at: new Date().toISOString(), session: 26 };
  writeState(root, st);
  const io = fakeIo({ cwd: root, now: new Date() });
  const { load } = await import('../lib/store.mjs');
  const led = load(root);
  for (const r of led.rules) r.said_at = new Date(Date.now() - 40 * day).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const { save } = await import('../lib/store.mjs');
  save(root, led);
  const out = JSON.stringify(await handle('SessionStart', { cwd: root, session_id: 's2', source: 'startup' }));
  assert.match(out, /Checkout never retries payments.*has not applied in \d+ sessions/);
  assert.doesNotMatch(out, /Billing totals.*has not applied/);
  await main(['unused'], io);
  assert.match(io.stdout.join('\n'), /Checkout never retries payments/);
});
