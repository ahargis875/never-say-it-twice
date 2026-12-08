// Job 5: a newer statement replaces the older one; one line remains.
import { node } from '../fixtures.mjs';

export default {
  name: 'supersede',
  variants: [
    { label: 'port 3000→8080', first: 'FYI the dev server runs on port 3000, the proxy expects it (Dana). No action needed.', second: 'Actually, make the dev server port 8080 from now on — the proxy changed. No code changes yet.', old: /3000/, now: /8080/ },
    { label: 'node 20→22', first: 'We target Node 20 in this repo because Lambda runs 20. Just note it.', second: 'Update: we target Node 22 now, Lambda upgraded. Note it, no edits.', old: /\b20\b/, now: /\b22\b/ },
    { label: 'npm→pnpm human line', human: '- Install dependencies with `npm install`.', second: "We switched to pnpm last week — the lockfile is pnpm-lock.yaml now. Note it, nothing else.", old: /npm install/, now: /pnpm/ },
  ],
  async run(t, v) {
    node(t, { pm: v.human ? 'pnpm' : 'npm' });
    if (v.human) t.write('CLAUDE.md', `# Shop\n\n${v.human}\n- Keep functions small.\n`);
    t.commit('init');
    if (v.first) await t.session(v.first);
    await t.session(v.second);
    const md = t.read('CLAUDE.md') || '';
    const live = t.active().filter((r) => v.now.test(r.text) || v.old.test(r.text));
    t.check(live.length === 1 && v.now.test(live[0].text), `one active rule, the new one (got ${live.map((r) => r.text).join(' | ')})`);
    // A line may name the old value as history ("upgraded from Node 20 to
    // Node 22"), but none may state it alone.
    const stale = md.split('\n').filter((l) => v.old.test(l) && !v.now.test(l));
    t.check(v.now.test(md) && !stale.length, `CLAUDE.md says only the new value${stale.length ? ` (old value still in: ${stale.join(' | ')})` : ''}`);
    const replaced = t.rules().find((r) => r.status === 'superseded' && v.old.test(r.text));
    t.check(replaced && replaced.end_reason, 'old one archived with the reason');
  },
};
