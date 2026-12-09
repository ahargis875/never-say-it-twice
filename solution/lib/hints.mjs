// Small deterministic helps for `nsit add`, based on what the repo has.
//  - "till redesign lands" with a `redesign` branch -> end when it is merged.
//  - a rule naming a folder ("checkout is frozen") with no paths -> suggest
//    scoping it to that folder.

import { refExists, defaultBranch, trackedAndUntracked, git } from './git.mjs';

const UNTIL_BRANCH = /\b(?:until|till|til|once|when|after)\s+(?:the\s+)?`?([\w./-]+?)`?(?:\s+branch)?\s+(?:lands|landed|is merged|gets merged|merges|is in|goes in|ships)\b/gi;
const NAMED_BRANCH = /\b(?:the\s+)?`?([\w./-]+?)`?\s+branch\b/gi;

function onlyAsk(until) {
  if (!until) return true;
  const list = Array.isArray(until) ? until : [until];
  return list.length > 0 && list.every((c) => c && c.type === 'ask');
}

// An end condition to use instead of a missing or "ask" one, or null.
export function branchUntil(root, input) {
  if (!onlyAsk(input.until)) return null;
  const asks = input.until ? (Array.isArray(input.until) ? input.until : [input.until]) : [];
  const texts = [...asks.map((c) => c.text), input.quote, input.text].filter((s) => typeof s === 'string');
  // Only when the words say the rule lasts until something lands.
  if (!texts.some((t) => /\b(until|till|til|once|when|after)\b/i.test(t))) return null;
  const def = defaultBranch(root);
  const current = (git(root, ['symbolic-ref', '--short', 'HEAD']) || '').trim();
  const seen = new Set();
  for (const t of texts) {
    for (const re of [UNTIL_BRANCH, NAMED_BRANCH]) {
      for (const m of t.matchAll(re)) {
        const b = m[1];
        if (!b || seen.has(b) || b === def || b === current || /^(the|this|that|a|an|main|master|my|our|your|feature)$/i.test(b)) continue;
        seen.add(b);
        if (refExists(root, b)) return { type: 'branch-merged', branch: b, into: def };
      }
    }
  }
  return null;
}

const SKIP_DIRS = /(^|\/)(node_modules|\.git|\.claude|vendor|dist|build|\.worklog)(\/|$)/;
const STOP = new Set(['this', 'that', 'with', 'from', 'into', 'until', 'till', 'when', 'code', 'file', 'files', 'folder', 'never', 'always', 'dont', 'edit', 'rule', 'leave', 'alone', 'test', 'tests', 'only', 'main', 'branch', 'merged', 'lands']);

// Folders named by a word of a rule that has no paths: [{word, dirs}].
export function folderHints(root, rule, { maxFiles = 20000 } = {}) {
  if (rule.scope?.paths?.length) return [];
  const words = new Set();
  for (const s of [rule.text, rule.quote, ...(rule.scope?.tasks || [])]) {
    for (const w of String(s || '').toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || []) if (!STOP.has(w)) words.add(w);
  }
  if (!words.size) return [];
  const dirs = new Map();
  for (const f of trackedAndUntracked(root).slice(0, maxFiles)) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (SKIP_DIRS.test(d)) break;
      const base = parts[i - 1].toLowerCase();
      if (words.has(base)) dirs.set(d, base);
    }
  }
  const by = new Map();
  for (const [d, w] of dirs) by.set(w, [...(by.get(w) || []), d]);
  return [...by].filter(([, ds]) => ds.length <= 3).map(([word, ds]) => ({ word, dirs: ds }));
}
