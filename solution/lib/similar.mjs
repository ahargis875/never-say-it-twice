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
  + 'make sure keep project code instead rather actually also via per get got have has had need needs prefer go goes '
  + 'yourself myself hand manually ever full whole unless needed need under against about').split(' '));
const NEG_WORD = /^(not|never|don'?t|dont|do|doesn'?t|no|avoid|stop|without|mustn'?t|shouldn'?t|cannot|can'?t|nothing|none)$/i;
const NEG_START = /^\s*(?:[-*]\s+)?(?:please\s+|btw,?\s+|and\s+)?(don'?t|dont|do not|never|no|avoid|stop|must not|should not|shouldn'?t|mustn'?t|only humans)\b/i;
// Words after these are ruled out ("pnpm instead of npm", "hash, not tag").
const NEG_MID = /\b(instead of|rather than|not|never|over|unlike)\b/i;
// The clause rules out what it names ("Poetry is deprecated").
const NEG_END = /\b(is|are) (deprecated|banned|forbidden|not allowed|legacy|gone|dead)\b|\bno longer\b|\b(deprecated|banned|forbidden)\b/i;

// Same thing, different words.
const CANON = new Map(Object.entries({
  edit: ['modify', 'change', 'touch', 'alter', 'update', 'rewrite'],
  secret: ['api', 'key', 'keys', 'password', 'passwords', 'credential', 'credentials', 'token', 'tokens', 'secrets'],
  hardcode: ['hardcoded', 'hard-code', 'hard-coded', 'commit', 'embed'],
  time: ['timestamp', 'timestamps', 'datetime', 'datetimes', 'date', 'dates', 'times'],
  db: ['database', 'databases', 'postgres', 'postgre', 'postgresql', 'mysql', 'sqlite'],
  store: ['save', 'saved', 'persist', 'stored', 'write', 'written'],
  pr: ['pull', 'request', 'requests', 'prs'],
  ask: ['approval', 'approve', 'approved', 'permission', 'confirm', 'sign-off', 'signoff'],
  dep: ['dependency', 'dependencies', 'package', 'packages', 'deps', 'library', 'libraries', 'lib', 'libs'],
  add: ['install', 'installing', 'introduce', 'adding', 'new'],
  money: ['monetary', 'amount', 'amounts', 'price', 'prices', 'currency'],
  float: ['floating', 'floats', 'double-precision'],
  sha: ['hash', 'hashes', 'shas', 'digest'],
  pin: ['reference', 'lock', 'pinned'],
  branch: ['branches'],
  test: ['tests', 'testing', 'spec', 'specs'],
  comment: ['comments', 'docstring', 'docstrings', 'doc'],
  indent: ['indentation', 'indenting', 'indented'],
  quote: ['quotes', 'quoted', 'quoting'],
  error: ['errors', 'exception', 'exceptions'],
  log: ['logs', 'logging', 'logger'],
  function: ['functions', 'func', 'funcs', 'method', 'methods'],
  field: ['fields', 'key', 'property', 'properties', 'attribute'],
  response: ['responses', 'reply', 'output'],
  merge: ['merges', 'merging', 'merged'],
  pagination: ['paginate', 'paging', 'page'],
  'force-push': ['force', 'force-push', '--force', '-f', 'force-pushing'],
  mock: ['mocks', 'mocked', 'mocking', 'fake', 'fakes', 'stub', 'stubs', 'stubbed'],
}).flatMap(([k, ws]) => [[k, k], ...ws.map((w) => [w, k])]));
const canon = (w) => CANON.get(w) || w;

// Values of one kind: two rules picking different ones contradict.
const GROUPS = [
  ['single', 'double'], ['tab', 'space'], ['camelcase', 'snake_case', 'kebab-case', 'pascalcase'],
  ['offset', 'cursor', 'keyset'], ['squash', 'rebase'], ['utc', 'localtime'], ['sync', 'async'],
  ['english', 'spanish', 'german', 'french', 'russian', 'uzbek', 'chinese', 'japanese', 'portuguese', 'italian'],
  ['class', 'functional'], ['relative', 'absolute'], ['light', 'dark'], ['monorepo', 'polyrepo'],
  ['rest', 'graphql', 'grpc'], ['decimal', 'float'],
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
  ['dev', 'staging', 'prod', 'production', 'sandbox'], ['orm', 'raw'],
  ['mock', 'real'],
];
const GROUP_OF = new Map(GROUPS.flatMap((g, i) => g.map((w) => [w, i])));

// Finer kinds than failures.mjs families, so "use vitest" and "use eslint"
// are different subjects. Words naming the kind are folded into it.
const KIND = new Map(Object.entries({
  'js-pm': ['npm', 'pnpm', 'yarn', 'bun'],
  test: ['jest', 'vitest', 'mocha', 'ava', 'jasmine', 'pytest', 'unittest', 'nose', 'rspec', 'minitest', 'phpunit', 'playwright', 'cypress'],
  lint: ['eslint', 'biome', 'ruff', 'flake8', 'pylint', 'golangci-lint', 'rubocop', 'tslint', 'stylelint'],
  format: ['prettier', 'black', 'gofmt', 'rustfmt', 'dprint', 'autopep8', 'yapf'],
  bundle: ['vite', 'webpack', 'rollup', 'esbuild', 'parcel', 'turbopack'],
  'py-pm': ['pip', 'pip3', 'uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'conda'],
  css: ['tailwind', 'tailwindcss', 'styled-components', 'emotion', 'sass', 'scss', 'less', 'css-modules', 'vanilla-extract', 'stitches'],
  orm: ['sqlalchemy', 'prisma', 'typeorm', 'sequelize', 'drizzle', 'activerecord', 'hibernate', 'knex', 'peewee', 'gorm'],
}).flatMap(([k, ws]) => ws.map((w) => [w, k])));
const KIND_WORDS = { test: /^(test|unit|runner)$/, lint: /^(lint|linting|linter)$/, format: /^(format|formatting|formatter)$/, bundle: /^(bundle|bundler|bundling|build)$/, 'js-pm': /^(dep|add|manager|lockfile|lock|pin)$/, 'py-pm': /^(dep|add|manager|lockfile|lock|python|pin)$/, css: /^(style|styling|css|stylesheet)$/, orm: /^(orm|model|query)$/ };
const SUB_KIND = { format: 'format', fmt: 'format', lint: 'lint', check: 'lint', test: 'test' };
function kindOf(w, next) {
  if (next && SUB_KIND[next] && (KIND.get(w) || familyOf(w))) return SUB_KIND[next]; // "ruff format" formats
  return KIND.get(w) || familyOf(w);
}

const stem = (w) => w.replace(/(?<=[a-z]{2})ies$/, 'y').replace(/(?<=[a-z]{2}(s|x|z|ch|sh))es$/, '').replace(/(?<=[a-z]{2}[^s])s$/, '').replace(/-(based|style|only|like)$/, '').replace(/(?<=[a-z]{4})ment$/, '').replace(/(?<=[a-z]{4})ly$/, '');
// "skip X" says "don't run X".
const SKIP_VERB = /^(skip|skipping|omit|disable|bypass)$/;
const isPathLike = (v) => /\//.test(v) || /\.[a-z0-9]{1,5}$/i.test(v) || /^\.\w/.test(v);

// "npm install <pkg>" is the npm choice itself; "npm run lint" is more.
const GENERIC_USE = /^(install|i|add|ci|remove|rm|uninstall|update|upgrade|dlx|exec|x)$/;
function genericKey(v) {
  const toks = v.toLowerCase().trim().split(/\s+/);
  return toks.slice(1).every((w) => GENERIC_USE.test(w) || w.startsWith('<') || w.startsWith('-')) ? toks[0] : toks.join(' ');
}

const word = (w0) => { const w = w0.replace(/^'+|'+$/g, '').toLowerCase(); return w; };

// Parse a statement into subject tokens, anchors and value choices, each
// marked ruled-out (negated) or not.
export function analyze(text) {
  const raw = String(text || '');
  const subject = new Set();
  const anchors = new Map(); // value → negated
  const choices = []; // { key, family, negated }
  const polar = new Map(); // verb → negated (first content word per clause)
  const pol = new Map(); // subject token → Set of polarities it was said with
  const clauses = raw.split(/[;—–]|,\s+(?=(?:not|never|no|but|and|so)\b)|\s-\s|\.\s|\bbut\b|:\s/i);
  for (const clause of clauses) {
    const plain = clause.replace(/\x60[^\x60]*\x60/g, (m) => 'x'.repeat(m.length));
    const allNeg = NEG_START.test(plain) || NEG_END.test(plain);
    const mid = !NEG_START.test(plain) ? plain.search(NEG_MID) : -1;
    let skipAt = -1;
    const negAt = (pos) => allNeg || (mid >= 0 && pos > mid) || (skipAt >= 0 && pos >= skipAt);
    const mark = (t, n) => { if (!pol.has(t)) pol.set(t, new Set()); pol.get(t).add(n); };
    for (const m of clause.matchAll(/\x60([^\x60]+)\x60/g)) {
      const v = m[1].trim();
      const toks = v.split(/\s+/);
      const first = toks[0].toLowerCase();
      const negated = negAt(m.index);
      const fam = kindOf(first, toks[1]?.toLowerCase());
      const viaSub = fam && SUB_KIND[toks[1]?.toLowerCase()] === fam && !KIND.get(first);
      if (fam) { choices.push({ key: viaSub ? first : genericKey(v), family: fam, negated }); subject.add(`fam:${fam}`); continue; }
      if (/^\d+(\.\d+)*$/.test(v)) { choices.push({ key: v, family: 'num', negated }); continue; }
      const gv = canon(stem(v.toLowerCase()));
      if (toks.length === 1 && GROUP_OF.has(gv)) { const g = GROUP_OF.get(gv); choices.push({ key: gv, family: `g${g}`, negated }); subject.add(`grp:${g}`); continue; }
      const a = v.replace(/^\.\//, '').replace(/\/\*\*$|\/$/, '').toLowerCase();
      anchors.set(a, negated);
      subject.add(a); mark(a, negated);
      for (const w of a.split(/[^a-z0-9_-]+/)) if (w.length > 2 && !STOP.has(w)) { subject.add(canon(stem(w))); mark(canon(stem(w)), negated); }
    }
    let firstContent = true;
    for (const m of plain.matchAll(/[A-Za-z0-9][\w'.+-]*/g)) {
      let w = word(m[0]).replace(/\.$/, '');
      if (/^x+$/.test(w)) continue;
      if (SKIP_VERB.test(w) && skipAt < 0) { skipAt = m.index; w = 'run'; }
      const negated = negAt(m.index);
      if (/^\d+(\.\d+)*$/.test(w)) { choices.push({ key: w, family: 'num', negated }); continue; }
      if (w.length < 2 || STOP.has(w) || NEG_WORD.test(w)) continue;
      const fam = kindOf(w) || kindOf(stem(w));
      if (fam) { choices.push({ key: kindOf(w) ? w : stem(w), family: fam, negated }); subject.add(`fam:${fam}`); continue; }
      const st = canon(stem(w));
      if (GROUP_OF.has(st) || GROUP_OF.has(w)) {
        const g = GROUP_OF.has(st) ? GROUP_OF.get(st) : GROUP_OF.get(w);
        choices.push({ key: GROUP_OF.has(st) ? st : w, family: `g${g}`, negated });
        subject.add(`grp:${g}`);
        continue;
      }
      if (w.length < 3) continue;
      if (firstContent) { polar.set(st, negated); firstContent = false; }
      subject.add(st); mark(st, negated);
    }
  }
  const kinds = new Set([...subject].filter((x) => x.startsWith('fam:')).map((x) => x.slice(4)));
  for (const w of [...subject]) if ([...kinds].some((k) => KIND_WORDS[k]?.test(w))) subject.delete(w);
  return { subject, anchors, choices, polar, pol, negative: NEG_START.test(raw) && !choices.some((c) => !c.negated) };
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
  const sharedAnchor = [...A.anchors.keys()].some((x) => B.anchors.has(x));
  const inter2 = [...A.subject].filter((x) => B.subject.has(x)).length;
  const overlap = inter2 / Math.max(1, Math.min(A.subject.size, B.subject.size));
  // One says nothing beyond the other's subject, and both name a tool kind:
  // "Install dependencies with `npm install`" vs "Use `pnpm`; the lockfile is …".
  const inner = [...A.subject].filter((x) => B.subject.has(x));
  const nested = inner.some((x) => x.startsWith('fam:')) && (inner.length === A.subject.size || inner.length === B.subject.size);
  // Shared words said with the same polarity in both, or opposite ones
  // (a word said both ways in one statement counts for neither).
  let agree = 0; let disagree = 0;
  for (const [t, ps] of A.pol) {
    const qs = B.pol.get(t);
    if (!qs || ps.size > 1 || qs.size > 1) continue;
    if ([...ps][0] === [...qs][0]) agree++; else disagree++;
  }
  const same = score >= 0.5 || (inter2 >= 2 && overlap >= 0.6) || (sharedAnchor && score >= 0.15) || nested;
  // A shared verb said by one and forbidden by the other ("mock the db" vs "never mock the db").
  const flipEarly = [...A.polar].find(([k, n]) => B.polar.has(k) && B.polar.get(k) !== n);
  if (!same && flipEarly && inter2 >= 2 && disagree >= agree) return { relation: 'conflict', score, why: `one says ${flipEarly[0]}, the other says don't` };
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
  // A shared path/identifier, or a shared verb, allowed by one and ruled out by the other.
  const flipA = [...A.anchors].find(([k, n]) => B.anchors.has(k) && B.anchors.get(k) !== n);
  if (flipA && disagree >= agree) return { relation: 'conflict', score, why: `one allows \`${flipA[0]}\`, the other rules it out` };
  const flipV = [...A.polar].find(([k, n]) => B.polar.has(k) && B.polar.get(k) !== n);
  if (flipV && inter2 >= 2 && disagree >= agree) return { relation: 'conflict', score, why: `one says ${flipV[0]}, the other says don't` };
  if (disagree > agree && (sharedAnchor || score >= 0.6 || disagree >= 2)) return { relation: 'conflict', score, why: 'one forbids what the other allows' };
  if (A.negative !== B.negative && disagree >= agree && (sharedAnchor || score >= 0.6)) return { relation: 'conflict', score, why: 'one forbids what the other allows' };
  // Same rule only if one says no more than the other (or nearly so);
  // "commit messages in English" vs "… in Uzbek" stays ambiguous.
  const subset = [...A.subject].every((x) => B.subject.has(x)) || [...B.subject].every((x) => A.subject.has(x));
  const sharedPref = [...prefA].some((k) => prefB.has(k));
  // Same alternative, different things ruled out: two separate rules.
  if (rejA.size && rejB.size && ![...rejA].some((k) => rejB.has(k))) return { relation: 'related', score, why: 'same alternative, different things ruled out' };
  if (subset || score >= 0.8 || sharedAnchor || sharedPref || (overlap >= 0.75 && agree >= 2 && !disagree && Math.min(A.subject.size, B.subject.size) - inter2 <= 1)) return { relation: 'duplicate', score, why: 'same rule' };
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
