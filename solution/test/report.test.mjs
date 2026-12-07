import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../lib/cli.mjs';
import { tempRepo, fakeIo } from './helpers.mjs';
import { FAKE_SECRETS } from './scrub.test.mjs';

async function cli(root, args, stdin) {
  const io = fakeIo({ cwd: root, stdin: stdin ? JSON.stringify({ why: 'reason', quote: 'q', scope: { global: true }, ...stdin }) : '' });
  const code = await main(args, io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('why tells one rule\'s story, by id or by words', async () => {
  const root = tempRepo();
  await cli(root, ['add'], { text: 'Run the dev server on port 3000', why: 'the proxy expects it', said_by: 'Dana' });
  const id = (await cli(root, ['add'], { text: 'Run the dev server on port 8080', why: 'the proxy moved', quote: 'actually 8080 now' })).out.match(/r-[0-9a-f]+/)[0];
  const w = (await cli(root, ['why', id])).out;
  assert.match(w, /Why: the proxy moved/);
  assert.match(w, /Replaced: r-[0-9a-f]+ "Run the dev server on port 3000" \(Dana\)/);
  assert.match(w, /History:\n.*added/);
  assert.match((await cli(root, ['why', 'dev', 'server', 'port'])).out, new RegExp(id), 'words find the active rule');
  assert.equal((await cli(root, ['why', 'zebra'])).code, 1);
});

test('report writes one self-contained, escaped, scrubbed HTML page', async () => {
  const root = tempRepo();
  await cli(root, ['add'], { text: 'Use `pnpm`, not `npm`', why: 'lockfile <pnpm>' });
  await cli(root, ['add'], { text: 'Handlers return `Result`', scope: { paths: ['api/**'] }, quote: `key ${FAKE_SECRETS[0]}` });
  const out = path.join(root, 'r.html');
  const res = await cli(root, ['report', '--out', out]);
  assert.match(res.out, /Wrote .*r\.html/);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /Global \(in CLAUDE.md\) · 1/);
  assert.match(html, /Folders and files · 1/);
  assert.match(html, /lockfile &lt;pnpm&gt;/);
  assert.ok(!html.includes(FAKE_SECRETS[0]));
  assert.ok(!/<script|https?:\/\//.test(html), 'no scripts or external resources');
});
