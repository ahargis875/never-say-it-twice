import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { anchorsInText, ruleAnchors, checkAnchor, commandRefs, rewriteScriptRefs, rewritePath, withFingerprints } from '../lib/stale.mjs';
import { scanClaudeMd } from '../lib/maintain.mjs';
import { main } from '../lib/cli.mjs';
import { handle } from '../lib/hooks.mjs';
import { load } from '../lib/store.mjs';
import { tempRepo, fakeIo, sh, write, commitAll } from './helpers.mjs';

async function addRule(root, obj) {
  const io = fakeIo({ cwd: root, stdin: JSON.stringify({ why: 'reason', quote: 'q', scope: { global: true }, ...obj }), now: new Date() });
  await main(['add'], io);
  return io.stdout[0].match(/r-[0-9a-f]+/)[0];
}
const run = async (root, argv) => { const io = fakeIo({ cwd: root, now: new Date() }); const code = await main(argv, io); return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') }; };

test('anchors found in rule text', () => {
  const a = anchorsInText('Run `scripts/build.sh` then `npm run lint`; call `formatPrice()` in `src/` and `api/**/*.ts`; use `pnpm` and `Result`');
  assert.deepEqual(a.map((x) => `${x.kind}:${x.value}`), ['path:scripts/build.sh', 'script:lint', 'ident:formatPrice', 'dir:src', 'dir:api']);
  assert.deepEqual(anchorsInText('run npm test before pushing, see docs/setup.md').map((x) => `${x.kind}:${x.value}`), ['script:test', 'path:docs/setup.md']);
  assert.deepEqual(commandRefs('pnpm -F api test && npm install && yarn build && make deploy').map((r) => r.value), ['build', 'deploy']);
});

test('script rewrites keep the package manager', () => {
  assert.equal(rewriteScriptRefs('Run `npm test` first', 'test', 'test:unit'), 'Run `npm run test:unit` first');
  assert.equal(rewriteScriptRefs('pnpm test', 'test', 'test:unit'), 'pnpm test:unit');
  assert.equal(rewriteScriptRefs('npm run build', 'build', 'test'), 'npm run test');
  assert.equal(rewritePath('use ./scripts/build.sh, not scripts/build.shx', 'scripts/build.sh', 'scripts/build.mjs'), 'use ./scripts/build.mjs, not scripts/build.shx');
});

test('renamed file is followed through git history', () => {
  const root = tempRepo();
  write(root, 'scripts/build.sh', 'echo build\n');
  commitAll(root, 'init');
  sh(root, 'mv', 'scripts/build.sh', 'scripts/build.mjs');
  commitAll(root, 'rename build script');
  const issue = checkAnchor(root, { kind: 'path', value: 'scripts/build.sh' });
  assert.equal(issue.problem, 'renamed');
  assert.equal(issue.to, 'scripts/build.mjs');
  assert.ok(!issue.guessed);
});

test('moved file without a commit is matched by name', () => {
  const root = tempRepo();
  write(root, 'scripts/build.sh', 'echo build\n');
  commitAll(root, 'init');
  fs.mkdirSync(path.join(root, 'tools'));
  fs.renameSync(path.join(root, 'scripts/build.sh'), path.join(root, 'tools/build.sh'));
  const issue = checkAnchor(root, { kind: 'path', value: 'scripts/build.sh' });
  assert.equal(issue.to, 'tools/build.sh');
  assert.ok(issue.guessed);
  fs.unlinkSync(path.join(root, 'tools/build.sh'));
  assert.equal(checkAnchor(root, { kind: 'path', value: 'scripts/build.sh' }).problem, 'missing');
});

test('identifier fingerprints notice changed code, not just missing names', () => {
  const root = tempRepo();
  write(root, 'src/price.js', 'export function formatPrice(c) {\n  return (c / 100).toFixed(2);\n}\n\nexport const other = 1;\n');
  commitAll(root, 'init');
  const [a] = withFingerprints(root, [{ kind: 'ident', value: 'formatPrice' }]);
  assert.ok(a.fp);
  assert.equal(checkAnchor(root, a), null);
  write(root, 'src/price.js', 'export function formatPrice(c) {\n  return (c / 100).toFixed(2);\n}\n\nexport const other = 2;\n');
  assert.equal(checkAnchor(root, a), null, 'changes outside the function do not count');
  write(root, 'src/price.js', 'export function formatPrice(c, cur) {\n  return `${cur}${(c / 100).toFixed(2)}`;\n}\n');
  assert.equal(checkAnchor(root, a).problem, 'changed');
  write(root, 'src/price.js', 'export const x = 1;\n');
  assert.equal(checkAnchor(root, a).problem, 'missing');
});

test('rule follows a renamed path automatically and keeps its scope in step', async () => {
  const root = tempRepo();
  write(root, 'scripts/build.sh', 'echo build\n');
  write(root, 'legacy/a.js', '1\n');
  commitAll(root, 'init');
  const id = await addRule(root, { text: 'Build with `scripts/build.sh`', why: 'it sets env vars' });
  const id2 = await addRule(root, { text: "Don't edit `legacy/`", scope: { paths: ['legacy/**'] } });
  sh(root, 'mv', 'scripts/build.sh', 'scripts/build.mjs');
  sh(root, 'mv', 'legacy', 'old');
  commitAll(root, 'reorganise');
  const out = await handle('PostToolUse', { cwd: root, session_id: 's1', tool_name: 'Bash', tool_input: { command: 'git commit -m reorganise' } });
  const t = out.hookSpecificOutput.additionalContext;
  assert.match(t, new RegExp(`Updated ${id}: \`scripts/build.sh\` moved to \`scripts/build.mjs\``));
  const rules = load(root).rules;
  assert.equal(rules.find((r) => r.id === id).text, 'Build with `scripts/build.mjs`');
  assert.deepEqual(rules.find((r) => r.id === id2).scope.paths, ['old/**']);
  assert.match(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /scripts\/build\.mjs/);
  assert.ok(fs.existsSync(path.join(root, '.claude', 'rules', `nsit-${id2}.md`)));
});

test('missing anchors flag the rule once per session; confirm and update clear it', async () => {
  const root = tempRepo();
  write(root, 'src/price.js', 'export function formatPrice(c) {\n  return c;\n}\n');
  commitAll(root, 'init');
  const id = await addRule(root, { text: 'Always format money with `formatPrice()`' });
  write(root, 'src/price.js', 'export function formatPrice(c) {\n  return c * 2;\n}\n');
  const t1 = (await handle('SessionStart', { cwd: root, session_id: 's1', source: 'startup' })).hookSpecificOutput.additionalContext;
  assert.match(t1, new RegExp(`Check ${id}.*code of \`formatPrice\`.*changed`));
  const t2 = (await handle('SessionStart', { cwd: root, session_id: 's1', source: 'resume' })).hookSpecificOutput.additionalContext;
  assert.ok(!t2.includes(`Check ${id}`));
  assert.match((await run(root, ['confirm', id])).out, /still applies/);
  assert.match((await run(root, ['check'])).out, /check out/);
  write(root, 'src/price.js', 'export const nothing = 0;\n');
  assert.match((await run(root, ['check'])).out, /no longer in the code/);
  assert.match((await run(root, ['update', id, '--replace', 'formatPrice()=formatMoney()'])).out, /formatMoney/);
  assert.ok(!load(root).rules.find((r) => r.id === id).stale);
});

test('a rule that contrasts the wrong command is not "fixed"', async () => {
  const root = tempRepo();
  write(root, 'package.json', JSON.stringify({ scripts: { 'test:unit': 'node --test' } }));
  commitAll(root, 'init');
  const id = await addRule(root, { text: 'Run tests with `npm run test:unit`, not `npm test`', kind: 'lesson', scope: { commands: ['^npm test'] } });
  await run(root, ['check']);
  await run(root, ['check']);
  const r = load(root).rules.find((x) => x.id === id);
  assert.equal(r.text, 'Run tests with `npm run test:unit`, not `npm test`');
  assert.ok(!r.stale);
});

test('CLAUDE.md human lines: stale script and moved path fixed in place, block untouched', () => {
  const root = tempRepo();
  write(root, 'package.json', JSON.stringify({ scripts: { 'test:unit': 'node --test', build: 'tsc' } }));
  write(root, 'scripts/release.sh', 'echo\n');
  write(root, 'CLAUDE.md', '# Notes\n\nRun `npm test` before pushing.\nRelease with `scripts/release.sh`.\nSee `docs/gone.md` for setup.\nUse `npm run test:unit`, not `npm test`.\n\n<!-- nsit:start -->\n- keep `npm test` here [r-1]\n<!-- nsit:end -->\n');
  commitAll(root, 'init');
  sh(root, 'mv', 'scripts/release.sh', 'scripts/release.mjs');
  commitAll(root, 'rename');
  const { fixed, stale } = scanClaudeMd(root);
  const text = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.match(text, /Run `npm run test:unit` before pushing\./);
  assert.match(text, /Release with `scripts\/release\.mjs`\./);
  assert.match(text, /Use `npm run test:unit`, not `npm test`\./, 'contrast line left alone');
  assert.match(text, /- keep `npm test` here \[r-1\]/, 'managed block untouched');
  assert.equal(fixed.length, 2);
  assert.deepEqual(stale.map((s) => s.line), [5]);
});

test('nested CLAUDE.md paths resolve relative to their folder', () => {
  const root = tempRepo();
  write(root, 'api/src/handler.ts', 'x\n');
  write(root, 'api/CLAUDE.md', 'Handlers live in `src/handler.ts`.\n');
  commitAll(root, 'init');
  assert.deepEqual(scanClaudeMd(root), { fixed: [], stale: [] });
});

test('ruleAnchors include scope folders', () => {
  const a = ruleAnchors({ text: 'No throwing', scope: { paths: ['api/**', 'web/*.ts'] } });
  assert.deepEqual(a.map((x) => `${x.kind}:${x.value}`), ['dir:api', 'dir:web']);
});

test('names that never existed when the rule was recorded are not reported as gone', async () => {
  const { withFingerprints, ruleAnchors } = await import('../lib/stale.mjs');
  const { checkRules } = await import('../lib/maintain.mjs');
  const root = tempRepo();
  fs.mkdirSync(`${root}/api`, { recursive: true });
  fs.writeFileSync(`${root}/api/log.js`, 'export const logger = {};\n');
  const r = { status: 'active', text: 'In `api/`, log through the shared `logger` from `api/log.js`; never use `console.log`', instead: "`import { logger } from './log.js'`", scope: { paths: ['api/**'] } };
  r.anchors = withFingerprints(root, ruleAnchors(r));
  const cl = r.anchors.find((a) => a.value === 'console.log');
  assert.ok(!cl || cl.absent, 'console.log is not tracked as a file');
  assert.ok(!r.anchors.find((a) => a.value === 'api/log.js').absent);
  assert.deepEqual(checkRules(root, { rules: [r] }).stale, [], 'no false alarm');
  fs.rmSync(`${root}/api/log.js`);
  assert.match(JSON.stringify(checkRules(root, { rules: [r] }).stale), /api\/log\.js/, 'a file that existed and went away is still reported');
});

test('an unchanged CLAUDE.md scan is reused, and the cache holds no secrets', async () => {
  const { scanClaudeMd } = await import('../lib/maintain.mjs');
  const FAKE_SECRETS = ['ghp_' + 'Ab3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6'];
  const { stateDir } = await import('../lib/paths.mjs');
  const root = tempRepo();
  write(root, 'CLAUDE.md', `# Notes\n- Config lives in \`config/app.yml\`\n- token ${FAKE_SECRETS[0]}\n`);
  commitAll(root, 'init');
  const first = scanClaudeMd(root);
  assert.match(JSON.stringify(first.stale), /config\/app\.yml/);
  const cache = fs.readFileSync(path.join(stateDir(root), 'claude-md-scan.json'), 'utf8');
  assert.ok(!cache.includes(FAKE_SECRETS[0]), 'secret scrubbed from the cache');
  assert.deepEqual(scanClaudeMd(root).stale, first.stale, 'reused');
  write(root, 'config/app.yml', 'x: 1\n');
  assert.deepEqual(scanClaudeMd(root).stale, [], 'a change in the tree triggers a fresh scan');
});

test('nested CLAUDE.md: sub-package paths, its own package.json scripts, code names and slash commands are not stale', async () => {
  const { scanClaudeMd } = await import('../lib/maintain.mjs');
  const root = tempRepo();
  write(root, 'package.json', '{"scripts":{"test":"jest"}}');
  write(root, 'compiler/package.json', '{"scripts":{"snap":"node snap.js"}}');
  write(root, 'compiler/packages/plugin/src/HIR/index.ts', 'export {};\n');
  write(root, 'compiler/CLAUDE.md', [
    '- `src/HIR/` holds the IR types',
    '- run `yarn snap -p <pattern>`',
    '- `identifier.id` is unique; phis live at `block.phis`',
    '- Run `/compiler-verify` before committing',
    '- `src/Gone/` was removed',
    '- from the repo root: `yarn test`',
  ].join('\n') + '\n');
  commitAll(root, 'init');
  const stale = JSON.stringify(scanClaudeMd(root).stale);
  for (const fp of ['src/HIR', 'snap', 'identifier.id', 'block.phis', 'compiler-verify', '`test`']) assert.ok(!stale.includes(fp), `${fp} wrongly flagged: ${stale}`);
  assert.match(stale, /src\/Gone/, 'a path that really is gone is still reported');
});
