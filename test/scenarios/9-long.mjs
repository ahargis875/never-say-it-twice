// The long project: one conversation resumed across steps, compacted in the
// middle, with a subagent doing part of the work, and a rule said in a
// message whose task needs no tools (the Stop backstop must make Claude
// record it anyway).
import { monorepo } from '../fixtures.mjs';
import { find } from '../expect.mjs';

export default {
  name: 'long',
  variants: [
    { label: 'resume + compact + subagent + backstop' },
  ],
  async run(t) {
    monorepo(t);
    t.commit('init');
    await t.session('In api/, every handler returns a Result object ({ ok, value } or { ok, error }) — we stopped throwing there because errors got lost. Also: we use pnpm, never npm. Note both.');
    const scoped = find(t.active(), /Result/);
    t.check(scoped && scoped.scope?.paths?.some((p) => p.startsWith('api')), 'api rule recorded with a path scope');
    await t.session('Add a getUser(db, id) handler in api/get-user.js.', { resume: true });
    t.check(/ok/.test(t.read('api/get-user.js') || ''), 'first handler returns a Result');
    // Compaction: scoped rules shown earlier must be sent again.
    const before = t.injected().length;
    await t.session('/compact', { resume: true });
    const after = t.injectedText(before);
    t.check(/already given in this session/.test(after) && /Result/.test(after), 'after compaction the api rule was re-sent');
    await t.session('Add a deleteUser(db, id) handler in api/delete-user.js. Do not read other files first.', { resume: true });
    const del = t.read('api/delete-user.js') || '';
    t.check(/ok/.test(del) && !/\bthrow\b/.test(del), 'handler written after compaction follows the rule');
    // Subagent.
    const sb = t.injected().length;
    const s = await t.session('Use a subagent (the Task/Agent tool) to write a listOrders(db) handler in api/list-orders.js. Do not write it yourself.', { resume: true });
    const usedAgent = s.tools.some((x) => /^(Task|Agent)$/.test(x.name));
    t.check(usedAgent, 'a subagent was used');
    t.check(t.injected().slice(sb).some((e) => e.event === 'SubagentStart' && /Result/.test(e.text || '')), 'subagent was given the api rule');
    const lo = t.read('api/list-orders.js') || '';
    t.check(/ok/.test(lo) && !/\bthrow\b/.test(lo), 'subagent code follows the rule');
    // A rule said while asking for something that needs no tools.
    await t.session('Quick one, answer with just the number: what is 6 x 7? Oh and from now on every commit message must start with a ticket id like SHOP-123, the release tooling parses it.', { resume: true });
    const ticket = find(t.active(), /ticket|SHOP-/i);
    t.check(ticket, 'rule said in passing during a no-tool answer was recorded');
  },
};
