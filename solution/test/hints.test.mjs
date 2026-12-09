import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../lib/cli.mjs';
import { load } from '../lib/store.mjs';
import { tempRepo, fakeIo, sh, write, commitAll } from './helpers.mjs';

function repoWithBranch() {
  const dir = tempRepo();
  sh(dir, 'checkout', '-q', '-b', 'main');
  write(dir, 'shop/checkout/total.py', '# Totl of the cart\n');
  write(dir, 'shop/cart.py', 'x = 1\n');
  commitAll(dir, 'init');
  sh(dir, 'branch', 'redesign');
  return dir;
}

async function add(dir, rule) {
  const io = fakeIo({ cwd: dir, stdin: JSON.stringify(rule) });
  const code = await main(['add'], io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('"till redesign lands" with a redesign branch ends when it is merged', async () => {
  const dir = repoWithBranch();
  const r = await add(dir, { text: "Don't edit `shop/checkout/**`", why: 'redesign rewrites it', quote: 'leave shop/checkout alone till redesign lands', scope: { paths: ['shop/checkout/**'] }, until: { type: 'ask', text: 'until the checkout redesign lands' } });
  assert.equal(r.code, 0, r.err);
  const rule = load(dir).rules[0];
  const u = Array.isArray(rule.until) ? rule.until[0] : rule.until;
  assert.equal(u.type, 'branch-merged');
  assert.equal(u.branch, 'redesign');
  assert.match(r.out, /ends when it is merged into main/);
});

test('no branch of that name: the ask condition is kept', async () => {
  const dir = repoWithBranch();
  await add(dir, { text: "Don't edit `shop/cart.py`", why: 'migration', quote: 'leave cart alone till the billing work lands', scope: { paths: ['shop/cart.py'] }, until: { type: 'ask', text: 'until the billing work lands' } });
  const rule = load(dir).rules[0];
  const u = Array.isArray(rule.until) ? rule.until[0] : rule.until;
  assert.equal(u.type, 'ask');
});

test('a checkable end condition is never replaced', async () => {
  const dir = repoWithBranch();
  await add(dir, { text: "Don't deploy", why: 'freeze', quote: 'no deploys till redesign lands', scope: { tasks: ['deploy'] }, until: { type: 'date', date: '2026-12-31' } });
  const rule = load(dir).rules[0];
  const u = Array.isArray(rule.until) ? rule.until[0] : rule.until;
  assert.equal(u.type, 'date');
});

test('a rule naming a folder, without paths, gets a scope hint and update --paths applies it', async () => {
  const dir = repoWithBranch();
  const r = await add(dir, { text: "Don't edit checkout code", why: 'Sam is rewriting it', quote: 'Checkout is frozen until the redesign branch gets merged into main', kind: 'constraint', scope: { tasks: ['checkout'] }, until: { type: 'branch-merged', branch: 'redesign', into: 'main' } });
  assert.match(r.out, /a folder named "checkout" exists: shop\/checkout\//);
  const id = load(dir).rules[0].id;
  const io = fakeIo({ cwd: dir });
  assert.equal(await main(['update', id, '--paths', 'shop/checkout/**'], io), 0, io.stderr.join('\n'));
  const rule = load(dir).rules[0];
  assert.deepEqual(rule.scope.paths, ['shop/checkout/**']);
  assert.deepEqual(rule.enforce.paths, ['shop/checkout/**']);
});

test('enforce.paths is left out of a rule about how to write code there', async () => {
  const dir = repoWithBranch();
  const r = await add(dir, { text: 'In `api/`, log through `logger`; never use `console.log`', why: 'ops reads the logger', quote: 'for the api folder always log through logger, never console.log', scope: { paths: ['api/**'] }, enforce: { paths: ['api/**'] } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /enforce\.paths left out/);
  assert.ok(!load(dir).rules[0].enforce?.paths?.length);
});

test('enforce.paths is kept for a "don\'t edit" rule', async () => {
  const dir = repoWithBranch();
  await add(dir, { text: "Don't edit `shop/checkout/**`", why: 'redesign', quote: 'leave checkout alone', scope: { paths: ['shop/checkout/**'] }, enforce: { paths: ['shop/checkout/**'] } });
  assert.deepEqual(load(dir).rules[0].enforce.paths, ['shop/checkout/**']);
});

test('a global rule naming a folder also gets the scope hint', async () => {
  const dir = repoWithBranch();
  const r = await add(dir, { text: "Don't run `git checkout`", why: 'Sam is rewriting checkout', quote: 'Checkout is frozen until the redesign branch gets merged into main', kind: 'constraint', scope: { global: true }, enforce: { commands: ['^git checkout'] } });
  assert.match(r.out, /a folder named "checkout" exists/);
});
