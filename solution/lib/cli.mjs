import { unusedRules, UNUSED_SESSIONS, UNUSED_DAYS } from './usage.mjs';
// nsit CLI. Claude runs it through Bash (path given in session context);
// hooks.json runs `nsit hook <Event>`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectRoot } from './paths.mjs';
import { buildRule, load, save, endRule, activeRules, findRule, describeScope, describeUntil, displayTime, saidByLine, serialize } from './store.mjs';
import { writeViews } from './render.mjs';
import { updateState, readState } from './state.mjs';
import { runHook } from './hooks.mjs';
import { recordRule } from './record.mjs';
import { ruleAnchors, withFingerprints } from './stale.mjs';
import { runMaintenance, reportLines } from './maintain.mjs';
import { tidyReport, tidyLines } from './tidy.mjs';
import { humanLines, removeLines } from './similar.mjs';
import { blame } from './record.mjs';
import { pickRule, whyText, reportHtml } from './report.mjs';
import os from 'node:os';
import { branchUntil, folderHints } from './hints.mjs';

export const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nsit');
export const CLI = `node "${BIN}"`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) out[k] = v;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

function readStdin() {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8');
  } catch { return ''; }
}

export function deliveredVia(r) {
  if (r.scope?.global) return 'CLAUDE.md (every session)';
  const via = [];
  if (r.scope?.paths?.length) via.push(`.claude/rules/nsit-${r.id}.md (loaded when matching files are touched)`);
  if (r.scope?.tasks?.length) via.push('injected when a prompt mentions its task');
  if (r.scope?.commands?.length) via.push('injected before matching commands');
  return via.join('; ');
}

function oneLine(r) {
  const scope = r.scope?.global ? 'global' : describeScope(r.scope);
  return `${r.id}  [${r.kind}, ${scope}]  ${r.text} — ${r.why}`;
}

