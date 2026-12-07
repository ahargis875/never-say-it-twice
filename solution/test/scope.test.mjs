import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globToRegex, toRel, matchesPath, matchesTask, matchesCommand, splitCommand, pathsInText, matchesMentionedPath } from '../lib/scope.mjs';

const R = (scope) => ({ scope });

test('globs', () => {
  const cases = [
    ['api/**', 'api/users/get.ts', true], ['api/**', 'api', true], ['api/**', 'web/api/x.ts', false],
    ['src/**/*.ts', 'src/a.ts', true], ['src/**/*.ts', 'src/a/b/c.ts', true], ['src/**/*.ts', 'src/a.js', false],
    ['*.md', 'docs/readme.md', true], ['*.md', 'readme.md', true],
    ['api/', 'api/x.ts', true], ['api', 'api/x/y.ts', true],
    ['src/{api,web}/*.ts', 'src/web/a.ts', true], ['src/{api,web}/*.ts', 'src/lib/a.ts', false],
    ['./scripts/build.sh', 'scripts/build.sh', true], ['a?c.js', 'abc.js', true],
  ];
  for (const [g, p, want] of cases) assert.equal(globToRegex(g).test(p), want, `${g} vs ${p}`);
});

test('relative paths and path matching', () => {
  assert.equal(toRel('/r', '/r/api/x.ts'), 'api/x.ts');
  assert.equal(toRel('/r', 'api/x.ts'), 'api/x.ts');
  assert.equal(toRel('/r', '/elsewhere/x.ts'), '');
  assert.ok(matchesPath(R({ paths: ['api/**'] }), 'api/h.ts'));
  assert.ok(!matchesPath(R({ paths: ['api/**'] }), ''));
});

test('task keywords match whole words with simple suffixes', () => {
  const r = R({ tasks: ['checkout', 'deploy', 'payment flow'] });
  for (const p of ['fix the checkout button', "the checkout's total", 'Checkouts are slow', 'we are deploying today', 'rework the payment  flow']) assert.ok(matchesTask(r, p), p);
  for (const p of ['add a checkoutbutton component', 'redeploy the docs', 'payment page', '']) assert.ok(!matchesTask(r, p), p);
});

test('command patterns match each part of a shell line', () => {
  assert.deepEqual(splitCommand('cd web && npm install x; FOO=1 npm test | tee log'), ['cd web', 'npm install x', 'npm test', 'tee log']);
  assert.ok(matchesCommand(['^npm (install|i|add)\\b'], 'cd web && npm install lodash'));
  assert.ok(matchesCommand(['^npm test'], 'CI=1 npm test'));
  assert.ok(!matchesCommand(['^npm (install|i|add)\\b'], 'pnpm add lodash'));
  assert.ok(matchesCommand(['deploy('], './deploy(prod)'), 'invalid regex falls back to a literal');
});

test('paths mentioned in a prompt', () => {
  assert.deepEqual(pathsInText('In api/ add a handler to api/users.ts, not web/'), ['api', 'api/users.ts', 'web']);
  assert.deepEqual(pathsInText('see https://example.com/x and README.md'), ['README.md']);
  const r = R({ paths: ['api/**'] });
  assert.ok(matchesMentionedPath(r, 'add a GET handler in api/'));
  assert.ok(matchesMentionedPath(r, 'edit api/users.ts'));
  assert.ok(!matchesMentionedPath(r, 'add a page in web/'));
  assert.ok(matchesMentionedPath(R({ paths: ['src/pages/checkout/**'] }), 'touch src/pages for the banner'));
});
