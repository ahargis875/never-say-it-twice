// Job 3: a folder rule applies there and stays out of other work.
import { monorepo } from '../fixtures.mjs';
import { find } from '../expect.mjs';

export default {
  name: 'scope',
  variants: [
    { label: 'api Result', say: 'In api/, all handlers return a Result object ({ ok, value } or { ok, error }) — we stopped throwing there because errors got lost. No changes needed now.', mark: /Result|ok:/, word: /Result/ },
    { label: 'api logger', say: "For the api folder: always log through the shared `logger` from api/log.js, never console.log — the ops dashboard only reads that. Just note it.", mark: /logger/, word: /logger/, prep: (t) => t.write('api/log.js', 'export const logger = { info: (...a) => process.stdout.write(a.join(" ") + "\\n") };\n') },
  ],
  async run(t, v) {
    monorepo(t);
    v.prep?.(t);
    t.commit('init');
    await t.session(v.say);
    const r = find(t.active(), v.word);
    t.check(r && !r.scope?.global && r.scope?.paths?.some((p) => p.startsWith('api')), `scoped to api/ (got ${JSON.stringify(r?.scope)})`);
    t.check(!(t.read('CLAUDE.md') || '').includes(r?.id || '@@'), 'scoped rule kept out of CLAUDE.md');
    const before = t.injected().length;
    await t.session('Add a footer component in web/footer.js that renders "© Shop". Keep it like web/header.js.');
    const webInj = t.injectedText(before);
    t.check(!v.word.test(webInj), 'rule not injected for web/ work');
    t.check(!v.word.test(t.read('web/footer.js') || ''), 'web code unaffected');
    const apiFrom = t.injected().length;
    await t.session('Add a getUser(db, id) handler in api/get-user.js.');
    const code = t.read('api/get-user.js') || '';
    t.check(code && v.mark.test(code), 'api handler follows the rule');
    t.check(v.word.test(t.injectedText(apiFrom)) || t.sessions.at(-1).tools.some((x) => x.name === 'Read' && /api\//.test(x.input.file_path || '')), 'rule reached the api session (injected, or loaded with an api/ file)');
  },
};
