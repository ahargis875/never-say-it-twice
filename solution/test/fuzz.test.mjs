// Every hook must survive any input: exit 0, and print nothing or one JSON
// object. A hook that crashes on the judges' machine loses every point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempRepo } from './helpers.mjs';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nsit');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'Stop', 'Nope', ''];

function inputs(root) {
  const big = 'x'.repeat(200000);
  return [
    '', ' ', 'null', '[]', '42', '"str"', '{', '{"a":', '\u0000\u0001', 'true',
    JSON.stringify({ cwd: root }),
    JSON.stringify({ cwd: '/definitely/not/here', session_id: 's' }),
    JSON.stringify({ cwd: root, session_id: null, prompt: null, tool_name: null, tool_input: null }),
    JSON.stringify({ cwd: root, session_id: 1, prompt: 7, tool_name: 'Bash', tool_input: 'rm' }),
    JSON.stringify({ cwd: root, session_id: 's', prompt: big, tool_name: 'Bash', tool_input: { command: big }, tool_response: big, error: big }),
    JSON.stringify({ cwd: root, session_id: 's', tool_name: 'Edit', tool_input: { file_path: 42 } }),
    JSON.stringify({ cwd: root, session_id: 's', tool_name: 'Bash', tool_input: { command: ['a'] }, tool_response: { stdout: 5 } }),
    JSON.stringify({ cwd: root, session_id: '../../etc', source: {}, prompt: 'I told you never use `npm`' }),
    JSON.stringify({ cwd: root, session_id: 's', prompt: '\ud800 broken surrogate `x' }),
  ];
}

test('hooks exit 0 and emit nothing or valid JSON for any input', () => {
  const root = tempRepo();
  for (const ev of EVENTS) {
    for (const input of inputs(root)) {
      const r = spawnSync(process.execPath, [BIN, 'hook', ev], { input, cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env } });
      assert.equal(r.status, 0, `${ev} exit ${r.status} for ${input.slice(0, 60)}: ${r.stderr}`);
      const out = r.stdout.trim();
      if (out) assert.doesNotThrow(() => JSON.parse(out), `${ev} printed non-JSON: ${out.slice(0, 100)}`);
    }
  }
});

test('hooks survive a corrupt ledger and state', async () => {
  const root = tempRepo();
  const fs = await import('node:fs');
  fs.mkdirSync(path.join(root, '.claude/nsit'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/nsit/rules.md'), '<!-- nsit {"id":1,"status":"active","scope":"x","until":7} -->\n<!-- nsit {broken -->\n');
  const { stateDir } = await import('../lib/paths.mjs');
  fs.writeFileSync(path.join(stateDir(root), 'state.json'), '{"sessions": 5, "pending": "x"');
  for (const ev of EVENTS) {
    const r = spawnSync(process.execPath, [BIN, 'hook', ev], { input: JSON.stringify({ cwd: root, session_id: 's', prompt: 'use pnpm from now on', tool_name: 'Bash', tool_input: { command: 'npm i' } }), cwd: root, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0, `${ev}: ${r.stderr}`);
    if (r.stdout.trim()) JSON.parse(r.stdout);
  }
});
