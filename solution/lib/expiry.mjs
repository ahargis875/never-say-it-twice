// End conditions ("until"), all checked locally. A rule ends when any of its
// conditions is met; "ask" conditions are never met automatically.

import fs from 'node:fs';
import path from 'node:path';
import { git, refExists, isAncestor, defaultBranch, commitsSince, shortSha } from './git.mjs';
import { endRule, describeCondition } from './store.mjs';

const today = (now) => now.toISOString().slice(0, 10);

export function readVersion(root, file) {
  const candidates = file ? [file] : ['package.json', 'pyproject.toml', 'Cargo.toml', 'VERSION', 'version.txt'];
  for (const f of candidates) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, 'utf8');
    if (f.endsWith('.json')) {
      try { const v = JSON.parse(text).version; if (v) return { version: String(v), file: f }; } catch { /* ignore */ }
    } else {
      const m = text.match(/^\s*version\s*=\s*["']([^"']+)["']/m) || text.match(/^\s*v?(\d+\.\d+(?:\.\d+)?\S*)\s*$/m);
      if (m) return { version: m[1], file: f };
    }
  }
  return null;
}

export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).replace(/^v/, '').split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0; const y = pb[i] ?? 0;
    if (typeof x === 'number' && typeof y === 'number') { if (x !== y) return x - y; }
    else if (String(x) !== String(y)) return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function checkCondition(root, c, rule, now = new Date()) {
  switch (c.type) {
    case 'date':
      return today(now) >= String(c.date).slice(0, 10) ? { met: true, reason: `the date ${c.date} was reached` } : { met: false };
    case 'branch-merged': {
      const into = c.into && refExists(root, c.into) ? c.into : defaultBranch(root);
      for (const ref of [c.branch, `origin/${c.branch}`]) {
        if (refExists(root, ref)) {
          if (!isAncestor(root, ref, into)) return { met: false };
          // A branch that was already contained in the target when the rule
          // was recorded (e.g. freshly created) has not "been merged" until
          // it gains new commits that then land.
          if (c.baseline?.merged && shortSha(root, ref) === c.baseline.tip) return { met: false };
          return { met: true, reason: `branch ${c.branch} was merged into ${into} (${shortSha(root, into)})` };
        }
      }
      // Branch deleted: look for a merge commit naming it.
      const re = new RegExp(`\\b${escapeRe(c.branch)}\\b`);
      const mergeLike = (k) => /\bmerge/i.test(k.subject) || /\(#\d+\)/.test(k.subject);
      const hit = commitsSince(root, rule?.said_at, into).find((k) => mergeLike(k) && (re.test(k.subject) || re.test(k.body)));
      return hit ? { met: true, reason: `branch ${c.branch} was merged into ${into} (${hit.sha}: ${hit.subject})` } : { met: false };
    }
    case 'tag-exists': {
      const out = (git(root, ['tag', '-l', c.tag]) || '').trim();
      return out ? { met: true, reason: `tag ${c.tag} exists` } : { met: false };
    }
    case 'version-gte': {
      const v = readVersion(root, c.file);
      return v && compareVersions(v.version, c.version) >= 0 ? { met: true, reason: `version ${v.version} in ${v.file} reached ${c.version}` } : { met: false };
    }
    case 'file-exists':
      return fs.existsSync(path.join(root, c.path)) ? { met: true, reason: `${c.path} now exists` } : { met: false };
    case 'file-missing':
      return !fs.existsSync(path.join(root, c.path)) ? { met: true, reason: `${c.path} is gone` } : { met: false };
    case 'commit-matches': {
      let re;
      try { re = new RegExp(c.pattern, 'i'); } catch { re = new RegExp(escapeRe(c.pattern), 'i'); }
      const hit = commitsSince(root, rule?.said_at).find((k) => re.test(k.subject) || re.test(k.body));
      return hit ? { met: true, reason: `commit ${hit.sha} "${hit.subject}" matches` } : { met: false };
    }
    case 'ask':
      return { met: false, ask: true };
    default:
      return { met: false };
  }
}

// End every active rule whose condition is met. Returns
// { ended: [{rule, reason}], asks: [{rule, condition}] }; mutates ledger.
export function runExpiry(root, ledger, now = new Date()) {
  const ended = [];
  const asks = [];
  for (const r of ledger.rules) {
    if (r.status !== 'active' || !r.until?.length) continue;
    let done = null;
    for (const c of r.until) {
      const res = checkCondition(root, c, r, now);
      if (res.met) { done = res.reason; break; }
      if (res.ask) asks.push({ rule: r, condition: describeCondition(c) });
    }
    if (done) {
      endRule(r, { reason: done, now });
      ended.push({ rule: r, reason: done });
    }
  }
  return { ended, asks: asks.filter((a) => a.rule.status === 'active') };
}

// Snapshot what is needed to judge a condition later (branch tips).
export function baselineUntil(root, until) {
  if (!until?.length) return until;
  return until.map((c) => {
    if (c.type !== 'branch-merged') return c;
    const into = c.into && refExists(root, c.into) ? c.into : defaultBranch(root);
    const ref = [c.branch, `origin/${c.branch}`].find((r) => refExists(root, r));
    if (!ref) return { ...c, baseline: { exists: false } };
    return { ...c, baseline: { exists: true, tip: shortSha(root, ref), merged: isAncestor(root, ref, into) } };
  });
}
