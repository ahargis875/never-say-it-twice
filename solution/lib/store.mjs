// The ledger: .claude/nsit/rules.md (active) and archive.md (ended,
// superseded). Each rule is a readable markdown section followed by one
// machine line `<!-- nsit {json} -->`. The JSON is the source of truth; the
// readable lines are regenerated from it on every save, so they never drift.

import fs from 'node:fs';
import crypto from 'node:crypto';
import { scrubDeep } from './scrub.mjs';
import { ledgerPath, archivePath, writeFileAtomic } from './paths.mjs';
import { patternFor } from './failures.mjs';

export const KINDS = ['rule', 'lesson', 'constraint'];
export const UNTIL_TYPES = ['date', 'branch-merged', 'tag-exists', 'version-gte', 'file-exists', 'file-missing', 'commit-matches', 'ask'];
export const NOT_STATED = 'not stated — ask';

const DATA_RE = /^<!-- nsit (\{.*\}) -->$/gm;

export function displayTime(iso) {
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : '';
}

const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';

export function describeScope(scope) {
  if (!scope || scope.global) return 'everywhere in the project';
  const parts = [];
  if (scope.paths?.length) parts.push(`files ${scope.paths.map(code).join(', ')}`);
  if (scope.tasks?.length) parts.push(`tasks about ${scope.tasks.join(', ')}`);
  if (scope.commands?.length) parts.push(`commands matching ${scope.commands.map(code).join(', ')}`);
  return parts.join('; ');
}

export function describeCondition(c) {
  switch (c.type) {
    case 'date': return `on ${c.date}`;
    case 'branch-merged': return `branch ${code(c.branch)} is merged into ${code(c.into || 'main')}`;
    case 'tag-exists': return `tag ${code(c.tag)} exists`;
    case 'version-gte': return `version reaches ${c.version}${c.file ? ` in ${code(c.file)}` : ''}`;
    case 'file-exists': return `${code(c.path)} exists`;
    case 'file-missing': return `${code(c.path)} is gone`;
    case 'commit-matches': return `a commit matching ${code(c.pattern)} lands`;
    case 'ask': return `unclear (${c.text || 'no condition given'}) — ask the person`;
    default: return JSON.stringify(c);
  }
}

export function describeUntil(until) {
  if (!until?.length) return 'not set — applies until changed';
  return until.map(describeCondition).join(', or ');
}

export function saidByLine(r) {
  return r.relayed_by ? `${r.said_by} (via ${r.relayed_by})` : r.said_by;
}

function section(r) {
  const lines = [`### ${r.id} — ${r.text}`];
  lines.push(`- **why:** ${r.why}`);
  lines.push(`- **said by:** ${saidByLine(r)} · **when:** ${displayTime(r.said_at)}`);
  lines.push(`- **source:** ${r.source || 'conversation'}: "${r.quote}"`);
  lines.push(`- **applies to:** ${describeScope(r.scope)}`);
  lines.push(`- **ends when:** ${describeUntil(r.until)}`);
  if (r.instead) lines.push(`- **instead:** ${r.instead}`);
  lines.push(`- **kind:** ${r.kind} · **enforced:** ${r.enforce?.level || 'remind'} · **broken:** ${r.broken || 0}× · **confirmed:** ${r.confirmed || 1}×`);
  if (r.status !== 'active') {
    lines.push(`- **status:** ${r.status} on ${displayTime(r.ended_at)} — ${r.end_reason || 'no reason recorded'}${r.superseded_by ? ` (replaced by ${r.superseded_by})` : ''}`);
  }
  const json = JSON.stringify(r).replace(/-->/g, '--\\u003e');
  lines.push(`<!-- nsit ${json} -->`);
  return lines.join('\n');
}

const HEADER_ACTIVE = `# Project rules

Decisions and lessons recorded by nsit, with why, who, when, where each applies and when it ends.
Global rules are mirrored into CLAUDE.md; scoped rules are delivered only where they apply.
Change rules with the nsit CLI (\`nsit add | end | list | show\`), not by hand: the readable lines are regenerated.
`;

const HEADER_ARCHIVE = `# Ended project rules

History only: these rules no longer apply and are never loaded as instructions.
`;

export function serialize(rules, header = HEADER_ACTIVE) {
  const body = rules.map(section).join('\n\n');
  return `${header}\n${body}${body ? '\n' : ''}`;
}

export function parse(text) {
  const rules = [];
  for (const m of String(text || '').matchAll(DATA_RE)) {
    try { rules.push(JSON.parse(m[1])); } catch { /* skip a damaged line */ }
  }
  return rules;
}

