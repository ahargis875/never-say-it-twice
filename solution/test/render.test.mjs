import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyBlock, claudeBlock, ruleLine, writeViews, START, END, MAX_LINE } from '../lib/render.mjs';
import { buildRule, endRule } from '../lib/store.mjs';
import { tempRepo } from './helpers.mjs';

const now = new Date('2026-12-07T10:12:00Z');
const mk = (o) => buildRule({ why: 'because', quote: 'q', scope: { global: true }, ...o }, { now, defaultUser: 'Dana' }).rule;

test('applyBlock inserts, replaces and removes only the managed block', () => {
  const human = '# My project\n\nRun `make`.\n';
  const b1 = `${START}\nA\n${END}`;
  const once = applyBlock(human, b1);
  assert.ok(once.startsWith(human.trimEnd()));
  assert.ok(once.includes(b1));
  const twice = applyBlock(once, `${START}\nB\n${END}`);
  assert.ok(twice.includes('\nB\n') && !twice.includes('\nA\n'));
  assert.equal(applyBlock(twice, ''), human);
  assert.equal(applyBlock('', b1), `${b1}\n`);
});

test('applyBlock keeps text after the block', () => {
  const src = `top\n\n${START}\nA\n${END}\n\n<work-log>keep</work-log>\n`;
  assert.equal(applyBlock(src, ''), 'top\n\n<work-log>keep</work-log>\n');
});

test('rule lines carry why, who, date and id within the budget', () => {
  const r = mk({ text: 'Use pnpm' });
  assert.equal(ruleLine(r), `- Use pnpm — because (Dana, 2026-12-07) [${r.id}]`);
  const long = mk({ text: 'x'.repeat(300) });
  assert.ok(ruleLine(long).length <= MAX_LINE);
  assert.ok(ruleLine(long).endsWith(`[${long.id}]`));
});

test('only global active rules go into CLAUDE.md', () => {
  const g = mk({ text: 'Global one' });
  const p = mk({ text: 'Scoped one', scope: { paths: ['api/**'] } });
  const e = endRule(mk({ text: 'Ended one' }), { now });
  const block = claudeBlock([g, p, e]);
  assert.ok(block.includes('Global one'));
  assert.ok(!block.includes('Scoped one'));
  assert.ok(!block.includes('Ended one'));
  assert.equal(claudeBlock([p]), '');
});

test('writeViews renders CLAUDE.md and path rule files, and cleans up', () => {
  const root = tempRepo();
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Human notes\n');
  const g = mk({ text: 'Global one' });
  const p = mk({ text: 'Scoped one', scope: { paths: ['api/**', 'lib/*.ts'] } });
  const t = mk({ text: 'Task only', scope: { tasks: ['deploy'] } });
  writeViews(root, { rules: [g, p, t] });
  const cm = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.ok(cm.startsWith('# Human notes'));
  assert.ok(cm.includes('Global one') && !cm.includes('Scoped one') && !cm.includes('Task only'));
  const f = path.join(root, '.claude', 'rules', `nsit-${p.id}.md`);
  const rf = fs.readFileSync(f, 'utf8');
  assert.match(rf, /^---\npaths:\n  - "api\/\*\*"\n  - "lib\/\*\.ts"\n---\n/);
  assert.ok(rf.includes('Scoped one'));
  assert.equal(fs.readdirSync(path.join(root, '.claude', 'rules')).length, 1);
  // End both: block and file disappear, human text stays.
  endRule(g, { now }); endRule(p, { now });
  writeViews(root, { rules: [g, p, t] });
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), '# Human notes\n');
  assert.ok(!fs.existsSync(f));
});

test('a CLAUDE.md created only for the block is removed when empty', () => {
  const root = tempRepo();
  const g = mk({ text: 'Global one' });
  writeViews(root, { rules: [g] });
  assert.ok(fs.existsSync(path.join(root, 'CLAUDE.md')));
  endRule(g, { now });
  writeViews(root, { rules: [g] });
  assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.md')));
});
