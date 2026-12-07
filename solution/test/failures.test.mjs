import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryCommand, patternFor, signature, isFixFor, lessonDraft, firstErrorLine } from '../lib/failures.mjs';
import { handle } from '../lib/hooks.mjs';
import { load } from '../lib/store.mjs';
import { readState } from '../lib/state.mjs';
import { matchesCommand } from '../lib/scope.mjs';
import { tempRepo } from './helpers.mjs';
import { FAKE_SECRETS } from './scrub.test.mjs';

const NPM_MISSING = 'Exit code 1\nnpm error Missing script: "test"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run';

test('primary command and patterns', () => {
  assert.equal(primaryCommand('cd /repo/api && npm test 2>&1'), 'npm test');
  assert.equal(primaryCommand('npm test 2>&1 | tail -50'), 'npm test');
  assert.equal(primaryCommand('export X=1; pytest -q'), 'pytest -q');
  assert.equal(patternFor('npm test'), '^npm\\s+test(\\s|$)');
  assert.equal(patternFor('python -m pytest -x'), '^python\\s+-m\\s+pytest(\\s|$)');
  assert.equal(patternFor('pnpm -F api test'), '^pnpm\\s+-F\\s+api\\s+test(\\s|$)');
  assert.ok(matchesCommand([patternFor('npm test')], 'cd x && npm test -- --watch'));
  assert.ok(!matchesCommand([patternFor('npm test')], 'npm run test:unit'));
});

test('first useful error line, scrubbed', () => {
  assert.equal(firstErrorLine(NPM_MISSING), 'Missing script: "test"');
  assert.equal(firstErrorLine('Exit code 4\nERROR: usage: pytest [options]'), 'ERROR: usage: pytest [options]');
  assert.ok(!firstErrorLine(`Exit code 1\nerror: bad token ${FAKE_SECRETS[0]}`).includes(FAKE_SECRETS[0]));
});

test('what counts as a fix', () => {
  const f = signature('npm test', NPM_MISSING);
  assert.ok(f.commandLevel);
  assert.ok(isFixFor(f, 'npm run test:unit'));
  assert.ok(isFixFor(f, 'cd api && pnpm test'));
  assert.ok(!isFixFor(f, 'npm test'), 'same command again = the code was fixed');
  assert.ok(!isFixFor(f, 'git status'));
  assert.ok(isFixFor(signature('pytest', 'ModuleNotFoundError: No module named app'), 'python -m pytest'));
  assert.ok(isFixFor(signature('npm run build', 'Missing script: "build"'), 'make build'), 'same purpose across tools');
  assert.ok(!isFixFor(signature('ls foo', 'No such file'), 'ls bar'), 'not a build/test tool');
  assert.ok(isFixFor(signature('make test', 'Error: config missing'), 'make check'), 'test and check serve the same purpose');
  assert.ok(!isFixFor(signature('make test', 'Error: config missing'), 'make deploy'));
  assert.ok(!signature('npm test', 'Exit code 1\n  ✖ adds numbers\n  AssertionError: 3 !== 4').commandLevel);
});

test('lesson draft is a complete rule', () => {
  const d = lessonDraft(signature('npm test', NPM_MISSING), 'npm run test:unit');
  assert.deepEqual(d.scope, { commands: ['^npm\\s+test(\\s|$)'] });
  assert.equal(d.text, 'Use `npm run test:unit`, not `npm test`');
  assert.equal(d.instead, '`npm run test:unit`');
  assert.match(d.why, /Missing script/);
});

const S = 's1';
const fail = (root, command, error) => handle('PostToolUseFailure', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command }, error });
const ok = (root, command) => handle('PostToolUse', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '' } });
const pre = (root, command, session_id = S) => handle('PreToolUse', { cwd: root, session_id, tool_name: 'Bash', tool_input: { command } });

test('command-level failure then a fix records a lesson automatically', async () => {
  const root = tempRepo();
  assert.equal(await fail(root, 'npm test', NPM_MISSING), null);
  const out = await ok(root, 'npm run test:unit');
  assert.match(out.hookSpecificOutput.additionalContext, /Recorded lesson r-[0-9a-f]+: Use `npm run test:unit`, not `npm test`/);
  const [lesson] = load(root).rules;
  assert.equal(lesson.kind, 'lesson');
  assert.equal(lesson.said_by, 'Normurod');
  assert.match(lesson.source, /observed/);
  // Next session: listed at start, and the bad command is stopped once.
  const start = await handle('SessionStart', { cwd: root, session_id: 's2', source: 'startup' });
  assert.match(start.hookSpecificOutput.additionalContext, /Command lessons from earlier sessions[\s\S]*Use `npm run test:unit`, not `npm test`/);
  const p = await pre(root, 'npm test', 's2');
  assert.equal(p.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(await pre(root, 'npm test', 's2'), null);
  assert.equal(await pre(root, 'npm run test:unit', 's2'), null);
});

test('a failure about the code asks Claude instead of recording', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', 'Exit code 1\nAssertionError: expected 3 to equal 4');
  const out = await ok(root, 'npm run test:unit');
  assert.match(out.hookSpecificOutput.additionalContext, /If that will hold next time.*"kind":"lesson"/s);
  assert.equal(load(root).rules.length, 0);
  assert.equal(readState(root).pending.strong, true);
});

