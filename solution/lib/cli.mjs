// nsit CLI. Claude runs it through Bash (path given in session context);
// hooks.json runs `nsit hook <Event>`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { projectRoot } from './paths.mjs';
import { load, save, buildRule, endRule, activeRules, findRule, describeScope, describeUntil, displayTime, saidByLine, serialize } from './store.mjs';
import { writeViews } from './render.mjs';
import { updateState } from './state.mjs';
import { runHook } from './hooks.mjs';
import { baselineUntil } from './expiry.mjs';
import { ruleAnchors, withFingerprints } from './stale.mjs';
import { runMaintenance, reportLines } from './maintain.mjs';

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

function gitUser(root) {
  try {
    return execFileSync('git', ['config', 'user.name'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim();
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

function normText(s) {
  return String(s).toLowerCase().replace(/[`'".,;:!?()]/g, '').replace(/\s+/g, ' ').trim();
}

function cmdAdd(root, args, io) {
  const raw = typeof args.json === 'string' ? args.json : io.stdin();
  let input;
  try { input = JSON.parse(raw || '{}'); } catch (e) {
    io.err(`nsit add: input is not valid JSON (${e.message}). Pass one JSON object on stdin or with --json.`);
    return 1;
  }
  const ledger = load(root);
  const taken = new Set(ledger.rules.map((r) => r.id));
  const { rule, errors } = buildRule(input, { now: io.now(), defaultUser: gitUser(root) || process.env.USER || 'user', taken });
  if (errors) {
    io.err(`nsit add: not saved. Missing or invalid:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
    return 1;
  }
  const dup = activeRules(ledger).find((r) => normText(r.text) === normText(rule.text));
  if (dup) {
    dup.confirmed = (dup.confirmed || 1) + 1;
    dup.history = [...(dup.history || []), { at: rule.said_at, event: 'confirmed', note: `${rule.said_by}: "${rule.quote}"` }];
    save(root, ledger);
    writeViews(root, ledger);
    updateState(root, (s) => { s.pending = null; });
    io.out(`Already recorded as ${dup.id} (confirmed ${dup.confirmed}×): ${dup.text}`);
    return 0;
  }
  rule.until = baselineUntil(root, rule.until);
  rule.anchors = withFingerprints(root, ruleAnchors(rule));
  ledger.rules.push(rule);
  save(root, ledger);
  const views = writeViews(root, ledger);
  updateState(root, (s) => { s.pending = null; s.lastAdded = rule.id; });
  io.out([
    `Recorded ${rule.id}: ${rule.text}`,
    `  why: ${rule.why}`,
    `  said by: ${saidByLine(rule)} at ${displayTime(rule.said_at)}`,
    `  applies to: ${describeScope(rule.scope)}`,
    `  ends when: ${describeUntil(rule.until)}`,
    `  delivered via: ${deliveredVia(rule)}`,
    ...(views.overBudget ? ['  warning: more than 25 global rules; run `nsit list` and merge or scope some.'] : []),
  ].join('\n'));
  return 0;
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
  if (!notes.length) { io.err('nsit update: give --replace old=new, --text, --why or --instead'); return 1; }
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
  nsit update <id> --replace old=new | --text "..." | --why "..." | --instead "..."
  nsit confirm <id>   the rule still applies after its code changed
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
