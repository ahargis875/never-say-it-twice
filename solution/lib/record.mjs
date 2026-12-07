// The one path by which a rule enters the ledger (CLI `add` and hooks).

import { execFileSync } from 'node:child_process';
import { load, save, buildRule, activeRules } from './store.mjs';
import { writeViews } from './render.mjs';
import { updateState } from './state.mjs';
import { baselineUntil } from './expiry.mjs';
import { ruleAnchors, withFingerprints } from './stale.mjs';

export function gitUser(root) {
  try {
    return execFileSync('git', ['config', 'user.name'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim();
  } catch { return ''; }
}

export function normText(s) {
  return String(s).toLowerCase().replace(/[`'".,;:!?()]/g, '').replace(/\s+/g, ' ').trim();
}

// Returns { status: 'added' | 'confirmed' | 'invalid', rule?, errors?, views? }.
export function recordRule(root, input, { now = new Date() } = {}) {
  const ledger = load(root);
  const taken = new Set(ledger.rules.map((r) => r.id));
  const { rule, errors } = buildRule(input, { now, defaultUser: gitUser(root) || process.env.USER || 'user', taken });
  if (errors) return { status: 'invalid', errors };
  const dup = activeRules(ledger).find((r) => normText(r.text) === normText(rule.text));
  if (dup) {
    dup.confirmed = (dup.confirmed || 1) + 1;
    dup.history = [...(dup.history || []), { at: rule.said_at, event: 'confirmed', note: `${rule.said_by}: "${rule.quote}"` }];
    save(root, ledger);
    writeViews(root, ledger);
    updateState(root, (s) => { s.pending = null; });
    return { status: 'confirmed', rule: dup };
  }
  rule.until = baselineUntil(root, rule.until);
  rule.anchors = withFingerprints(root, ruleAnchors(rule));
  ledger.rules.push(rule);
  save(root, ledger);
  const views = writeViews(root, ledger);
  updateState(root, (s) => { s.pending = null; s.lastAdded = rule.id; });
  return { status: 'added', rule, views };
}
