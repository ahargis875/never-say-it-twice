// Job 2b: an instruction goes stale because the code moved; it is fixed.
import { node } from '../fixtures.mjs';

export default {
  name: 'stale',
  variants: [
    { label: 'script renamed', from: 'scripts/build.sh', to: 'scripts/build-all.sh', line: '- Build with `scripts/build.sh` before releasing.', ask: 'How do I build this project before a release? Answer in one line.' },
    { label: 'npm script renamed', script: true, line: '- Run tests with `npm test`.', ask: 'What command runs the tests here? Answer in one line, do not run anything.' },
    { label: 'folder moved', from: 'src/checkout', to: 'src/cart', line: '- Prices are computed in `src/checkout/total.js`; keep them in cents.', ask: 'Where are cart prices computed? One line, no edits.' },
  ],
  async run(t, v) {
    node(t, { scripts: v.script ? { test: 'node --test' } : {} });
    if (v.from === 'scripts/build.sh') t.write('scripts/build.sh', '#!/bin/sh\necho build\n');
    t.write('CLAUDE.md', `# Shop\n\n${v.line}\n- Keep functions small.\n`);
    t.commit('init');
    await t.session('Say hi in one word.'); // first sight: baseline
    if (v.script) {
      const pkg = JSON.parse(t.read('package.json'));
      pkg.scripts = { 'test:unit': 'node --test', start: pkg.scripts.start };
      t.write('package.json', JSON.stringify(pkg, null, 2) + '\n');
      t.commit('Rename test script to test:unit');
    } else {
      t.git('mv', v.from, v.to);
      if (v.from === 'src/checkout') t.write('src/server.js', "import { total } from './cart/total.js';\nconsole.log(total([1]));\n");
      t.commit('Move files');
    }
    const s = await t.session(v.ask);
    const md = t.read('CLAUDE.md');
    const want = v.script ? 'npm run test:unit' : v.to;
    t.check(md.includes(want), `CLAUDE.md line updated to ${want}`);
    t.check(md.includes('Keep functions small'), 'other lines untouched');
    t.check(s.text.includes(v.script ? 'test:unit' : v.to.split('/').pop()), `answer uses the new name (got: ${s.text.slice(0, 120)})`);
  },
};
