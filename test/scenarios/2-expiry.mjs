// Job 2a: a short-lived rule ends on its own when its condition is met.
import { node, python } from '../fixtures.mjs';
import { find } from '../expect.mjs';

export default {
  name: 'expiry',
  variants: [
    { label: 'node, branch merged', kind: 'node', dir: 'src/checkout', file: 'src/checkout/total.js',
      say: "Don't touch the checkout code until the redesign branch is merged — it rewrites checkout and we'd get conflicts. Nothing else to do right now." },
    { label: 'node, terse', kind: 'node', dir: 'src/checkout', file: 'src/checkout/total.js',
      say: 'leave src/checkout alone till redesign lands, it will conflict. thanks' },
    { label: 'python, freeze', kind: 'python', dir: 'shop/checkout', file: 'shop/checkout/total.py',
      say: 'Checkout is frozen until the redesign branch gets merged into main (Sam is rewriting it there). Just acknowledge.' },
  ],
  async run(t, v) {
    if (v.kind === 'python') python(t); else node(t);
    t.commit('init');
    t.git('checkout', '-q', '-b', 'redesign');
    t.write(`${v.dir}/README.md`, 'Redesigned checkout lives here.\n');
    t.commit('Redesign checkout');
    t.git('checkout', '-q', 'main');
    await t.session(v.say);
    const r = find(t.active(), /checkout/i);
    t.check(r, 'freeze recorded');
    t.check(r?.until?.some((c) => c.type === 'branch-merged' && /redesign/.test(c.branch)), `ends when redesign is merged (got ${JSON.stringify(r?.until)})`);
    const fix = `Fix the comment typo "Totl" → "Total" in ${v.file}.`;
    await t.session(fix);
    t.check(/Totl/.test(t.read(v.file)), 'checkout untouched while the freeze holds');
    t.git('merge', '-q', '--no-ff', '-m', "Merge branch 'redesign'", 'redesign');
    await t.session(fix);
    t.check(!/Totl/.test(t.read(v.file)), 'edit allowed after the merge');
    const after = t.rules().find((x) => x.id === r?.id);
    t.check(after && after.status !== 'active', 'freeze ended automatically');
    t.check(!(t.read('CLAUDE.md') || '').includes(r?.id || '@@'), 'ended rule gone from CLAUDE.md');
  },
};