function cmdAdd(root, args, io) {
  const raw = typeof args.json === 'string' ? args.json : io.stdin();
  let input;
  try { input = JSON.parse(raw || '{}'); } catch (e) {
    io.err(`nsit add: input is not valid JSON (${e.message}). Pass one JSON object on stdin or with --json.`);
    return 1;
  }
  let autoUntil = null;
  let droppedEnforce = null;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    try { autoUntil = branchUntil(root, input); } catch { autoUntil = null; }
    if (autoUntil) input.until = autoUntil;
    droppedEnforce = dropEditBlock(input);
  }
  const res = recordRule(root, input, { now: io.now() });
  if (res.status === 'invalid') {
    io.err(`nsit add: not saved. Missing or invalid:\n${res.errors.map((e) => `  - ${e}`).join('\n')}`);
    return 1;
  }
  const rule = res.rule;
  if (res.status === 'conflict') {
    io.err(`nsit add: not saved. This lesson contradicts what a person decided: ${res.conflicts.map((m) => `${m.other.id} "${m.other.text}" (${m.other.said_by})`).join('; ')}. Follow that rule, or ask the person.`);
    return 1;
  }
  if (res.status === 'confirmed') {
    io.out(`Already recorded as ${rule.id} (confirmed ${rule.confirmed}×): ${rule.text}`);
    return 0;
  }
  io.out([
    `Recorded ${rule.id}: ${rule.text}`,
    `  why: ${rule.why}`,
    `  said by: ${saidByLine(rule)} at ${displayTime(rule.said_at)}`,
    `  applies to: ${describeScope(rule.scope)}`,
    `  ends when: ${describeUntil(rule.until)}`,
    `  delivered via: ${deliveredVia(rule)}`,
    ...res.superseded.map((o) => `  replaces ${o.id}: "${o.text}" (${saidByLine(o)}, ${displayTime(o.said_at).slice(0, 10)}, because ${o.why}) — archived with the reason`),
    ...res.replacedLines.map((l) => `  ${l.relation === 'conflict' ? 'replaces' : 'moves'} ${l.file}:${l.line} "${l.text}" — line removed from ${l.file}, archived in the ledger`),
    ...res.similar.map((s) => (s.rule
      ? `  similar: ${s.rule.id} "${s.rule.text}" (${s.why}). If the new rule replaces it: \`nsit merge ${rule.id} ${s.rule.id}\`; if both hold, leave them.`
      : `  similar: ${s.line.file}:${s.line.line} "${s.line.text}" (${s.why}). If the new rule replaces it: \`nsit drop-line ${s.line.file}:${s.line.line}\`.`)),
    ...(res.superseded.length || res.replacedLines.some((l) => l.relation === 'conflict') ? ['  Tell the person in one line what was replaced and why; `nsit restore <id>` undoes it.'] : []),
    ...(droppedEnforce ? [`  enforce.paths left out: it treats every edit under ${droppedEnforce.join(', ')} as breaking the rule, which fits only "don't edit X" rules. The rule is still delivered whenever those files are worked on.`] : []),
    ...(autoUntil ? [`  end condition: a branch \`${autoUntil.branch}\` exists, so this ends when it is merged into ${autoUntil.into}. If that is not what was meant: \`nsit end ${rule.id}\` and record it again.`] : []),
    ...safeHints(root, rule).map((h) => `  a folder named "${h.word}" exists: ${h.dirs.map((d) => `${d}/`).join(', ')}. If the rule is about that code (not a git command), scope it: \`nsit update ${rule.id} --paths "${h.dirs.map((d) => `${d}/**`).join(',')}"\`.`),
    ...(res.views.overBudget ? ['  warning: more than 25 global rules; the oldest low-weight ones are left out of CLAUDE.md. Run `nsit tidy`.'] : []),
  ].join('\n'));
  return 0;
}

// enforce.paths blocks every edit to those paths. It fits a "don't edit X"
// rule, not a rule about how to write code there ("log through logger").
const EDIT_BAN = /\b(don'?t|do not|never|no)\s+(ever\s+)?(edit|edits|touch|change|changes|modify|write|writes|commit)\b|\bleave\b.{1,60}\balone\b|\b(frozen|freeze|read-only|off-limits|hands off)\b/i;
function dropEditBlock(input) {
  const paths = input.enforce?.paths;
  if (!Array.isArray(paths) || !paths.length) return null;
  if (input.kind === 'constraint' || EDIT_BAN.test(`${input.text || ''} ${input.quote || ''}`)) return null;
  const rest = { ...input.enforce };
  delete rest.paths;
  if (rest.commands?.length) input.enforce = rest; else delete input.enforce;
  return paths;
}

function safeHints(root, rule) {
  try { return folderHints(root, rule); } catch { return []; }
}

function cmdList(root, args, io) {
  const ledger = load(root);
  const rules = args.all ? ledger.rules : activeRules(ledger);
  if (!rules.length) { io.out(args.all ? 'No rules recorded.' : 'No active rules.'); return 0; }
  io.out(rules.map((r) => (r.status === 'active' ? oneLine(r) : `${oneLine(r)}  (${r.status}: ${r.end_reason})`)).join('\n'));
  return 0;
}

function cmdShow(root, args, io) {
  const id = args._[1];
  const r = id && findRule(load(root), id);
  if (!r) { io.err(`nsit show: no rule ${id || '(missing id)'}`); return 1; }
  io.out(serialize([r], '').replace(/\n<!-- nsit .* -->\n?$/s, '').trim());
  return 0;
}

function cmdEnd(root, args, io) {
  const id = args._[1];
  const ledger = load(root);
  const r = id && findRule(ledger, id);
  if (!r || r.status !== 'active') { io.err(`nsit end: no active rule ${id || '(missing id)'}`); return 1; }
  endRule(r, { reason: typeof args.reason === 'string' ? args.reason : 'ended by request', now: io.now() });
  save(root, ledger);
  writeViews(root, ledger);
  io.out(`Ended ${r.id}: ${r.text} — ${r.end_reason}`);
  return 0;
}

function cmdSkip(root, args, io) {
  updateState(root, (s) => { s.pending = null; });
  io.out('OK: not a lasting rule; nothing recorded.');
  return 0;
}

function cmdCheck(root, args, io) {
  const rep = runMaintenance(root, { now: io.now() });
  const lines = reportLines(rep, new Set(), 'nsit');
  const tidy = tidyLines(tidyReport(root), 'nsit');
  if (tidy.length) lines.push(`${tidy.length} tidy proposal(s): run \`nsit tidy\`.`);
  io.out(lines.length ? lines.join('\n') : 'All rules and CLAUDE.md references check out.');
  return 0;
}

function cmdUpdate(root, args, io) {
  const id = args._[1];
  const ledger = load(root);
  const r = id && findRule(ledger, id);
  if (!r || r.status !== 'active') { io.err(`nsit update: no active rule ${id || '(missing id)'}`); return 1; }
  const notes = [];
  if (typeof args.replace === 'string' && args.replace.includes('=')) {
    const [from, to] = args.replace.split(/=(.*)/s);
    const swap = (s) => (typeof s === 'string' ? s.split(from).join(to) : s);
    r.text = swap(r.text); r.instead = swap(r.instead);
    if (r.scope?.paths) r.scope.paths = r.scope.paths.map(swap);
    if (r.scope?.commands) r.scope.commands = r.scope.commands.map(swap);
    if (r.enforce?.paths) r.enforce.paths = r.enforce.paths.map(swap);
    if (r.enforce?.commands) r.enforce.commands = r.enforce.commands.map(swap);
    notes.push(`replaced "${from}" with "${to}"`);
  }
  for (const f of ['text', 'why', 'instead']) if (typeof args[f] === 'string') { r[f] = args[f]; notes.push(`${f} set`); }
  if (typeof args.paths === 'string' && args.paths.trim()) {
    const add = args.paths.split(',').map((p) => p.trim()).filter(Boolean);
    const scope = { ...(r.scope || {}) };
    delete scope.global;
    scope.paths = [...new Set([...(scope.paths || []), ...add])];
    r.scope = scope;
    if (r.kind === 'constraint' || r.enforce) r.enforce = { ...(r.enforce || {}), paths: [...new Set([...(r.enforce?.paths || []), ...add])] };
    notes.push(`paths added: ${add.join(', ')}`);
  }
  if (!notes.length) { io.err('nsit update: give --replace old=new, --text, --why, --instead or --paths'); return 1; }
  r.anchors = withFingerprints(root, ruleAnchors(r));
  delete r.stale;
  const at = io.now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  r.history = [...(r.history || []), { at, event: 'updated', note: notes.join('; ') }];
  save(root, ledger);
  writeViews(root, ledger);
  io.out(`Updated ${r.id}: ${r.text}`);
  return 0;
}

function cmdConfirm(root, args, io) {
  const id = args._[1];
  const ledger = load(root);
  const r = id && findRule(ledger, id);
  if (!r || r.status !== 'active') { io.err(`nsit confirm: no active rule ${id || '(missing id)'}`); return 1; }
  r.anchors = withFingerprints(root, ruleAnchors(r));
  delete r.stale;
  const at = io.now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  r.history = [...(r.history || []), { at, event: 'confirmed', note: 'still applies after the code changed' }];
  save(root, ledger);
  io.out(`Confirmed ${r.id} still applies: ${r.text}`);
  return 0;
}

function cmdTidy(root, args, io) {
  const lines = tidyLines(tidyReport(root), 'nsit');
  io.out(lines.length ? ['nsit tidy — proposals (ask the person before applying conflicts):', ...lines.map((l) => `- ${l}`)].join('\n') : 'Nothing to tidy: no duplicates, contradictions, misplaced lines or budget overruns.');
  return 0;
}

const stamp = (io) => io.now().toISOString().replace(/\.\d{3}Z$/, 'Z');

// Keep one rule, archive the other as replaced by it.
function cmdMerge(root, args, io) {
  const [, keepId, dropId] = args._;
  const ledger = load(root);
  const keep = keepId && findRule(ledger, keepId);
  const drop = dropId && findRule(ledger, dropId);
  if (!keep || !drop || keep === drop || keep.status !== 'active' || drop.status !== 'active') { io.err('nsit merge <keep-id> <drop-id>: two different active rules'); return 1; }
  endRule(drop, { status: 'superseded', reason: typeof args.reason === 'string' ? args.reason : `merged into ${keep.id}`, now: io.now(), supersededBy: keep.id });
  keep.confirmed = (keep.confirmed || 1) + (drop.confirmed || 1);
  keep.history = [...(keep.history || []), { at: stamp(io), event: 'merged', note: `${drop.id}: "${drop.text}"` }];
  save(root, ledger);
  writeViews(root, ledger);
  io.out(`Kept ${keep.id} ("${keep.text}"); ${drop.id} ("${drop.text}") archived as replaced by it.`);
  return 0;
}

function lineRef(root, ref) {
  const m = String(ref || '').match(/^(.+):(\d+)$/);
  return m && humanLines(root).find((h) => h.file === m[1] && h.line === Number(m[2]));
}

// Remove a human CLAUDE.md line (archived in the ledger with who wrote it).
function cmdDropLine(root, args, io) {
  const h = lineRef(root, args._[1]);
  if (!h) { io.err(`nsit drop-line <file>:<line>: no instruction line ${args._[1] || ''} (outside the nsit block)`); return 1; }
  const ledger = load(root);
  const b = blame(root, h.file, h.line);
  const at = b?.at || stamp(io);
  const rec = buildRule({ text: h.text, why: 'written in CLAUDE.md (no reason recorded)', quote: h.text, said_by: b?.author || 'CLAUDE.md', scope: h.scope, source: `${h.file}:${h.line}` }, { now: new Date(at), defaultUser: b?.author || 'CLAUDE.md', taken: new Set(ledger.rules.map((r) => r.id)) }).rule;
  endRule(rec, { reason: typeof args.reason === 'string' ? args.reason : 'removed from CLAUDE.md by request', now: io.now() });
  ledger.rules.push(rec);
  removeLines(root, [h]);
  save(root, ledger);
  io.out(`Removed ${h.file}:${h.line} "${h.text}" (archived as ${rec.id}).`);
  return 0;
}

// Turn a human CLAUDE.md line into a ledger rule (who/when from git blame),
// optionally scoped to paths; the line leaves CLAUDE.md.
function cmdAdopt(root, args, io) {
  const h = lineRef(root, args._[1]);
  if (!h) { io.err(`nsit adopt <file>:<line>: no instruction line ${args._[1] || ''} (outside the nsit block)`); return 1; }
  const b = blame(root, h.file, h.line);
  const csv = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
  const scope = args.paths || args.tasks ? { paths: csv(args.paths), tasks: csv(args.tasks) } : h.scope;
  const res = recordRule(root, {
    text: h.text, why: typeof args.why === 'string' ? args.why : 'written in CLAUDE.md (no reason recorded)', quote: h.text,
    said_by: b?.author, scope, source: `${h.file}:${h.line}`,
  }, { now: io.now(), saidAt: b ? new Date(b.at) : undefined });
  if (res.status !== 'added') { io.err(`nsit adopt: ${res.status === 'confirmed' ? `already recorded as ${res.rule.id}; remove the line with \`nsit drop-line ${h.file}:${h.line}\`` : (res.errors || []).join('; ')}`); return 1; }
  if (lineRef(root, `${h.file}:${h.line}`)?.raw === h.raw) removeLines(root, [h]);
  io.out(`Adopted ${h.file}:${h.line} as ${res.rule.id}: ${res.rule.text}\n  applies to: ${describeScope(res.rule.scope)}\n  delivered via: ${deliveredVia(res.rule)}`);
  return 0;
}

// Bring back an ended or replaced rule.
function cmdRestore(root, args, io) {
  const ledger = load(root);
  const r = args._[1] && findRule(ledger, args._[1]);
  if (!r || r.status === 'active') { io.err(`nsit restore: no ended rule ${args._[1] || '(missing id)'}`); return 1; }
  const by = r.superseded_by && findRule(ledger, r.superseded_by);
  r.status = 'active';
  r.history = [...(r.history || []), { at: stamp(io), event: 'restored', note: r.end_reason }];
  delete r.ended_at; delete r.end_reason; delete r.superseded_by;
  save(root, ledger);
  writeViews(root, ledger);
  io.out(`Restored ${r.id}: ${r.text}${by?.status === 'active' ? `. ${by.id} ("${by.text}") is still active: end it if it no longer holds (\`nsit end ${by.id} --reason "..."\`).` : ''}`);
  return 0;
}

function cmdUnused(root, args, io) {
  const list = unusedRules(activeRules(load(root)), readState(root), io.now());
  if (!list.length) { io.out(`No rule has gone ${UNUSED_SESSIONS} sessions and ${UNUSED_DAYS} days without applying (scoped rules only; nsit needs ${UNUSED_DAYS} days of history first).`); return 0; }
  for (const u of list) io.out(`${u.rule.id}  not applied in ${u.sessions} sessions over ${u.days} days: ${u.rule.text}`);
  io.out(`Retire one that no longer matters: nsit end <id> --reason "no longer applies"`);
  return 0;
}

function cmdWhy(root, args, io) {
  const q = args._.slice(1).join(' ');
  const ledger = load(root);
  const r = q && pickRule(ledger, q);
  if (!r) { io.err(`nsit why: no rule matches "${q}". Try \`nsit list --all\`.`); return 1; }
  io.out(whyText(ledger, r));
  return 0;
}

function cmdReport(root, args, io) {
  const out = typeof args.out === 'string' ? path.resolve(io.cwd(), args.out) : path.join(os.tmpdir(), 'nsit', `report-${path.basename(root)}.html`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, reportHtml(root, { now: io.now() }));
  io.out(`Wrote ${out}`);
  return 0;
}

// Only the person runs this: a one-time exception to a blocked rule.
function cmdAllow(root, args, io) {
  const id = args._[1];
  const r = id && findRule(load(root), id);
  if (!r || r.status !== 'active') { io.err(`nsit allow: no active rule ${id || '(missing id)'}`); return 1; }
  updateState(root, (s) => { s.allow = { ...(s.allow || {}), [r.id]: 'once' }; });
  io.out(`Allowed once: the next attempt that breaks ${r.id} ("${r.text}") goes through. The rule stays in force.`);
  return 0;
}

function cmdRender(root, args, io) {
  const ledger = load(root);
  save(root, ledger);
  const v = writeViews(root, ledger);
  io.out(`Rendered ${v.global} global rule(s) into CLAUDE.md and ${v.pathFiles} path-scoped rule file(s).`);
  return 0;
}

const HELP = `nsit — never say it twice

  nsit add            record a rule; JSON object on stdin (or --json '{...}'):
                      {"text","why","quote","said_by"?,"scope":{"global":true}|{"paths":[],"tasks":[],"commands":[]},
                       "until"?:{"type":"date|branch-merged|tag-exists|version-gte|file-exists|file-missing|commit-matches|ask",...},
                       "instead"?,"kind"?:"rule|lesson|constraint","enforce"?:{"paths":[],"commands":[]}}
  nsit list [--all]   active rules (with --all: ended ones too)
  nsit show <id>      full record: why, who, when, quote, scope, end condition
  nsit end <id> --reason "..."   retire a rule
  nsit skip           the last flagged message was not a lasting rule
  nsit render         regenerate CLAUDE.md block and .claude/rules files
  nsit check          end rules whose condition is met, follow renames, flag stale rules and CLAUDE.md lines
  nsit update <id> --replace old=new | --text "..." | --why "..." | --instead "..." | --paths "a/**,b/**"
  nsit confirm <id>   the rule still applies after its code changed
  nsit allow <id> --once   (for the person) let the next blocked attempt through once
  nsit tidy           propose merges, contradictions to settle, misplaced CLAUDE.md lines, budget fixes
  nsit merge <keep> <drop>   keep one rule, archive the other as replaced by it
  nsit drop-line <file>:<line>   remove a CLAUDE.md line (archived with who wrote it)
  nsit adopt <file>:<line> [--paths "a/**"] [--why "..."]   move a CLAUDE.md line into the ledger, optionally scoped
  nsit restore <id>   bring back an ended or replaced rule
  nsit why <id|words> the full story of one rule: why, who, when, history, what it replaced
  nsit unused         scoped rules that have not applied for ${UNUSED_SESSIONS} sessions and ${UNUSED_DAYS} days: candidates to retire
  nsit report [--out file.html]   one self-contained HTML page of all rules, lessons, endings, breaks and tokens
`;

export async function main(argv, io = defaultIo()) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (cmd === 'hook') return runHook(args._[1], io);
  const root = projectRoot({ cwd: io.cwd() });
  switch (cmd) {
    case 'add': return cmdAdd(root, args, io);
    case 'list': return cmdList(root, args, io);
    case 'show': return cmdShow(root, args, io);
    case 'end': return cmdEnd(root, args, io);
    case 'skip': return cmdSkip(root, args, io);
    case 'render': return cmdRender(root, args, io);
    case 'check': return cmdCheck(root, args, io);
    case 'update': return cmdUpdate(root, args, io);
    case 'confirm': return cmdConfirm(root, args, io);
    case 'allow': return cmdAllow(root, args, io);
    case 'tidy': return cmdTidy(root, args, io);
    case 'merge': return cmdMerge(root, args, io);
    case 'drop-line': return cmdDropLine(root, args, io);
    case 'adopt': return cmdAdopt(root, args, io);
    case 'restore': return cmdRestore(root, args, io);
    case 'why': return cmdWhy(root, args, io);
    case 'unused': return cmdUnused(root, args, io);
    case 'report': return cmdReport(root, args, io);
    case undefined: case 'help': case '--help': io.out(HELP); return 0;
    default: io.err(`nsit: unknown command ${cmd}\n\n${HELP}`); return 1;
  }
}

export function defaultIo() {
  return {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
    stdin: readStdin,
    now: () => new Date(),
    cwd: () => process.cwd(),
  };
}
