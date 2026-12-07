// Stopping a rule being broken again. Each rule with an `enforce` matcher
// climbs a ladder: remind (the attempt goes through with the rule restated,
// and counts as a break) → block (after 2 breaks, attempts are denied with
// the rule, its reason, who decided it and the allowed alternative).
// A correction from the person ("I told you…") counts as a break too.

import { matchesCommand, globToRegex, toRel, splitCommand } from './scope.mjs';
import { displayTime } from './store.mjs';

export const BLOCK_AFTER = 2;

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// Shell commands that change files.
export const WRITES = /(^|\s)(sed\s+-i|perl\s+-pi|tee\b|mv\b|rm\b|cp\b|truncate\b|touch\b|git\s+(checkout|restore|rm|mv)\b)|[^>&\d]>{1,2}\s*[^&\s]/;

function pathHit(root, globs, rel) {
  return rel && globs.some((g) => globToRegex(g).test(rel));
}

// Does this tool call break the rule? Returns a short description or null.
export function attemptBreaks(rule, root, toolName, toolInput = {}) {
  const e = rule.enforce;
  if (!e) return null;
  if (EDIT_TOOLS.has(toolName) && e.paths?.length) {
    const rel = toRel(root, toolInput.file_path || toolInput.notebook_path);
    if (pathHit(root, e.paths, rel)) return `${toolName.toLowerCase()} ${rel}`;
  }
  if (toolName === 'Bash') {
    const cmd = String(toolInput.command || '');
    if (e.commands?.length && matchesCommand(e.commands, cmd)) return `run \`${cmd.slice(0, 80)}\``;
    if (e.paths?.length) {
      for (const part of splitCommand(cmd)) {
        if (!WRITES.test(part)) continue;
        const tokens = part.split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, '').replace(/^>+/, ''));
        const hit = tokens.find((t) => pathHit(root, e.paths, toRel(root, t)));
        if (hit) return `change ${hit} from the shell`;
      }
    }
  }
  return null;
}

export function ruleCitation(r) {
  const who = r.relayed_by ? `${r.said_by} (via ${r.relayed_by})` : r.said_by;
  let s = `project rule ${r.id}: ${r.text} — ${r.why} (decided by ${who}, ${displayTime(r.said_at).slice(0, 10)})`;
  if (r.instead) s += `. Instead: ${r.instead}`;
  return s;
}

const stamp = (now) => now.toISOString().replace(/\.\d{3}Z$/, 'Z');

// Count a break and escalate when the threshold is reached.
export function recordBreak(rule, note, now = new Date()) {
  rule.broken = (rule.broken || 0) + 1;
  rule.history = [...(rule.history || []), { at: stamp(now), event: 'broken', note }];
  rule.enforce = rule.enforce || { level: 'remind', paths: [], commands: [] };
  if (rule.enforce.level !== 'block' && rule.broken >= BLOCK_AFTER) {
    rule.enforce.level = 'block';
    rule.history.push({ at: stamp(now), event: 'escalated', note: `broken ${rule.broken}×: now blocked` });
    return { escalated: true };
  }
  return { escalated: false };
}

// Decide what to do with a tool call. Mutates rules (counts) and the
// session's allow-once list. Returns { deny, context, changed }.
export function judge(rules, root, toolName, toolInput, { allow = {}, now = new Date() } = {}) {
  const out = { deny: null, context: [], changed: false, consumed: [] };
  for (const r of rules) {
    if (r.status !== 'active' || !r.enforce) continue;
    const what = attemptBreaks(r, root, toolName, toolInput);
    if (!what) continue;
    if (allow[r.id]) {
      out.consumed.push(r.id);
      out.context.push(`Allowed once by the person: ${what} despite ${ruleCitation(r)}.`);
      continue;
    }
    if (r.enforce.level === 'block') {
      r.blocked = (r.blocked || 0) + 1;
      out.changed = true;
      out.deny = `Blocked by ${ruleCitation(r)}. It has been broken ${r.broken || 0}× before, so nsit now blocks it. Do the allowed alternative instead; only the person can make an exception: if they asked for exactly this, tell them about the rule and ask; if they reply that they want it anyway ("yes, run it anyway, just this once"), the next attempt goes through once.`;
      return out;
    }
    const { escalated } = recordBreak(r, what, now);
    out.changed = true;
    out.context.push(`This breaks ${ruleCitation(r)}. It now counts as broken ${r.broken}×${escalated ? '; from now on nsit blocks it' : `; at ${BLOCK_AFTER} it will be blocked`}. Undo or redo this the allowed way unless the person asked for it.`);
  }
  return out;
}

