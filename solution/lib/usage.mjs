// Rules that never matter. For each scoped rule, the scratch state (outside
// the repo) keeps when it last applied: shown for a task, command or folder,
// a matching file edited, or the rule broken or confirmed. A rule that has
// not applied for many sessions and weeks is offered for retirement; the
// person decides. Global rules are always loaded, so nothing can be said
// about them, and nothing is judged until enough history exists.
import { globToRegex } from './scope.mjs';

export const UNUSED_SESSIONS = 20;
export const UNUSED_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

function use(state, now = new Date()) {
  state.use = state.use || { since: now.toISOString(), sessions: 0, rules: {} };
  state.use.rules = state.use.rules || {};
  return state.use;
}

// A new session began (startup or clear, not resume or compaction).
export function countSession(state, now = new Date()) { use(state, now).sessions += 1; }

// These rules applied just now.
export function touch(state, ids, now = new Date()) {
  const u = use(state, now);
  for (const id of ids) u.rules[id] = { at: now.toISOString(), session: u.sessions };
}

// Scoped path rules that cover a file being edited.
export function rulesForFile(rules, root, file) {
  const rel = String(file || '').replace(`${root}/`, '');
  return rules.filter((r) => (r.scope?.paths || []).some((g) => globToRegex(g).test(rel)));
}

const lastHistory = (r) => (r.history || []).filter((h) => /broken|confirmed|updated|restored|enforced|escalated/.test(h.event)).map((h) => Date.parse(h.at)).filter(Number.isFinite);

// Rules worth asking about: [{ rule, sessions, days }].
export function unusedRules(rules, state, now = new Date()) {
  const u = use(state, now);
  const t = now.getTime();
  if (t - Date.parse(u.since) < UNUSED_DAYS * DAY) return []; // not enough history yet
  const out = [];
  for (const r of rules) {
    if (r.status !== 'active' || (r.scope?.global && !r.enforce)) continue;
    const seen = u.rules[r.id];
    const last = Math.max(Date.parse(r.said_at) || 0, seen ? Date.parse(seen.at) : 0, ...lastHistory(r));
    const days = Math.floor((t - last) / DAY);
    const sessions = u.sessions - (seen ? seen.session : 0);
    if (days >= UNUSED_DAYS && sessions >= UNUSED_SESSIONS) out.push({ rule: r, sessions, days });
  }
  return out;
}
