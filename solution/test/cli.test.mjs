import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../lib/cli.mjs';
import { readState, writeState } from '../lib/state.mjs';
import { tempRepo, fakeIo, walk } from './helpers.mjs';
import { FAKE_SECRETS } from './scrub.test.mjs';

const add = (root, obj) => { const io = fakeIo({ cwd: root, stdin: JSON.stringify(obj) }); return main(['add'], io).then((code) => ({ code, io })); };
const run = (root, argv) => { const io = fakeIo({ cwd: root }); return main(argv, io).then((code) => ({ code, io })); };
const pnpm = { text: 'Use `pnpm`, not `npm`', why: 'the lockfile is pnpm', quote: 'use pnpm not npm (Dana decided)', said_by: 'Dana', scope: { global: true }, instead: 'pnpm add <pkg>' };

test('add records a rule, renders CLAUDE.md, and reports where it goes', async () => {
  const root = tempRepo();
  const { code, io } = await add(root, pnpm);
  assert.equal(code, 0);
  const out = io.stdout.join('\n');
  assert.match(out, /Recorded r-[0-9a-f]{4}: Use `pnpm`, not `npm`/);
  assert.match(out, /said by: Dana \(via Normurod\) at 2026-12-07 10:12 UTC/);
  assert.match(out, /delivered via: CLAUDE.md/);
  const cm = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.match(cm, /Use `pnpm`, not `npm` — the lockfile is pnpm \(Dana, 2026-12-07\)/);
  const ledger = fs.readFileSync(path.join(root, '.claude', 'nsit', 'rules.md'), 'utf8');
  for (const s of ['**why:** the lockfile is pnpm', '**said by:** Dana (via Normurod)', '"use pnpm not npm (Dana decided)"', '**applies to:** everywhere', '**instead:** pnpm add <pkg>']) assert.ok(ledger.includes(s), s);
});

test('add refuses incomplete input and saves nothing', async () => {
  const root = tempRepo();
  const { code, io } = await add(root, { text: 'Use tabs' });
  assert.equal(code, 1);
  assert.match(io.stderr.join(''), /not saved/);
  assert.ok(!fs.existsSync(path.join(root, '.claude', 'nsit', 'rules.md')));
});

test('add accepts --json and rejects bad JSON', async () => {
  const root = tempRepo();
  assert.equal((await run(root, ['add', '--json', JSON.stringify(pnpm)])).code, 0);
  const io = fakeIo({ cwd: root, stdin: '{nope' });
  assert.equal(await main(['add'], io), 1);
  assert.match(io.stderr.join(''), /not valid JSON/);
});

test('the same rule twice is confirmed, not duplicated', async () => {
  const root = tempRepo();
  await add(root, pnpm);
  const { io } = await add(root, { ...pnpm, quote: 'again: pnpm' });
  assert.match(io.stdout.join(''), /Already recorded as r-[0-9a-f]+ \(confirmed 2×\)/);
  const cm = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.equal(cm.match(/Use `pnpm`/g).length, 1);
});

test('list, show and end', async () => {
  const root = tempRepo();
  const { io } = await add(root, pnpm);
  const id = io.stdout[0].match(/r-[0-9a-f]+/)[0];
  assert.match((await run(root, ['list'])).io.stdout.join(''), new RegExp(`${id}  \\[rule, global\\]`));
  assert.match((await run(root, ['show', id])).io.stdout.join(''), /\*\*why:\*\* the lockfile is pnpm/);
  assert.equal((await run(root, ['show', 'r-zzzz'])).code, 1);
  const ended = await run(root, ['end', id, '--reason', 'moved to yarn']);
  assert.match(ended.io.stdout.join(''), /Ended .*moved to yarn/);
  assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.md')));
  assert.match((await run(root, ['list'])).io.stdout.join(''), /No active rules/);
  assert.match((await run(root, ['list', '--all'])).io.stdout.join(''), /ended: moved to yarn/);
  assert.match(fs.readFileSync(path.join(root, '.claude', 'nsit', 'archive.md'), 'utf8'), /\*\*status:\*\* ended/);
});

test('path-scoped rules become .claude/rules files, not CLAUDE.md lines', async () => {
  const root = tempRepo();
  const { io } = await add(root, { text: 'Handlers return Result', why: 'no throwing', quote: 'in api/ handlers return Result', scope: { paths: ['api/**'] } });
  const id = io.stdout[0].match(/r-[0-9a-f]+/)[0];
  assert.ok(fs.existsSync(path.join(root, '.claude', 'rules', `nsit-${id}.md`)));
  assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.md')));
});

test('add and skip clear a pending cue', async () => {
  const root = tempRepo();
  writeState(root, { pending: { at: Date.now(), strong: true, cues: ['always'] } });
  await run(root, ['skip']);
  assert.equal(readState(root).pending, null);
  writeState(root, { pending: { at: Date.now(), strong: true, cues: ['always'] } });
  await add(root, pnpm);
  assert.equal(readState(root).pending, null);
});

test('no secret survives in any file nsit writes', async () => {
  const root = tempRepo();
  for (const [i, s] of FAKE_SECRETS.entries()) {
    await add(root, { text: `Rule ${i}: never commit the key ${s}`, why: `token=${s}`, quote: `the API key is ${s}, don't commit it`, scope: i % 2 ? { global: true } : { paths: [`dir${i}/**`] }, instead: `use env var, not ${s}` });
  }
  const files = walk(root);
  assert.ok(files.length >= 3);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const s of FAKE_SECRETS) assert.ok(!text.includes(s), `${s} leaked into ${f}`);
  }
});

test('unknown command and help', async () => {
  const root = tempRepo();
  assert.equal((await run(root, ['frobnicate'])).code, 1);
  assert.match((await run(root, [])).io.stdout.join(''), /nsit add/);
});