test('no lesson for re-running the same command, unrelated commands, or old failures', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', NPM_MISSING);
  assert.equal(await ok(root, 'npm test'), null);
  assert.equal(await ok(root, 'git status'), null);
  await fail(root, 'npm run build', 'Missing script: "build"');
  for (let i = 0; i < 7; i++) await ok(root, `echo ${i}`);
  assert.equal(await ok(root, 'npm run compile'), null, 'outside the pairing window');
  assert.equal(load(root).rules.length, 0);
});

test('running the bad command anyway counts as breaking the lesson', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', NPM_MISSING);
  await ok(root, 'npm run test:unit');
  const out = await fail(root, 'npm test', NPM_MISSING);
  assert.match(out.hookSpecificOutput.additionalContext, /lesson r-[0-9a-f]+ warns about/);
  assert.equal(load(root).rules[0].broken, 1);
});

test('an existing lesson is not recorded twice', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', NPM_MISSING);
  await ok(root, 'npm run test:unit');
  await fail(root, 'npm test', NPM_MISSING);
  await ok(root, 'npm run test:unit');
  assert.equal(load(root).rules.length, 1);
});

test('a piped failure (exit code hidden by tail) still counts', async () => {
  const root = tempRepo();
  const piped = await handle('PostToolUse', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command: 'npm test 2>&1 | tail -50' }, tool_response: { stdout: '> calc@ test\nError: missing workspace configuration\nnpm error Lifecycle script failed' } });
  assert.equal(piped, null);
  const out = await ok(root, 'npm run test:unit 2>&1 | tail -20');
  assert.match(out.hookSpecificOutput.additionalContext, /Recorded lesson .*Use `npm run test:unit`, not `npm test`/);
  assert.equal(await handle('PostToolUse', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command: 'cat a | grep error' }, tool_response: { stdout: 'no such file or directory error' } }), null, 'not a build/test tool');
});

test('a piped run that still fails is never taken as the fix', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', NPM_MISSING);
  const out = await handle('PostToolUse', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command: 'node --test test/ 2>&1 | tail -15' }, tool_response: { stdout: "Could not find '/x/test/'\n# tests 1\n# fail 1" } });
  assert.equal(out, null);
  assert.equal(load(root).rules.length, 0);
  const out2 = await handle('PostToolUse', { cwd: root, session_id: S, tool_name: 'Bash', tool_input: { command: 'npm run test:unit | tail' }, tool_response: { stdout: 'not ok 1 - adds\n# pass 0\n# fail 1' } });
  assert.equal(out2, null);
  assert.equal(load(root).rules.length, 0);
  await ok(root, 'npm run test:unit 2>&1 | tail -5');
  const texts = load(root).rules.map((r) => r.text).sort();
  assert.deepEqual(texts, ['Use `npm run test:unit`, not `node --test test/`', 'Use `npm run test:unit`, not `npm test`'], 'clean output fixes both earlier failures');
});

test('one working command resolves every failure it fixes', async () => {
  const root = tempRepo();
  await fail(root, 'npm test', NPM_MISSING);
  await fail(root, 'npm run test:all', 'npm error Missing script: "test:all"');
  await ok(root, 'npm run test:unit');
  assert.equal(load(root).rules.length, 2);
});

// Block 8 fixes: the command was the fix when nothing changed in between.
const S2 = 's-noedit';
const pf = (root, command, error) => handle('PostToolUseFailure', { cwd: root, session_id: S2, tool_name: 'Bash', tool_input: { command }, error });
const pok = (root, command) => handle('PostToolUse', { cwd: root, session_id: S2, tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: 'ok', stderr: '' } });
const RUNTIME = 'Exit code 1\nError: workspace config missing (tests moved to test:unit)';

test('no edits between failure and success: the lesson is recorded without asking', async () => {
  const root = tempRepo();
  await pf(root, 'npm test', RUNTIME);
  await pok(root, 'npm run test:unit');
  assert.deepEqual(load(root).rules.map((r) => r.text), ['Use `npm run test:unit`, not `npm test`']);
});

test('a file edit in between, a test failure, or a narrowed command is not auto-recorded', async () => {
  const root = tempRepo();
  await pf(root, 'npm test', RUNTIME);
  await handle('PostToolUse', { cwd: root, session_id: S2, tool_name: 'Edit', tool_input: { file_path: `${root}/src/a.js` } });
  await pok(root, 'npm run test:unit');
  await pf(root, 'npm run build', 'Exit code 1\nTypeError: x is not a function');
  await pok(root, 'make build');
  await pf(root, 'npm run lint', 'Exit code 1\nError: config not loaded');
  await pok(root, 'npm run lint -- src/');
  assert.equal(load(root).rules.length, 0);
});

test('explicit enforce matchers are merged with the ones the wording implies', async () => {
  const { buildRule } = await import('../lib/store.mjs');
  const { rule } = buildRule({ text: 'Use `pnpm`, not `npm`', why: 'w', quote: 'q', scope: { global: true }, enforce: { commands: ['^npm (install|i)\\b'] } });
  assert.deepEqual(rule.enforce.commands, ['^npm (install|i)\\b', '^npm(\\s|$)']);
});
