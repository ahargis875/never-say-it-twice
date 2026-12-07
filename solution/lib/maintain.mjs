// Keeping rules true over time: end rules whose condition is met, follow
// renames, flag rules whose code moved or changed, and fix stale commands
// and paths in the human-written CLAUDE.md files.

import fs from 'node:fs';
import path from 'node:path';
import { load, save } from './store.mjs';
import { writeViews, START, END } from './render.mjs';
import { runExpiry } from './expiry.mjs';
import { ruleAnchors, withFingerprints, checkAnchor, applyFix, anchorsInText, anchorExists, fingerprint } from './stale.mjs';
import { rewritePath } from './stale.mjs';
import { matchesCommand } from './scope.mjs';
import { git } from './git.mjs';
import { writeFileAtomic } from './paths.mjs';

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

export function checkRules(root, ledger, now = new Date()) {
  const updated = [];
  const stale = [];
  let changed = false;
  for (const r of ledger.rules) {
    if (r.status !== 'active') continue;
    if (!Array.isArray(r.anchors)) {
      r.anchors = withFingerprints(root, ruleAnchors(r));
      changed = true;
      continue; // first sight: baseline only
    }
    const ctx = { since: undefined };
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
export function scanClaudeMd(root, { fix = true } = {}) {
  const fixed = [];
  const stale = [];
  for (const rel of claudeMdFiles(root)) {
    const file = path.join(root, rel);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const base = path.dirname(file);
    let inBlock = false;
    let dirty = false;
    lines.forEach((line, i) => {
      if (line.includes(START)) inBlock = true;
      if (inBlock) { if (line.includes(END)) inBlock = false; return; }
      if (/<\/?work-log>/.test(line)) return;
      const ctx = {};
      let next = line;
      for (const a of anchorsInText(line)) {
        // Paths in a nested CLAUDE.md are usually relative to its folder.
        const anchorRoot = a.kind === 'path' || a.kind === 'dir'
          ? (fs.existsSync(path.join(base, a.value)) ? base : root)
          : root;
        const issue = checkAnchor(anchorRoot, a, ctx);
        if (!issue) continue;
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
  return { fixed, stale };
}

export function runMaintenance(root, { now = new Date(), claudeMd = true } = {}) {
  const ledger = load(root);
  const expiry = runExpiry(root, ledger, now);
  const rules = checkRules(root, ledger, now);
  if (expiry.ended.length || rules.changed) {
    save(root, ledger);
    writeViews(root, ledger);
  }
  const md = claudeMd ? scanClaudeMd(root) : { fixed: [], stale: [] };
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