// --- Exceptions the person asks for -----------------------------------

const OVERRIDE = [/\banyway\b/i, /\b(just |only )?this (once|one time|time)\b/i, /\bjust once\b/i, /\b(make an |one )?exception\b/i, /\boverride\b/i, /\bignore (the|that|this) rule\b/i, /\bI know\b.*\b(rule|said|but)\b/i, /\b(yes|yeah|ok|okay|sure),? (run|do|use|edit) it\b/i, /\bdespite (the|that) rule\b/i];

export const isOverride = (prompt) => OVERRIDE.some((re) => re.test(String(prompt || '')));

// Which enforced rule does an explicit exception refer to? A command or
// path in the prompt that the rule forbids, else the best word overlap.
export function overriddenRule(prompt, rules, root) {
  const enforced = rules.filter((r) => r.status === 'active' && r.enforce);
  const p = String(prompt || '');
  const ticks = [...p.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const pieces = [...ticks, ...p.split(/[,.;!?:]\s+|\n/)];
  for (const r of enforced) {
    for (const piece of pieces) {
      const t = piece.replace(/^.*?\b(run|use|execute|exactly)\s+/i, '').trim();
      if (attemptBreaks(r, root, 'Bash', { command: t }) || (r.enforce.paths?.length && attemptBreaks(r, root, 'Edit', { file_path: t }))) return r;
    }
  }
  return correctedRule(p, enforced);
}

// --- Corrections from the person --------------------------------------

const CORRECTION = [
  /\bI (told|asked) you\b/i, /\bI (already )?said\b/i, /\bhow many times\b/i, /\bwhy did you\b/i,
  /\byou (did it|did that|used|ran|edited|touched|changed) (it )?again\b/i, /\bagain[!?.]*\s*(we|I|it|use|don'?t|not|stop)\b/i,
  /^\s*again\b/i, /^\s*no[,.!]+\s/i, /^\s*(stop|don'?t)\b/i, /\bwe (use|agreed|decided)\b.*\bnot\b/i, /\b(that'?s|this is) (wrong|not what)\b/i,
  /\bdidn'?t (I|we) (say|agree|decide)\b/i, /\bremember\b.*\b(rule|told|said)\b/i,
];

export function isCorrection(prompt) {
  const p = String(prompt || '');
  return CORRECTION.some((re) => re.test(p));
}

const STOP = new Set('a an the to of in on for and or but not no is are be was were it this that we you i use using used run with from at by do does did dont don’t never always again told said please just only'.split(' '));
const words = (s) => new Set(String(s).toLowerCase().replace(/[`'"*]/g, ' ').split(/[^a-z0-9:./_-]+/).filter((w) => w.length > 1 && !STOP.has(w)));

// Which active rule is the person correcting? Best word overlap with the
// rule's text, alternative and anchors; ties go to the more recent rule.
export function correctedRule(prompt, rules) {
  const pw = words(prompt);
  let best = null;
  for (const r of rules) {
    if (r.status !== 'active') continue;
    const rw = words(`${r.text} ${r.instead || ''} ${(r.anchors || []).map((a) => a.value).join(' ')} ${(r.scope?.tasks || []).join(' ')}`);
    let score = 0;
    for (const w of rw) if (pw.has(w)) score += w.length > 3 ? 2 : 1;
    if (score >= 2 && (!best || score > best.score || (score === best.score && String(r.said_at) > String(best.rule.said_at)))) best = { rule: r, score };
  }
  return best?.rule || null;
}
