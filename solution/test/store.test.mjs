import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRule, serialize, parse, load, save, endRule, newId, NOT_STATED } from '../lib/store.mjs';
import { ledgerPath, archivePath } from '../lib/paths.mjs';
import { tempRepo } from './helpers.mjs';

const base = { text: 'Use `pnpm`, not `npm`', why: 'lockfile is pnpm', quote: 'use pnpm not npm', scope: { global: true } };
const now = new Date('2026-12-07T10:12:34.567Z');

test('buildRule fills who/when/id and refuses incomplete input', () => {
  const { rule } = buildRule({ ...base, said_by: 'Dana' }, { now, defaultUser: 'Normurod' });
  assert.equal(rule.said_at, '2026-12-07T10:12:34Z');
  assert.equal(rule.said_by, 'Dana');
  assert.equal(rule.relayed_by, 'Normurod');
  assert.match(rule.id, /^r-[0-9a-f]{4}$/);
  assert.equal(rule.status, 'active');
  const { errors } = buildRule({ text: 'x' }, { now });
  assert.equal(errors.length, 3);
  assert.ok(errors.some((e) => e.includes(NOT_STATED)));
});

test('said_by defaults to the git user without a relay', () => {
  const { rule } = buildRule(base, { now, defaultUser: 'Normurod' });
  assert.equal(rule.said_by, 'Normurod');
  assert.equal(rule.relayed_by, undefined);
});

test('scope must be global or name paths/tasks/commands', () => {
  assert.ok(buildRule({ ...base, scope: {} }, { now }).errors);
  assert.deepEqual(buildRule({ ...base, scope: { paths: 'api/**' } }, { now }).rule.scope, { paths: ['api/**'], tasks: [], commands: [] });
  assert.deepEqual(buildRule({ ...base, scope: 'global' }, { now }).rule.scope, { global: true });
});

test('until conditions are validated; free text becomes ask', () => {
  assert.ok(buildRule({ ...base, until: { type: 'branch-merged' } }, { now }).errors);
  assert.ok(buildRule({ ...base, until: { type: 'someday' } }, { now }).errors);
  assert.ok(buildRule({ ...base, until: { type: 'date', date: 'next week' } }, { now }).errors);
  assert.deepEqual(buildRule({ ...base, until: 'when the release ships' }, { now }).rule.until, [{ type: 'ask', text: 'when the release ships' }]);
  assert.equal(buildRule({ ...base, until: { type: 'tag-exists', tag: 'v2' } }, { now }).rule.until.length, 1);
});

test('serialize/parse round-trip, including tricky text', () => {
  const { rule } = buildRule({ ...base, text: 'Never write --> in HTML comments `x`', why: 'it closes the comment "early"' }, { now });
  const back = parse(serialize([rule]));
  assert.deepEqual(back, [rule]);
  assert.match(serialize([rule]), /### r-[0-9a-f]+ — Never write/);
});

test('save splits active and archived, scrubs secrets, load restores', () => {
  const root = tempRepo();
  const secret = ['sk-', 'live-', 'Abc123Def456Ghi789'].join('');
  const a = buildRule({ ...base, quote: `key is ${secret}` }, { now }).rule;
  const b = buildRule({ ...base, text: 'Port 3000' }, { now }).rule;
  endRule(b, { reason: 'replaced', now });
  save(root, { rules: [a, b] });
  const active = fs.readFileSync(ledgerPath(root), 'utf8');
  assert.ok(!active.includes(secret));
  assert.ok(!active.includes('Port 3000'));
  assert.ok(fs.readFileSync(archivePath(root), 'utf8').includes('Port 3000'));
  const back = load(root);
  assert.equal(back.rules.length, 2);
  assert.equal(back.rules.find((r) => r.text === 'Port 3000').status, 'ended');
});

test('ids grow on collision', () => {
  const first = newId('a', 't', new Set());
  const second = newId('a', 't', new Set([first]));
  assert.notEqual(first, second);
  assert.ok(second.startsWith(first));
});

test('a damaged data line is skipped, not fatal', () => {
  assert.deepEqual(parse('<!-- nsit {broken -->\n'), []);
});
