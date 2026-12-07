import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../lib/hooks.mjs';
import { main } from '../lib/cli.mjs';
import { readState } from '../lib/state.mjs';
import { tempRepo, fakeIo } from './helpers.mjs';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nsit');

test('SessionStart gives a short context with the CLI path', async () => {
  const root = tempRepo();
  const out = await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' });
  const c = out.hookSpecificOutput;
  assert.equal(c.hookEventName, 'SessionStart');
  assert.match(c.additionalContext, /no project rules recorded yet/);
  assert.ok(c.additionalContext.includes(BIN));
  assert.ok(c.additionalContext.length < 1200);
});

test('SessionStart counts rules', async () => {
  const root = tempRepo();
  await main(['add'], fakeIo({ cwd: root, stdin: JSON.stringify({ text: 'A', why: 'b', quote: 'c', scope: { global: true } }) }));
  await main(['add'], fakeIo({ cwd: root, stdin: JSON.stringify({ text: 'D', why: 'e', quote: 'f', scope: { paths: ['x/**'] } }) }));
  const out = await handle('SessionStart', { cwd: root });
  assert.match(out.hookSpecificOutput.additionalContext, /2 recorded rule\(s\).*1 global.*1 scoped/);
});

test('UserPromptSubmit flags a decision and records it as pending', async () => {
  const root = tempRepo();
  const out = await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'Dana said: use pnpm, not npm, from now on' });
  const t = out.hookSpecificOutput.additionalContext;
  assert.match(t, /may state a lasting project rule/);
  assert.match(t, /said_by "Dana"/);
  assert.match(t, /nsit:remember/);
  assert.equal(readState(root).pending.strong, true);
});

test('UserPromptSubmit stays silent on ordinary tasks', async () => {
  const root = tempRepo();
  assert.equal(await handle('UserPromptSubmit', { cwd: root, prompt: 'add lodash' }), null);
});

test('Stop blocks once when a strong cue went unrecorded', async () => {
  const root = tempRepo();
  await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'never edit the generated folder' });
  const first = await handle('Stop', { cwd: root, session_id: 's1', stop_hook_active: false });
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /nothing was recorded/);
  assert.equal(await handle('Stop', { cwd: root, session_id: 's1', stop_hook_active: true }), null);
});

test('Stop lets go when the rule was recorded or skipped', async () => {
  const root = tempRepo();
  await handle('UserPromptSubmit', { cwd: root, session_id: 's1', prompt: 'never edit the generated folder' });
  await main(['skip'], fakeIo({ cwd: root }));
  assert.equal(await handle('Stop', { cwd: root, session_id: 's1' }), null);
});

test('Stop ignores a pending cue from another session', async () => {
  const root = tempRepo();
  await handle('UserPromptSubmit', { cwd: root, session_id: 'other', prompt: 'never edit the generated folder' });
  assert.equal(await handle('Stop', { cwd: root, session_id: 's1' }), null);
});

test('the hook binary exits 0 with no output on malformed or empty input', () => {
  const root = tempRepo();
  for (const input of ['', 'not json', '[1,2]', 'null', '{"prompt": 42}', '{"cwd": "/nonexistent/dir"}']) {
    for (const ev of ['SessionStart', 'UserPromptSubmit', 'Stop', 'NoSuchEvent']) {
      const r = spawnSync('node', [BIN, 'hook', ev], { input, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, encoding: 'utf8' });
      assert.equal(r.status, 0, `${ev} ${input}: ${r.stderr}`);
      if (ev === 'Stop' || ev === 'NoSuchEvent') assert.equal(r.stdout, '', `${ev} ${input}`);
      if (r.stdout) JSON.parse(r.stdout);
    }
  }
});

test('the hook binary is fast enough', () => {
  const root = tempRepo();
  const t = Date.now();
  execFileSync('node', [BIN, 'hook', 'UserPromptSubmit'], { input: JSON.stringify({ cwd: root, prompt: 'always use tabs' }), env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.ok(Date.now() - t < 1000);
});
