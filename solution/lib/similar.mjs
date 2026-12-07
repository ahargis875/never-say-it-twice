// Duplicate and contradiction detection, deterministic. Two statements are
// about the same subject when they share a path/identifier anchor or most of
// their words (Jaccard ≥ 0.5 after stop words; tools count by family, so
// "use npm" and "use pnpm" share the subject "js package manager").
// On the same subject they conflict when one prefers what the other rejects,
// when they prefer different values of the same kind (npm vs pnpm, port 3000
// vs 8080), or when one forbids what the other allows.

import fs from 'node:fs';
import path from 'node:path';
import { familyOf } from './failures.mjs';
import { START, END } from './render.mjs';
import { claudeMdFiles } from './maintain.mjs';
import { globToRegex } from './scope.mjs';

const STOP = new Set(('a an the to of in on for and or but is are be was were it its this that these those we you i our your '
  + 'use using used run running with from at by as do does did done please just only always should must shall will would '
  + 'can could may might all any every each when where which who what how here there now then so if than into out up '
  + 'make sure keep project code instead rather actually also via per').split(' '));
const NEG = /\b(not|never|don'?t|do not|doesn'?t|no|avoid|stop|without|instead of|rather than|mustn'?t|shouldn'?t|cannot|can'?t)\b/i;
const NEG_START = /^\s*(?:[-*]\s+)?(?:please\s+)?(don'?t|do not|never|no|avoid|stop|must not|should not)\b/i;

// Finer kinds than failures.mjs families, so "use vitest" and "use eslint"
// are different subjects. Words naming the kind are folded into it.
const KIND = new Map(Object.entries({
  'js-pm': ['npm', 'pnpm', 'yarn', 'bun'],
  test: ['jest', 'vitest', 'mocha', 'ava', 'jasmine', 'pytest', 'unittest', 'nose', 'rspec', 'minitest', 'phpunit', 'playwright', 'cypress'],
  lint: ['eslint', 'biome', 'ruff', 'flake8', 'pylint', 'golangci-lint', 'rubocop', 'tslint', 'stylelint'],
  format: ['prettier', 'black', 'gofmt', 'rustfmt', 'dprint', 'autopep8', 'yapf'],
  bundle: ['vite', 'webpack', 'rollup', 'esbuild', 'parcel', 'turbopack'],
  'py-pm': ['pip', 'pip3', 'uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'conda'],
}).flatMap(([k, ws]) => ws.map((w) => [w, k])));
const KIND_WORDS = { test: /^(test|tests|testing|unit|runner)$/, lint: /^(lint|linting|linter)$/, format: /^(format|formatting|formatter)$/, bundle: /^(bundle|bundler|bundling|build)$/, 'js-pm': /^(package|packages|install|installs|manager|dependencies|dependency|deps|dep|lockfile|lock)$/, 'py-pm': /^(package|packages|install|installs|manager|dependencies|dependency|deps|dep|lockfile|lock)$/ };
const kindOf = (w) => KIND.get(w) || familyOf(w);

const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(?<=[a-z]{3})(es|s)$/, '');
const isPathLike = (v) => /\//.test(v) || /\.[a-z0-9]{1,5}$/i.test(v) || /^\.\w/.test(v);

// "npm install <pkg>" is the npm choice itself; "npm run lint" is more.
const GENERIC_USE = /^(install|i|add|ci|remove|rm|uninstall|update|upgrade|dlx|exec|x)$/;
function genericKey(v) {
  const toks = v.toLowerCase().trim().split(/\s+/);
  return toks.slice(1).every((w) => GENERIC_USE.test(w) || w.startsWith('<') || w.startsWith('-')) ? toks[0] : toks.join(' ');
}

// Parse a statement into subject tokens, anchors and value choices.
export function analyze(text) {
  const raw = String(text || '');
  const subject = new Set();
  const anchors = new Set();
  const choices = []; // { key, family, negated }
  const clauses = raw.split(/[,;—–]|\s-\s|\.\s|\bbut\b/i);
  for (const clause of clauses) {
    const negated = NEG.test(clause.replace(/`[^`]*`/g, ' x '));
    for (const m of clause.matchAll(/`([^`]+)`/g)) {
      const v = m[1].trim();
      const first = v.split(/\s+/)[0].toLowerCase();
      const fam = kindOf(first);
      if (fam) { choices.push({ key: genericKey(v), family: fam, negated }); subject.add(`fam:${fam}`); }
      else if (/^\d+(\.\d+)*$/.test(v)) choices.push({ key: v, family: 'num', negated });
      else { const a = v.replace(/^\.\//, '').replace(/\/\*\*$|\/$/, '').toLowerCase(); anchors.add(a); subject.add(`a:${a}`); }
    }
    const bare = clause.replace(/`[^`]*`/g, ' ');
    for (const m of bare.matchAll(/\b\d+(?:\.\d+)*\b/g)) choices.push({ key: m[0], family: 'num', negated });
    for (const w0 of bare.toLowerCase().split(/[^a-z0-9'_-]+/)) {
      const w = w0.replace(/^'+|'+$/g, '');
      if (!w || w.length < 3 || /^\d/.test(w) || STOP.has(w) || NEG.test(w)) continue;
      const fam = kindOf(w);
      if (fam) { choices.push({ key: w, family: fam, negated }); subject.add(`fam:${fam}`); continue; }
      subject.add(stem(w));
    }
  }
  const kinds = new Set([...subject].filter((x) => x.startsWith('fam:')).map((x) => x.slice(4)));
  for (const w of [...subject]) if ([...kinds].some((k) => KIND_WORDS[k]?.test(w))) subject.delete(w);
  return { subject, anchors, choices, negative: NEG_START.test(raw) && !choices.some((c) => !c.negated) };
}

function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const prefix = (g) => String(g).split(/[*?{[]/)[0].replace(/\/$/, '');

// Could the two scopes apply to the same work?
export function scopesOverlap(s1, s2) {
  if (!s1 || !s2 || s1.global || s2.global) return true;
  const p1 = s1.paths || [];
  const p2 = s2.paths || [];
  if (p1.length && p2.length) {
    return p1.some((a) => p2.some((b) => {
      const pa = prefix(a); const pb = prefix(b);
      return pa.startsWith(pb) || pb.startsWith(pa) || globToRegex(a).test(pb) || globToRegex(b).test(pa);
    }));
  }
  const share = (x, y) => (x || []).some((v) => (y || []).includes(v));
  if (share(s1.tasks, s2.tasks) || share(s1.commands, s2.commands)) return true;
  // One is path-scoped, the other task/command-scoped: may still meet.
  return true;
}

const keys = (cs, neg) => new Set(cs.filter((c) => c.negated === neg).map((c) => c.key));

// Compare two {text, scope} statements → { relation, score, why } or null.
// relation: 'duplicate' | 'conflict' | 'related'.
export function compare(a, b) {
  if (!scopesOverlap(a.scope, b.scope)) return null;
  const A = analyze(a.text);
  const B = analyze(b.text);
  const score = jaccard(A.subject, B.subject);
  const sharedAnchor = [...A.anchors].some((x) => B.anchors.has(x));
  // One says nothing beyond the other's subject, and both name a tool kind:
  // "Install dependencies with `npm install`" vs "Use `pnpm`; the lockfile is …".
  const inner = [...A.subject].filter((x) => B.subject.has(x));
  const nested = inner.some((x) => x.startsWith('fam:')) && (inner.length === A.subject.size || inner.length === B.subject.size);
  const same = score >= 0.5 || (sharedAnchor && score >= 0.25) || nested;
  if (!same) return score >= 0.3 ? { relation: 'related', score, why: 'similar wording' } : null;
  const prefA = keys(A.choices, false); const rejA = keys(A.choices, true);
  const prefB = keys(B.choices, false); const rejB = keys(B.choices, true);
  // Ruling out a tool rules out its generic uses ("not npm" vs "npm install").
  const GENERIC = /^(install|i|add|ci|remove|rm|uninstall|update|upgrade)$/;
  const rules = (rej, k) => rej.has(k) || [...rej].some((r) => k.startsWith(`${r} `) && k.slice(r.length + 1).split(' ').every((w) => GENERIC.test(w) || w.startsWith('<') || w.startsWith('-')));
  const hit = [...prefA].find((k) => rules(rejB, k)) || [...prefB].find((k) => rules(rejA, k));
  if (hit) return { relation: 'conflict', score, why: `one prefers \`${hit}\`, the other rules it out` };
  for (const fam of new Set(A.choices.map((c) => c.family))) {
    const pa = A.choices.filter((c) => c.family === fam && !c.negated).map((c) => c.key);
    const pb = B.choices.filter((c) => c.family === fam && !c.negated).map((c) => c.key);
    // "use pnpm" vs "use `npm run lint`": the line is about linting, not the
    // tool choice alone — let Claude decide rather than replace it.
    const words = (k) => k.split(' ').length;
    if (pa.length && pb.length && !pa.some((k) => pb.includes(k)) && pa.some((k) => words(k) > 1) !== pb.some((k) => words(k) > 1)) {
      return { relation: 'related', score, why: `mentions \`${pa[0]}\` vs \`${pb[0]}\` — check whether it should change` };
    }
    if (pa.length && pb.length && !pa.some((k) => pb.includes(k))) {
      return { relation: 'conflict', score, why: `different choice: \`${pa[0]}\` vs \`${pb[0]}\`` };
    }
  }
  if (A.negative !== B.negative && (sharedAnchor || score >= 0.6)) return { relation: 'conflict', score, why: 'one forbids what the other allows' };
  // Same rule only if one says no more than the other (or nearly so);
  // "commit messages in English" vs "… in Uzbek" stays ambiguous.
  const subset = [...A.subject].every((x) => B.subject.has(x)) || [...B.subject].every((x) => A.subject.has(x));
  const sharedPref = [...prefA].some((k) => prefB.has(k));
  // Same alternative, different things ruled out: two separate rules.
  if (rejA.size && rejB.size && ![...rejA].some((k) => rejB.has(k))) return { relation: 'related', score, why: 'same alternative, different things ruled out' };
  if (subset || score >= 0.8 || sharedAnchor || sharedPref) return { relation: 'duplicate', score, why: 'same rule' };
  return { relation: 'related', score, why: 'same subject, different details — decide whether one replaces the other' };
}

const RANK = { conflict: 3, duplicate: 2, related: 1 };

// Best matches of a statement among candidates, strongest first.
export function findSimilar(stmt, candidates) {
  const out = [];
  for (const c of candidates) {
    const res = compare(stmt, c);
    if (res) out.push({ ...res, other: c });
  }
  return out.sort((x, y) => RANK[y.relation] - RANK[x.relation] || y.score - x.score);
}

// Human-written instruction lines of every CLAUDE.md (outside the nsit
// block, headings, code fences and comments). Nested files are scoped to
// their folder.
export function humanLines(root) {
  const out = [];
  for (const rel of claudeMdFiles(root)) {
    const dir = path.dirname(rel);
    const scope = dir === '.' || dir === '.claude' ? { global: true } : { paths: [`${dir}/**`] };
    const lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n');
    let inBlock = false; let fence = false; let comment = false;
    lines.forEach((line, i) => {
      if (line.includes(START)) inBlock = true;
      if (inBlock) { if (line.includes(END)) inBlock = false; return; }
      if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
      if (fence) return;
      if (comment || /^\s*<!--/.test(line)) { comment = !/-->/.test(line); return; }
      const t = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim();
      if (!t || /^#/.test(t) || /^<\/?[\w-]+>$/.test(t) || /^@\S+$/.test(t) || t.length < 8) return;
      out.push({ file: rel, line: i + 1, raw: line, text: t, scope });
    });
  }
  return out;
}

// Remove lines (1-based numbers per file) from CLAUDE.md files.
export function removeLines(root, items) {
  const byFile = new Map();
  for (const it of items) byFile.set(it.file, [...(byFile.get(it.file) || []), it]);
  for (const [rel, its] of byFile) {
    const file = path.join(root, rel);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const it of its.sort((x, y) => y.line - x.line)) {
      if (lines[it.line - 1] === it.raw) lines.splice(it.line - 1, 1);
    }
    fs.writeFileSync(file, lines.join('\n'));
  }
}
