import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compare, humanLines } from '../lib/similar.mjs';
import { main } from '../lib/cli.mjs';
import { load, findRule, activeRules } from '../lib/store.mjs';
import { tempRepo, fakeIo, write, commitAll } from './helpers.mjs';

const g = { global: true };
const rel = (a, b, sa = g, sb = g) => compare({ text: a, scope: sa }, { text: b, scope: sb })?.relation || null;

async function cli(root, args, stdin) {
  const io = fakeIo({ cwd: root, stdin: stdin ? JSON.stringify({ why: 'reason', quote: 'q', scope: g, ...stdin }) : '' });
  const code = await main(args, io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}
const idOf = (s) => s.match(/r-[0-9a-f]+/)[0];
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');

test('compare: duplicates, conflicts, ambiguous and unrelated', () => {
  assert.equal(rel('Use `pnpm`, not `npm`', 'Use `pnpm` for installs'), 'duplicate');
  assert.equal(rel('Handlers in `api/` return a `Result`', 'Handlers must return `Result` objects'), 'duplicate');
  assert.equal(rel('Use `pnpm`, not `npm`', 'Use `npm`'), 'conflict');
  assert.equal(rel('Use pnpm', 'use npm instead of pnpm'), 'conflict');
  assert.equal(rel('Run the dev server on port 3000', 'Run the dev server on port 8080'), 'conflict');
  assert.equal(rel("Don't edit `src/legacy/`", 'You can edit `src/legacy/` now'), 'conflict');
  assert.equal(rel('Use `vitest`', 'Use `jest` for unit tests'), 'conflict');
  assert.equal(rel('Write commit messages in English', 'Write commit messages in Uzbek'), 'conflict', 'languages are values of one kind');
  assert.equal(rel('Commit messages use the present tense', 'Commit messages start with a ticket id'), 'related');
  assert.equal(rel('Use `vitest`', 'Use `eslint`'), null);
  assert.equal(rel('Use `pnpm`', 'Use `npm run lint` before committing'), 'related', 'a line with more to say is not replaced');
  assert.equal(rel('Use `pnpm`', 'Use `npm run lint`'), 'related');
  assert.equal(rel('Use `pnpm`, not `npm`', "Don't edit `src/legacy/`"), null);
  assert.equal(rel('Use `x`, not `npm test`', 'Use `x`, not `npm run test:all`'), 'related', 'different things ruled out stay separate');
  assert.equal(rel('Use `pnpm`', 'Use `npm`', { paths: ['api/**'] }, { paths: ['web/**'] }), null, 'disjoint folders never clash');
});

test('add: a near duplicate is confirmed, not added twice', async () => {
  const root = tempRepo();
  const first = await cli(root, ['add'], { text: 'Use `pnpm`, not `npm`' });
  const again = await cli(root, ['add'], { text: 'Use `pnpm` for installs', quote: 'pnpm please' });
  assert.match(again.out, new RegExp(`Already recorded as ${idOf(first.out)} \\(confirmed 2×\\)`));
  assert.equal(activeRules(load(root)).length, 1);
});

test('add: a contradicting rule replaces the old one, archived with the reason', async () => {
  const root = tempRepo();
  const oldId = idOf((await cli(root, ['add'], { text: 'Run the dev server on port 3000', why: 'the proxy expects it' })).out);
  const res = await cli(root, ['add'], { text: 'Run the dev server on port 8080', why: 'the proxy moved', quote: 'actually make it port 8080' });
  assert.match(res.out, new RegExp(`replaces ${oldId}: "Run the dev server on port 3000" \\(Normurod, \\d{4}-\\d{2}-\\d{2}, because the proxy expects it\\)`));
  assert.match(res.out, /nsit restore <id>/);
  const old = findRule(load(root), oldId);
  assert.equal(old.status, 'superseded');
  assert.match(old.end_reason, /replaced by r-.*actually make it port 8080/);
  assert.doesNotMatch(read(root, 'CLAUDE.md'), /3000/);
  assert.match(read(root, '.claude/nsit/archive.md'), /port 3000[\s\S]*superseded/);
  // Undo.
  await cli(root, ['restore', oldId]);
  assert.match(read(root, 'CLAUDE.md'), /3000/);
});

test('add: a lesson never overrides a person\'s rule', async () => {
  const root = tempRepo();
  await cli(root, ['add'], { text: 'Use `pnpm`, not `npm`' });
  const res = await cli(root, ['add'], { text: 'Use `npm`, not `pnpm`', kind: 'lesson', scope: { commands: ['^pnpm\\b'] } });
  assert.equal(res.code, 1);
  assert.match(res.err, /contradicts what a person decided/);
  assert.equal(activeRules(load(root)).length, 1);
});

test('add: an ambiguous match is added and reported with the commands to settle it', async () => {
  const root = tempRepo();
  const a = idOf((await cli(root, ['add'], { text: 'Commit messages use the present tense' })).out);
  const res = await cli(root, ['add'], { text: 'Commit messages start with a ticket id' });
  assert.match(res.out, new RegExp(`similar: ${a} .*nsit merge r-[0-9a-f]+ ${a}`));
  assert.equal(activeRules(load(root)).length, 2);
});

test('add: a CLAUDE.md line that contradicts the new rule is replaced in place', async () => {
  const root = tempRepo();
  write(root, 'CLAUDE.md', '# Demo\n\n- Install packages with `npm install`.\n- Keep functions small.\n');
  commitAll(root, 'docs');
  const res = await cli(root, ['add'], { text: 'Use `pnpm`, not `npm`', quote: 'we moved to pnpm' });
  assert.match(res.out, /replaces CLAUDE.md:3 "Install packages with `npm install`\."/);
  const md = read(root, 'CLAUDE.md');
  assert.doesNotMatch(md, /npm install/);
  assert.match(md, /Keep functions small/);
  assert.match(md, /Use `pnpm`, not `npm`/);
  const archived = load(root).rules.find((r) => r.source === 'CLAUDE.md:3');
  assert.equal(archived.status, 'superseded');
  assert.equal(archived.said_by, 'Normurod', 'who wrote the line comes from git blame');
});

test('humanLines skips headings, code, comments and the nsit block; nested files are scoped', () => {
  const root = tempRepo();
  write(root, 'CLAUDE.md', '# T\n\n```sh\nnpm test\n```\n<!-- note -->\n<!-- nsit:start -->\n- Use pnpm (x) [r-1]\n<!-- nsit:end -->\n- Real instruction here\n');
  write(root, 'api/CLAUDE.md', '- Handlers return Result\n');
  const lines = humanLines(root);
  assert.deepEqual(lines.map((l) => [l.file, l.line, l.text]), [['CLAUDE.md', 10, 'Real instruction here'], ['api/CLAUDE.md', 1, 'Handlers return Result']]);
  assert.deepEqual(lines[1].scope, { paths: ['api/**'] });
});

test('tidy: reports duplicates, contradicting lines and folder-only lines; merge, drop-line and adopt fix them', async () => {
  const root = tempRepo();
  write(root, 'api/handlers.js', 'x');
  write(root, 'CLAUDE.md', '# Demo\n\n- Handlers in `api/handlers.js` must return a `Result`.\n- Run the dev server on port 3000.\n');
  commitAll(root, 'init');
  const a = idOf((await cli(root, ['add'], { text: 'Use `pnpm`, not `npm`', said_by: 'Dana' })).out);
  // Written straight into the ledger as a second copy (e.g. a merge of branches).
  const b = idOf((await cli(root, ['add'], { text: 'Install with `pnpm`', supersedes: [] })).out.replace(/^Already recorded as /, ''));
  // Port rule in the ledger contradicts the CLAUDE.md line? It replaces it on add.
  const tidy = (await cli(root, ['tidy'])).out;
  assert.match(tidy, /CLAUDE.md:3 only concerns `api\/`.*nsit adopt CLAUDE.md:3 --paths "api\/\*\*"/);
  const adopt = await cli(root, ['adopt', 'CLAUDE.md:3', '--paths', 'api/**']);
  assert.match(adopt.out, /Adopted CLAUDE.md:3 as r-[0-9a-f]+: Handlers in `api\/handlers.js`/);
  assert.match(adopt.out, /\.claude\/rules\/nsit-/);
  assert.doesNotMatch(read(root, 'CLAUDE.md'), /Handlers in/);
  const adopted = findRule(load(root), idOf(adopt.out));
  assert.equal(adopted.said_by, 'Normurod');
  assert.equal(adopted.source, 'CLAUDE.md:3');
  const drop = await cli(root, ['drop-line', 'CLAUDE.md:3']);
  assert.match(drop.out, /Removed CLAUDE.md:3 "Run the dev server on port 3000\."/);
  assert.equal(b, a, 'second pnpm statement was a duplicate');
  assert.match((await cli(root, ['tidy'])).out, /Nothing to tidy/);
});

test('merge keeps one rule and archives the other', async () => {
  const root = tempRepo();
  const a = idOf((await cli(root, ['add'], { text: 'Commit messages use the present tense' })).out);
  const b = idOf((await cli(root, ['add'], { text: 'Commit messages start with a ticket id' })).out.split('\n')[0]);
  const m = await cli(root, ['merge', b, a]);
  assert.match(m.out, new RegExp(`Kept ${b}.*${a} .*archived`));
  assert.equal(findRule(load(root), a).superseded_by, b);
  assert.equal(findRule(load(root), b).confirmed, 2);
});

test('budget: CLAUDE.md block keeps at most 25 lines of rules, enforced ones first', async () => {
  const root = tempRepo();
  const W = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu amber cobalt indigo scarlet'.split(' ');
  for (let i = 0; i < 30; i++) await cli(root, ['add'], { text: `Rule ${W[i]} applies to the ${W[(i * 11 + 1) % 30]}x module` });
  const blocked = idOf((await cli(root, ['add'], { text: 'Never use `yarn`', enforce: { level: 'block', commands: ['^yarn'] } })).out);
  const md = read(root, 'CLAUDE.md');
  const block = md.slice(md.indexOf('<!-- nsit:start -->'), md.indexOf('<!-- nsit:end -->'));
  const ruleLines = block.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(ruleLines.length, 25);
  assert.match(block, new RegExp(`\\[${blocked}\\]`));
  assert.match(ruleLines.at(-1), /7 more global rule\(s\) over the 25-line budget/);
  assert.ok(ruleLines.every((l) => l.length <= 160 || l.includes('more global rule')));
  assert.match((await cli(root, ['tidy'])).out, /31 global rules exceed the 25-line CLAUDE.md budget/);
});

test('add: a related rule is replaced when the person says the old way changed', async () => {
  const root = tempRepo();
  const a = idOf((await cli(root, ['add'], { text: 'Commit messages use the present tense' })).out);
  const res = await cli(root, ['add'], { text: 'Commit messages start with a ticket id', quote: 'actually we switched: commit messages start with the ticket id now' });
  assert.match(res.out, new RegExp(`replaces ${a}`));
  assert.equal(findRule(load(root), a).status, 'superseded');
});
