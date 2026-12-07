import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../lib/hooks.mjs';
import { main } from '../lib/cli.mjs';
import { readState } from '../lib/state.mjs';
import { fit, deliveryLine } from '../lib/deliver.mjs';
import { tempRepo, fakeIo } from './helpers.mjs';

async function addRule(root, obj) {
  const io = fakeIo({ cwd: root, stdin: JSON.stringify({ why: 'reason', quote: 'q', ...obj }) });
  await main(['add'], io);
  return io.stdout[0].match(/r-[0-9a-f]+/)[0];
}
const text = (out) => out?.hookSpecificOutput?.additionalContext || '';

test('task rule is delivered once per session, only for matching prompts', async () => {
  const root = tempRepo();
  const id = await addRule(root, { text: "Don't change the checkout total rounding", scope: { tasks: ['checkout'] } });
  assert.equal(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'add a footer link' })), '');
  const first = text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'fix the checkout page' }));
  assert.match(first, new RegExp(`Project rules for this task.*\\n- Don't change the checkout total rounding — reason \\(Normurod, \\d{4}-\\d{2}-\\d{2}\\) \\[${id}\\]`, 's'));
  assert.equal(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'checkout again' })), '');
  assert.match(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's2', prompt: 'checkout again' })), /checkout total rounding/);
});

test('path rule is delivered when the prompt names its folder, not others', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Handlers return Result', scope: { paths: ['api/**'] } });
  assert.equal(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'add a page in web/' })), '');
  assert.match(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'add a handler in api/' })), /Handlers return Result/);
});

test('global rules are never injected by hooks (CLAUDE.md has them)', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Use pnpm', scope: { global: true } });
  assert.equal(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'use pnpm for checkout' })), '');
  assert.equal(await handle('PreToolUse', { cwd: root, session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm i' } }), null);
});

test('command rule is delivered before a matching Bash command, once', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Run tests with `npm run test:unit`', kind: 'lesson', scope: { commands: ['^npm (run )?test\\b'] }, instead: '`npm run test:unit`' });
  const ev = (command) => handle('PreToolUse', { cwd: root, session_id: 's1', tool_name: 'Bash', tool_input: { command } });
  assert.equal(await ev('ls'), null);
  const out = await ev('cd api && npm test');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny', 'a lesson with an alternative stops the known-bad command once');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Run `npm run test:unit` instead/);
  assert.equal(await ev('npm test'), null, 'second attempt goes through');
  assert.equal(await handle('PreToolUse', { cwd: root, session_id: 's1', tool_name: 'Read', tool_input: { file_path: 'x' } }), null);
});

test('a command rule without an alternative is a reminder, not a block', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Deploys need a changelog entry', scope: { commands: ['deploy'] } });
  const out = await handle('PreToolUse', { cwd: root, session_id: 's1', tool_name: 'Bash', tool_input: { command: './deploy.sh' } });
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined);
  assert.match(text(out), /changelog entry/);
});

test('after compaction, rules shown earlier are sent again', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Checkout totals use integer cents', scope: { tasks: ['checkout'] } });
  await addRule(root, { text: 'Unrelated deploy rule', scope: { tasks: ['deploy'] } });
  await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' });
  await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'checkout bug' });
  const again = text(await handle('SessionStart', { cwd: root, session_id: 's1', source: 'compact' }));
  assert.match(again, /already given in this session[\s\S]*integer cents/);
  assert.ok(!again.includes('Unrelated deploy rule'));
  const fresh = text(await handle('SessionStart', { cwd: root, session_id: 's9', source: 'startup' }));
  assert.ok(!fresh.includes('integer cents'));
});

test('subagents get the scoped rules the session is following', async () => {
  const root = tempRepo();
  await addRule(root, { text: 'Checkout totals use integer cents', scope: { tasks: ['checkout'] } });
  assert.equal(await handle('SubagentStart', { cwd: root, session_id: 's1', agent_type: 'Explore' }), null);
  await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'checkout bug' });
  const out = await handle('SubagentStart', { cwd: root, session_id: 's1', agent_type: 'Explore' });
  assert.equal(out.hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.match(text(out), /integer cents/);
});

test('injection stays within the per-turn budget and is tallied', async () => {
  const root = tempRepo();
  const W = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu amber cobalt indigo scarlet'.split(' ');
  for (let i = 0; i < 30; i++) await addRule(root, { text: `Checkout rule number ${W[i]} ${W[(i * 7) % 30]}zz with some extra words to make it longer`, scope: { tasks: ['checkout'] } });
  const t = text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'checkout work' }));
  assert.ok(t.length / 4 <= 420, `injected ~${Math.ceil(t.length / 4)} tokens`);
  assert.match(t, /\+\d+ more: r-/);
  const sess = readState(root).sessions.s1;
  assert.ok(sess.tokens > 0 && sess.injected.length === 1);
  // Not-yet-shown rules come on the next matching prompt.
  assert.match(text(await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'more checkout work' })), /Checkout rule number/);
});

test('fit and deliveryLine', () => {
  const r = { id: 'r-1', text: 'T', why: 'W', said_by: 'D', said_at: '2026-12-07T00:00:00Z', instead: 'X', until: [{ type: 'tag-exists', tag: 'v2' }] };
  assert.equal(deliveryLine(r), '- T — W (D, 2026-12-07) [r-1] Instead: X. Until tag `v2` exists.');
  assert.deepEqual(fit('H', []), { text: '', shown: [] });
  assert.equal(fit('H', [r], 1).shown.length, 1, 'at least one rule always fits');
});