function readIf(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function load(root) {
  const active = parse(readIf(ledgerPath(root)));
  const archived = parse(readIf(archivePath(root)));
  return { rules: [...active, ...archived] };
}

const byTime = (a, b) => String(a.said_at).localeCompare(String(b.said_at)) || a.id.localeCompare(b.id);

export function save(root, ledger) {
  const rules = scrubDeep(ledger.rules);
  const active = rules.filter((r) => r.status === 'active').sort(byTime);
  const archived = rules.filter((r) => r.status !== 'active').sort(byTime);
  writeFileAtomic(ledgerPath(root), serialize(active));
  if (archived.length || fs.existsSync(archivePath(root))) writeFileAtomic(archivePath(root), serialize(archived, HEADER_ARCHIVE));
  return { rules };
}

export function newId(text, at, taken) {
  const h = crypto.createHash('sha1').update(`${text}\n${at}`).digest('hex');
  for (let n = 4; n <= h.length; n++) {
    const id = `r-${h.slice(0, n)}`;
    if (!taken.has(id)) return id;
  }
  return `r-${h}`;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String).map((s) => s.trim()).filter(Boolean);

function normScope(input) {
  const s = input.scope ?? (input.global ? { global: true } : null);
  if (s === 'global' || s?.global === true) return { global: true };
  if (!s || typeof s !== 'object') return null;
  const out = { paths: list(s.paths), tasks: list(s.tasks), commands: list(s.commands) };
  return out.paths.length || out.tasks.length || out.commands.length ? out : null;
}

function normUntil(u) {
  if (u == null || u === '' || (Array.isArray(u) && !u.length)) return { value: null, errors: [] };
  const arr = Array.isArray(u) ? u : [u];
  const errors = [];
  const value = arr.map((c) => {
    if (typeof c === 'string') return { type: 'ask', text: c };
    if (!c || !UNTIL_TYPES.includes(c.type)) errors.push(`until.type must be one of ${UNTIL_TYPES.join(', ')}`);
    const need = { date: 'date', 'branch-merged': 'branch', 'tag-exists': 'tag', 'version-gte': 'version', 'file-exists': 'path', 'file-missing': 'path', 'commit-matches': 'pattern' }[c?.type];
    if (need && !str(c[need])) errors.push(`until of type ${c.type} needs "${need}"`);
    if (c?.type === 'date' && str(c.date) && !/^\d{4}-\d{2}-\d{2}/.test(c.date)) errors.push('until.date must be YYYY-MM-DD');
    return c;
  });
  return { value, errors };
}

function normEnforce(e) {
  if (!e) return null;
  const out = { level: e.level === 'block' ? 'block' : 'remind', paths: list(e.paths), commands: list(e.commands) };
  return out.paths.length || out.commands.length ? out : null;
}

// Explicit matchers from Claude plus the ones the wording implies: "use
// pnpm, not npm" covers every npm command even if Claude wrote only
// "^npm install".
function mergeEnforce(a, b) {
  if (!a || !b) return a || b;
  const u = (x, y) => [...new Set([...x, ...y])];
  return { level: a.level === 'block' || b.level === 'block' ? 'block' : 'remind', paths: u(a.paths, b.paths), commands: u(a.commands, b.commands) };
}

// When no matcher was given, derive one from the usual phrasings:
// "Use `X`, not `Y`" / "Don't run `Y`" → commands; "Don't edit `path`" → paths.
export function deriveEnforce(text) {
  const t = String(text || '');
  const cmd = t.match(/\b(?:use|run)\s+`[^`]+`[^`]{0,20}?\b(?:not|instead of|rather than)\s+`([^`]+)`/i)
    || t.match(/\b(?:don'?t|do not|never)\s+(?:use|run|call)\s+`([^`]+)`/i);
  const path = t.match(/\b(?:don'?t|do not|never)\s+(?:edit|touch|modify|change|write to|commit to)\s+`([^`]+)`/i);
  const out = { level: 'remind', paths: [], commands: [] };
  if (cmd && /^[\w./@-]+(\s+[\w:./@-]+)*$/.test(cmd[1].trim())) out.commands.push(patternFor(cmd[1].trim()));
  if (path && !/\s/.test(path[1].trim())) out.paths.push(path[1].trim().replace(/^\.\//, '').replace(/\/$/, '/**'));
  return out.commands.length || out.paths.length ? out : null;
}

// Turn CLI input into a complete rule, or return the list of what is missing.
export function buildRule(input, { now = new Date(), defaultUser = 'user', taken = new Set() } = {}) {
  const errors = [];
  const text = str(input.text);
  const why = str(input.why);
  const quote = str(input.quote).slice(0, 160);
  const kind = str(input.kind) || 'rule';
  const scope = normScope(input);
  const until = normUntil(input.until);
  if (!text) errors.push('"text": the rule itself, one imperative sentence');
  if (!why) errors.push(`"why": the reason given (or "${NOT_STATED}" and ask the person once)`);
  if (!quote) errors.push('"quote": the person\'s words, verbatim');
  if (!scope) errors.push('"scope": {"global": true} or {"paths": [...], "tasks": [...], "commands": [...]}');
  if (!KINDS.includes(kind)) errors.push(`"kind" must be one of ${KINDS.join(', ')}`);
  errors.push(...until.errors);
  if (errors.length) return { errors };

  const said_at = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const user = str(defaultUser) || 'user';
  const saidBy = str(input.said_by) || user;
  const rule = {
    id: newId(text, said_at, taken),
    status: 'active',
    kind,
    text,
    why,
    said_by: saidBy,
    relayed_by: saidBy.toLowerCase() !== user.toLowerCase() ? user : undefined,
    said_at,
    source: str(input.source) || 'conversation',
    quote,
    scope,
    until: until.value,
    instead: str(input.instead) || undefined,
    enforce: mergeEnforce(normEnforce(input.enforce), kind === 'lesson' ? null : deriveEnforce(text)),
    broken: 0,
    confirmed: 1,
    history: [{ at: said_at, event: 'added' }],
  };
  return { rule: scrubDeep(JSON.parse(JSON.stringify(rule))) };
}

export function endRule(rule, { reason, now = new Date(), status = 'ended', supersededBy } = {}) {
  const at = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  rule.status = status;
  rule.ended_at = at;
  rule.end_reason = reason || 'ended by request';
  if (supersededBy) rule.superseded_by = supersededBy;
  rule.history = [...(rule.history || []), { at, event: status, note: rule.end_reason }];
  return rule;
}

export const activeRules = (ledger) => ledger.rules.filter((r) => r.status === 'active');
export const findRule = (ledger, id) => ledger.rules.find((r) => r.id === id || r.id === `r-${id}`);
