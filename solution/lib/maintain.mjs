// Keeping rules true over time: end rules whose condition is met, follow
// renames, flag rules whose code moved or changed, and fix stale commands
// and paths in the human-written CLAUDE.md files.

import fs from 'node:fs';
import path from 'node:path';
import { load, save } from './store.mjs';
import { writeViews, START, END } from './render.mjs';
import { runExpiry } from './expiry.mjs';
import { ruleAnchors, withFingerprints, checkAnchor, applyFix, anchorsInText, anchorExists, fingerprint, prefetchIdents } from './stale.mjs';
import { rewritePath } from './stale.mjs';
import { matchesCommand } from './scope.mjs';
import { git } from './git.mjs';
import { writeFileAtomic, stateDir } from './paths.mjs';
import crypto from 'node:crypto';
import { scrubDeep } from './scrub.mjs';

const at = (now) => now.toISOString().replace(/\.\d{3}Z$/, 'Z');

// An anchor that the rule itself contrasts against ("use X, not `npm test`")
// is meant to be absent: don't treat it as stale.
function contrasted(rule, a, issue) {
  const hay = `${rule.text}\n${rule.instead || ''}`;
  if (issue?.to && hay.includes(issue.to)) return true;
  const patterns = rule.enforce?.commands || [];
  if (a.kind === 'script' && patterns.length && matchesCommand(patterns, `npm run ${a.value}`)) return true;
  const neg = new RegExp(`\\b(not|never|instead of|rather than|don'?t use|avoid)\\b[^.;]{0,20}\`?[^\`]*${a.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
  return a.kind !== 'path' && a.kind !== 'dir' && neg.test(hay);
}

export function checkRules(root, ledger, now = new Date(), shared = newCtx()) {
  const updated = [];
  const stale = [];
  let changed = false;
  prefetchIdents(root, ledger.rules.filter((r) => r.status === 'active').flatMap((r) => r.anchors || []), shared);
  for (const r of ledger.rules) {
    if (r.status !== 'active') continue;
    if (!Array.isArray(r.anchors)) {
      r.anchors = withFingerprints(root, ruleAnchors(r));
      changed = true;
      continue; // first sight: baseline only
    }
    const ctx = shared;
    if (overBudget(ctx)) break; // big repo: finish on a later run
    const issues = [];
    const fixes = [];
    for (const a of r.anchors) {
      if (a.absent) {
        // Never existed when recorded: start tracking it once it appears.
        if (anchorExists(root, a)) { delete a.absent; const fp = fingerprint(root, a); if (fp) a.fp = fp; changed = true; }
        continue;
      }
      const issue = checkAnchor(root, a, ctx);
      if (!issue || contrasted(r, a, issue)) continue;
      if (issue.problem === 'renamed') fixes.push({ a, issue });
      else issues.push(issue.detail);
    }
    if (fixes.length) {
      for (const { a, issue } of fixes) {
        r.text = applyFix(r.text, a, issue);
        if (r.instead) r.instead = applyFix(r.instead, a, issue);
        if (a.kind !== 'script') {
          if (r.scope?.paths) r.scope.paths = r.scope.paths.map((g) => rewritePath(g, a.value, issue.to));
          if (r.enforce?.paths) r.enforce.paths = r.enforce.paths.map((g) => rewritePath(g, a.value, issue.to));
        }
        r.history = [...(r.history || []), { at: at(now), event: 'updated', note: issue.detail }];
        updated.push({ rule: r, detail: issue.detail, guessed: issue.guessed });
      }
      r.anchors = withFingerprints(root, ruleAnchors(r));
      changed = true;
    }
    const key = issues.join(' | ');
    if (issues.length) {
      if (r.stale?.key !== key) { r.stale = { at: at(now), key, issues }; changed = true; }
      stale.push({ rule: r, issues });
    } else if (r.stale) { delete r.stale; changed = true; }
  }
  return { updated, stale, changed };
}

export function claudeMdFiles(root) {
  const set = new Set(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']);
  const listed = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*CLAUDE.md', '*CLAUDE.local.md']) || '';
  for (const f of listed.split('\n').filter(Boolean)) if (!f.includes('node_modules/')) set.add(f);
  return [...set].filter((f) => fs.existsSync(path.join(root, f)));
}

// Scan human-written lines (outside the nsit block) of every CLAUDE.md.
// Renamed paths and replaced scripts are fixed in place; missing ones are
// reported for the person to decide.
export function scanClaudeMd(root, { fix = true, ctx = newCtx() } = {}) {
  const fixed = [];
  const stale = [];
  const files = claudeMdFiles(root);
  // Nothing changed since the last full scan (same commit, same working
  // tree, same instruction files): its result still holds.
  const key = scanKey(root, files);
  const cached = key && readScanCache(root);
  if (cached && cached.key === key) return { fixed: [], stale: cached.stale };
  prefetchIdents(root, files.flatMap((rel) => {
    try { return anchorsInText(fs.readFileSync(path.join(root, rel), 'utf8')); } catch { return []; }
  }), ctx);
  for (const rel of files) {
    const file = path.join(root, rel);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const base = path.dirname(file);
    let inBlock = false;
    let dirty = false;
    lines.forEach((line, i) => {
      if (line.includes(START)) inBlock = true;
      if (inBlock) { if (line.includes(END)) inBlock = false; return; }
      if (/<\/?work-log>/.test(line)) return;
      if (overBudget(ctx)) return;
      let next = line;
      for (const a of anchorsInText(line)) {
        // Paths in a nested CLAUDE.md are usually relative to its folder.
        // Its scripts and make targets belong to the nearest package.json or
        // Makefile at or above that folder.
        const anchorRoot = a.kind === 'path' || a.kind === 'dir'
          ? (fs.existsSync(path.join(base, a.value)) ? base : root)
          : a.kind === 'script' ? nearest(base, root, ['package.json'])
            : a.kind === 'make' ? nearest(base, root, ['Makefile', 'makefile', 'GNUmakefile'])
              : root;
        const issue = checkAnchor(anchorRoot, a, ctx);
        if (!issue) continue;
        // A script or target defined further up (the repo root's package.json) still counts.
        if ((a.kind === 'script' || a.kind === 'make') && ancestors(anchorRoot, root).some((d) => d !== anchorRoot && !checkAnchor(d, a, ctx))) continue;
        if (issue.to && line.includes(issue.to)) continue; // already contrasted on this line
        if (issue.problem === 'renamed' && fix) {
          next = applyFix(next, a, issue);
          fixed.push({ file: rel, line: i + 1, detail: issue.detail, before: line.trim(), after: next.trim() });
        } else if (issue.problem === 'missing') {
          stale.push({ file: rel, line: i + 1, detail: issue.detail, text: line.trim() });
        }
      }
      if (next !== line) { lines[i] = next; dirty = true; }
    });
    if (dirty) writeFileAtomic(file, lines.join('\n'));
  }
  // Cache only a complete scan that changed nothing (a fix changes the key).
  if (key && !fixed.length && !overBudget(ctx)) writeScanCache(root, { key, stale });
  return { fixed, stale };
}

function ancestors(dir, root) {
  const out = [];
  for (let d = dir; d.startsWith(root); d = path.dirname(d)) { out.push(d); if (d === root) break; }
  return out;
}

function nearest(dir, root, names) {
  for (let d = dir; d.startsWith(root); d = path.dirname(d)) {
    if (names.some((n) => fs.existsSync(path.join(d, n)))) return d;
    if (d === root) break;
  }
  return root;
}

function scanKey(root, files) {
  const head = git(root, ['rev-parse', 'HEAD']);
  const status = git(root, ['status', '--porcelain=v1']);
  if (head == null || status == null) return null;
  const stamps = files.map((f) => { try { const st = fs.statSync(path.join(root, f)); return `${f}:${st.mtimeMs}:${st.size}`; } catch { return f; } });
  return crypto.createHash('sha1').update([head.trim(), status, ...stamps].join('\n')).digest('hex');
}
const scanCacheFile = (root) => path.join(stateDir(root), 'claude-md-scan.json');
function readScanCache(root) { try { return JSON.parse(fs.readFileSync(scanCacheFile(root), 'utf8')); } catch { return null; } }
function writeScanCache(root, data) { try { fs.mkdirSync(stateDir(root), { recursive: true }); writeFileAtomic(scanCacheFile(root), JSON.stringify(scrubDeep(data))); } catch { /* cache only */ } }

// One cache per maintenance run (renames, file lists, code searches), and a
// time budget so a hook on a very large repo stops checking in time and
// finishes on a later run instead of being killed by its timeout.
const BUDGET_MS = Number(process.env.NSIT_CHECK_BUDGET_MS) || 6000;
export function newCtx(budget = BUDGET_MS) { return { since: undefined, deadline: Date.now() + budget }; }
const overBudget = (ctx) => ctx.deadline && Date.now() > ctx.deadline;

export function runMaintenance(root, { now = new Date(), claudeMd = true } = {}) {
  const ledger = load(root);
  const ctx = newCtx();
  const expiry = runExpiry(root, ledger, now);
  const rules = checkRules(root, ledger, now, ctx);
  if (expiry.ended.length || rules.changed) {
    save(root, ledger);
    writeViews(root, ledger);
  }
  const md = claudeMd ? scanClaudeMd(root, { ctx }) : { fixed: [], stale: [] };
  return { ended: expiry.ended, asks: expiry.asks, updated: rules.updated, stale: rules.stale, mdFixed: md.fixed, mdStale: md.stale };
}

// Lines for the model / the person. `seen` (a Set of keys) suppresses
// repeats of open questions within a session.
export function reportLines(rep, seen = new Set(), CLI = 'nsit') {
  const out = [];
  for (const e of rep.ended) out.push(`Ended ${e.rule.id} ("${e.rule.text}"): ${e.reason}. It no longer applies.`);
  for (const u of rep.updated) out.push(`Updated ${u.rule.id}: ${u.detail}${u.guessed ? ' (matched by file name)' : ''}; the rule now reads "${u.rule.text}".`);
  for (const f of rep.mdFixed) out.push(`Fixed ${f.file}:${f.line}: ${f.detail}. Now: "${f.after}".`);
  const once = (key, line) => { if (!seen.has(key)) { seen.add(key); out.push(line); } };
  for (const s of rep.stale) once(`stale:${s.rule.id}:${s.issues.join('|')}`, `Check ${s.rule.id} ("${s.rule.text}"): ${s.issues.join('; ')}. Ask the person whether it still applies, then \`${CLI} confirm ${s.rule.id}\`, \`${CLI} update ${s.rule.id} --text "..."\` or \`${CLI} end ${s.rule.id} --reason "..."\`.`);
  for (const s of rep.mdStale) once(`md:${s.file}:${s.text}`, `${s.file}:${s.line} may be out of date: ${s.detail} ("${s.text}"). Propose a fix to the person.`);
  for (const a of rep.asks) once(`ask:${a.rule.id}`, `Ask once: rule ${a.rule.id} ("${a.rule.text}") ends when ${a.condition}. Has that happened? If so: \`${CLI} end ${a.rule.id} --reason "..."\`.`);
  return out;
}
