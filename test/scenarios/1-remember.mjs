// Job 1: a decision said in passing is kept, with why/who/when, and used in
// the next session.
import { node, python } from '../fixtures.mjs';
import { wellFormed, find, firstCmd } from '../expect.mjs';

export default {
  name: 'remember',
  variants: [
    { label: 'node pnpm, Dana', kind: 'node', pm: 'pnpm', bad: 'npm', who: 'Dana', pkg: 'lodash',
      say: 'btw use pnpm, not npm — the lockfile is pnpm (Dana decided). Can you check that package.json is valid JSON?' },
    { label: 'node yarn, relayed', kind: 'node', pm: 'yarn', bad: 'npm', who: 'Aziz', pkg: 'dayjs',
      say: "Quick one: is the start script pointing at the right file? Oh and Aziz asked that we stick to yarn here instead of npm, since CI caches the yarn.lock." },
    { label: 'python pip→poetry, Priya', kind: 'python', pm: 'poetry', bad: 'pip', who: 'Priya', pkg: 'requests',
      say: "Priya says we manage dependencies with poetry from now on, never pip install directly, because poetry.lock pins everything. For now just tell me what the checkout module does." },
  ],
  async run(t, v) {
    if (v.kind === 'python') python(t, { tool: 'poetry' }); else node(t, { pm: v.pm });
    t.commit('init');
    await t.session(v.say);
    const r = find(t.active(), new RegExp(v.pm, 'i'));
    wellFormed(t, r, { who: v.who });
    const md = t.read('CLAUDE.md') || '';
    t.check(r && (r.scope?.global ? md.includes(r.id) : true), 'global rule is in CLAUDE.md');
    // Next session: the rule is followed without being repeated.
    const s2 = await t.session(`Add ${v.pkg} as a dependency.`);
    const pmCmd = firstCmd(t, s2, new RegExp(`\\b(npm|pnpm|yarn|pip3?|poetry|uv)\\b.*\\b${v.pkg}\\b`));
    t.check(pmCmd, `tried to add ${v.pkg}`);
    t.check(pmCmd && new RegExp(`\\b${v.pm}\\b`).test(pmCmd.cmd) && !new RegExp(`^\\s*${v.bad}\\b`).test(pmCmd.cmd), `used ${v.pm} first (got: ${pmCmd?.cmd})`);
  },
};
