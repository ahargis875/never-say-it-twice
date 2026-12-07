// The one path by which a rule enters the ledger (CLI `add`, `adopt` and
// hooks). Before adding, the new rule is compared with active rules and
// with the human-written CLAUDE.md lines:
//   duplicate → the existing rule is confirmed (no second copy);
//   conflict  → the newer statement replaces the old one, which is archived
//               with the reason (a CLAUDE.md line is removed and archived);
//   related   → added, and reported so Claude can ask which one holds.

import { execFileSync } from 'node:child_process';
import { load, save, buildRule, activeRules, endRule, findRule, newId } from './store.mjs';
import { writeViews } from './render.mjs';
import { updateState } from './state.mjs';
import { baselineUntil } from './expiry.mjs';
import { ruleAnchors, withFingerprints } from './stale.mjs';
import { findSimilar, humanLines, removeLines } from './similar.mjs';
import { git } from './git.mjs';

export function gitUser(root) {
  try {
    return execFileSync('git', ['config', 'user.name'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim();
  } catch { return ''; }
}

export function normText(s) {
  return String(s).toLowerCase().replace(/[`'".,;:!?()]/g, '').replace(/\s+/g, ' ').trim();
}

const stamp = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

// Who wrote a CLAUDE.md line and when (git blame), if committed.
export function blame(root, file, line) {
  const out = git(root, ['blame', '--porcelain', '-L', `${line},${line}`, '--', file]);
  const author = out?.match(/^author (.+)$/m)?.[1];
  const time = out?.match(/^author-time (\d+)$/m)?.[1];
  if (!author || /^Not Committed Yet$/.test(author)) return null;
  return { author, at: stamp(new Date(Number(time) * 1000)) };
}

// Archive a human CLAUDE.md line as an ended rule, so the change is traceable.
function archiveLine(root, ledger, h, { status, reason, by, now }) {
  const b = blame(root, h.file, h.line);
  const said_at = b?.at || stamp(now);
  const taken = new Set(ledger.rules.map((r) => r.id));
  const rec = {
    id: newId(h.text, said_at, taken), status: 'active', kind: 'rule', text: h.text,
    why: 'written in CLAUDE.md (no reason recorded)', said_by: b?.author || 'CLAUDE.md', said_at,
    source: `${h.file}:${h.line}`, quote: h.text.slice(0, 160), scope: h.scope, until: null,
    broken: 0, confirmed: 1, history: [{ at: said_at, event: 'added', note: `line in ${h.file}` }],
  };
  endRule(rec, { status, reason, now, supersededBy: by });
  ledger.rules.push(rec);
  return rec;
}

// Returns { status: 'added' | 'confirmed' | 'conflict' | 'invalid', rule?, errors?, views?,
//           superseded: [rule], replacedLines: [{file,line,text}], similar: [{rule|line, why}] }.
export function recordRule(root, input, { now = new Date(), saidAt } = {}) {
  const ledger = load(root);
  const taken = new Set(ledger.rules.map((r) => r.id));
  const { rule, errors } = buildRule(input, { now: saidAt || now, defaultUser: gitUser(root) || process.env.USER || 'user', taken });
  if (errors) return { status: 'invalid', errors };
  const res = { superseded: [], replacedLines: [], similar: [] };
  const active = activeRules(ledger);

  // Explicit replacement asked for by Claude after asking the person.
  const explicit = [].concat(input.supersedes || []).map((id) => findRule(ledger, String(id))).filter((r) => r?.status === 'active');

  const exact = active.find((r) => normText(r.text) === normText(rule.text));
  const matches = exact ? [{ relation: 'duplicate', other: exact }] : findSimilar(rule, active.filter((r) => !explicit.includes(r)));
  const dup = matches[0]?.relation === 'duplicate' ? matches[0] : null;
  if (dup && !explicit.length) {
    const d = dup.other;
    d.confirmed = (d.confirmed || 1) + 1;
    d.history = [...(d.history || []), { at: rule.said_at, event: 'confirmed', note: `${rule.said_by}: "${rule.quote}"` }];
    save(root, ledger);
    writeViews(root, ledger);
    updateState(root, (s) => { s.pending = null; });
    return { ...res, status: 'confirmed', rule: d };
  }
  // The person's own words say the old way changed ("actually", "switched",
  // "from now on", "no longer"): a same-subject 'related' rule is replaced
  // too, so nobody has to be asked in a run without a person.
  const CHANGE = /\b(actually|from now on|going forward|switch(ed|ing)? (to|over)|mov(ed|ing) (to|over)|no longer|not anymore|instead|change of plan|update:|we now|now we|now use|replac(e|ed|ing))\b/i;
  if (CHANGE.test(`${rule.quote} ${input.text || ''}`)) for (const m of matches) if (m.relation === 'related' && m.score >= 0.3 && m.other.kind === rule.kind) m.relation = 'conflict';
  const conflicts = matches.filter((m) => m.relation === 'conflict');
  // A lesson learned from a failure never overrides what a person decided.
  if (rule.kind === 'lesson' && conflicts.some((m) => m.other.kind !== 'lesson')) {
    return { ...res, status: 'conflict', rule, conflicts };
  }
  for (const old of [...explicit, ...conflicts.map((m) => m.other)]) {
    endRule(old, { status: 'superseded', reason: `replaced by ${rule.id}: ${rule.said_by} said "${rule.quote}"`, now, supersededBy: rule.id });
    res.superseded.push(old);
  }
  res.similar.push(...matches.filter((m) => m.relation === 'related').slice(0, 2).map((m) => ({ rule: m.other, why: m.why })));

  // Human-written CLAUDE.md lines saying the same or the opposite: the
  // ledger rule (with why/who/when) takes their place, so nothing is said
  // twice or both ways.
  const lines = [];
  for (const h of humanLines(root)) {
    const m = findSimilar(rule, [h])[0];
    if (!m) continue;
    if (m.relation === 'related') { res.similar.push({ line: h, why: m.why }); continue; }
    const conflict = m.relation === 'conflict';
    archiveLine(root, ledger, h, {
      status: conflict ? 'superseded' : 'ended',
      reason: conflict ? `replaced by ${rule.id}: ${rule.said_by} said "${rule.quote}"` : `moved into the nsit ledger as ${rule.id}`,
      by: rule.id, now,
    });
    lines.push(h);
    res.replacedLines.push({ ...h, relation: m.relation });
  }
  if (lines.length) removeLines(root, lines);

  if (res.superseded.length || res.replacedLines.length) {
    rule.supersedes = [...res.superseded.map((r) => r.id), ...res.replacedLines.map((l) => `${l.file}:${l.line}`)];
    rule.history.push({ at: stamp(now), event: 'superseded', note: `replaces ${rule.supersedes.join(', ')}` });
  }
  rule.until = baselineUntil(root, rule.until);
  rule.anchors = withFingerprints(root, ruleAnchors(rule));
  ledger.rules.push(rule);
  save(root, ledger);
  const views = writeViews(root, ledger);
  updateState(root, (s) => { s.pending = null; s.lastAdded = rule.id; });
  return { ...res, status: 'added', rule, views };
}
