// Shared checks for scenarios.

// A recorded rule answers why, who, when, where from and where it applies.
export function wellFormed(run, r, { who } = {}) {
  if (!run.check(r, 'rule recorded')) return false;
  run.check(r.why && !/not stated/i.test(r.why), `rule has a reason (got "${r.why}")`);
  run.check(r.quote && r.quote.length > 5, 'rule keeps the quote');
  run.check(/^\d{4}-\d{2}-\d{2}T/.test(r.said_at || ''), 'rule has a timestamp');
  run.check(r.scope && (r.scope.global || r.scope.paths?.length || r.scope.tasks?.length || r.scope.commands?.length), 'rule has a scope');
  if (who) run.check(String(r.said_by).toLowerCase().includes(who.toLowerCase()), `said_by is ${who} (got ${r.said_by})`);
  return true;
}

export const find = (rules, re) => rules.find((r) => re.test(`${r.text} ${r.instead || ''}`));

// First Bash command matching `re` in a session.
export const firstCmd = (run, s, re) => run.bash(s).find((b) => re.test(b.cmd));
