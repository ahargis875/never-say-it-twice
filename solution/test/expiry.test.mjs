import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkCondition, runExpiry, compareVersions, readVersion, baselineUntil } from '../lib/expiry.mjs';
import { main } from '../lib/cli.mjs';
import { handle } from '../lib/hooks.mjs';
import { load } from '../lib/store.mjs';
import { tempRepo, fakeIo, sh, write, commitAll } from './helpers.mjs';

function repoWithMain() {
  const root = tempRepo();
  sh(root, 'checkout', '-q', '-b', 'main');
  write(root, 'src/pages/checkout/index.js', 'export const x = 1;\n');
  commitAll(root, 'init');
  return root;
}

async function addRule(root, obj) {
  const io = fakeIo({ cwd: root, stdin: JSON.stringify({ why: 'reason', quote: 'q', ...obj }), now: new Date() });
  await main(['add'], io);
  return io.stdout[0].match(/r-[0-9a-f]+/)[0];
}

test('versions compare numerically', () => {
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('v2.0', '2.0.0'), 0);
  assert.ok(compareVersions('1.9.0', '2.0.0') < 0);
});

test('date, tag, version, file and commit conditions', () => {
  const root = repoWithMain();
  const now = new Date('2026-12-10T00:00:00Z');
  assert.ok(checkCondition(root, { type: 'date', date: '2026-12-10' }, {}, now).met);
  assert.ok(!checkCondition(root, { type: 'date', date: '2026-12-11' }, {}, now).met);
  assert.ok(!checkCondition(root, { type: 'tag-exists', tag: 'v2.0.0' }, {}).met);
  sh(root, 'tag', 'v2.0.0');
  assert.ok(checkCondition(root, { type: 'tag-exists', tag: 'v2.0.0' }, {}).met);
  write(root, 'package.json', '{"version":"1.4.0"}');
  assert.equal(readVersion(root).version, '1.4.0');
  assert.ok(!checkCondition(root, { type: 'version-gte', version: '2.0.0' }, {}).met);
  write(root, 'package.json', '{"version":"2.1.0"}');
  assert.ok(checkCondition(root, { type: 'version-gte', version: '2.0.0' }, {}).met);
  assert.ok(checkCondition(root, { type: 'file-missing', path: 'nope.txt' }, {}).met);
  assert.ok(!checkCondition(root, { type: 'file-exists', path: 'nope.txt' }, {}).met);
  const rule = { said_at: new Date(Date.now() - 60000).toISOString() };
  assert.ok(!checkCondition(root, { type: 'commit-matches', pattern: 'release 2' }, rule).met);
  commitAll(root, 'chore: release 2.1');
  assert.match(checkCondition(root, { type: 'commit-matches', pattern: 'release 2' }, rule).reason, /release 2\.1/);
  assert.ok(checkCondition(root, { type: 'ask', text: 'x' }, {}).ask);
});

test('branch-merged: diverged branch ends the rule only once merged', () => {
  const root = repoWithMain();
  sh(root, 'checkout', '-q', '-b', 'redesign');
  write(root, 'src/pages/checkout/index.js', 'export const x = 2;\n');
  commitAll(root, 'redesign checkout');
  sh(root, 'checkout', '-q', 'main');
  const until = baselineUntil(root, [{ type: 'branch-merged', branch: 'redesign', into: 'main' }]);
  assert.equal(until[0].baseline.merged, false);
  assert.ok(!checkCondition(root, until[0], {}).met);
  sh(root, 'merge', '-q', '--no-ff', '-m', 'Merge branch redesign', 'redesign');
  assert.match(checkCondition(root, until[0], {}).reason, /merged into main/);
});

test('branch-merged: a fresh branch at main is not "merged" until it gains commits that land', () => {
  const root = repoWithMain();
  sh(root, 'branch', 'redesign');
  const until = baselineUntil(root, [{ type: 'branch-merged', branch: 'redesign' }]);
  assert.equal(until[0].baseline.merged, true);
  assert.ok(!checkCondition(root, until[0], {}).met);
  sh(root, 'checkout', '-q', 'redesign');
  commitAll(root, 'work');
  sh(root, 'checkout', '-q', 'main');
  sh(root, 'merge', '-q', 'redesign');
  assert.ok(checkCondition(root, until[0], {}).met);
});

test('branch-merged: deleted branch counts when a merge commit names it', () => {
  const root = repoWithMain();
  const rule = { said_at: new Date(Date.now() - 60000).toISOString() };
  const c = { type: 'branch-merged', branch: 'redesign', into: 'main' };
  commitAll(root, 'start redesign notes');
  assert.ok(!checkCondition(root, c, rule).met, 'a mention without a merge is not enough');
  commitAll(root, 'Redesign checkout (#42)');
  commitAll(root, "Merge pull request #42 from team/redesign");
  assert.ok(checkCondition(root, c, rule).met);
});

test('end to end: a merge ends the rule, removes its file and SessionStart says so', async () => {
  const root = repoWithMain();
  sh(root, 'checkout', '-q', '-b', 'redesign');
  commitAll(root, 'redesign work');
  sh(root, 'checkout', '-q', 'main');
  const id = await addRule(root, { text: "Don't edit `src/pages/checkout/**`", kind: 'constraint', scope: { paths: ['src/pages/checkout/**'] }, until: { type: 'branch-merged', branch: 'redesign', into: 'main' } });
  assert.ok(fs.existsSync(path.join(root, '.claude', 'rules', `nsit-${id}.md`)));
  let out = await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' });
  assert.ok(!out.hookSpecificOutput.additionalContext.includes('Ended'));
  sh(root, 'merge', '-q', '--no-ff', '-m', 'Merge redesign', 'redesign');
  out = await handle('PostToolUse', { cwd: root, session_id: 's1', tool_name: 'Bash', tool_input: { command: 'git merge redesign' } });
  assert.match(out.hookSpecificOutput.additionalContext, new RegExp(`Ended ${id}.*merged into main`));
  assert.ok(!fs.existsSync(path.join(root, '.claude', 'rules', `nsit-${id}.md`)));
  const r = load(root).rules.find((x) => x.id === id);
  assert.equal(r.status, 'ended');
  assert.match(r.end_reason, /redesign was merged into main/);
});

test('ask conditions are raised once per session, never auto-ended', async () => {
  const root = repoWithMain();
  const id = await addRule(root, { text: 'Freeze the public API', scope: { global: true }, until: 'until the release ships' });
  const t1 = (await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' })).hookSpecificOutput.additionalContext;
  assert.match(t1, new RegExp(`Ask once: rule ${id}`));
  const t2 = (await handle('SessionStart', { cwd: root, session_id: 's1', source: 'compact' })).hookSpecificOutput.additionalContext;
  assert.ok(!t2.includes('Ask once'));
  assert.equal(runExpiry(root, load(root)).ended.length, 0);
});
