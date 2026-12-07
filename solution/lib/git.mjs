// Small, failure-tolerant git wrappers (no network commands).

import { execFileSync } from 'node:child_process';

export function git(root, args, { allowFail = true } = {}) {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 16 * 1024 * 1024 }).toString();
  } catch (e) {
    if (!allowFail) throw e;
    return null;
  }
}

export const isRepo = (root) => git(root, ['rev-parse', '--git-dir']) !== null;
export const refExists = (root, ref) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null;
export const shortSha = (root, ref) => (git(root, ['rev-parse', '--short', ref]) || '').trim();

export function defaultBranch(root) {
  for (const b of ['main', 'master', 'trunk', 'develop']) if (refExists(root, b)) return b;
  return (git(root, ['symbolic-ref', '--short', 'HEAD']) || 'main').trim();
}

export function isAncestor(root, a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: root, stdio: 'ignore', timeout: 5000 });
    return true;
  } catch { return false; }
}

// Commits since a time on a ref: [{sha, subject, body}]
export function commitsSince(root, since, ref = 'HEAD', limit = 500) {
  const args = ['log', ref, `--max-count=${limit}`, '--format=%h%x1f%s%x1f%b%x1e'];
  if (since) args.push(`--since=${since}`);
  const out = git(root, args);
  if (!out) return [];
  return out.split('\x1e').map((c) => c.trim()).filter(Boolean).map((c) => {
    const [sha, subject, body] = c.split('\x1f');
    return { sha, subject: subject || '', body: body || '' };
  });
}

// Renames recorded in history: Map old -> {to, sha}, chains followed.
// Only the last RENAME_DEPTH commits are searched: filtering by rename over
// the whole history takes seconds on a large repo.
const RENAME_DEPTH = 300;
export function renames(root, since) {
  const args = ['log', '--diff-filter=R', '-M', '--name-status', '--format=@%h'];
  const ids = (git(root, ['rev-list', `--max-count=${RENAME_DEPTH + 1}`, 'HEAD']) || '').split('\n').filter(Boolean);
  if (ids.length > RENAME_DEPTH) args.push(`${ids[ids.length - 1]}..HEAD`);
  if (since) args.push(`--since=${since}`);
  const out = git(root, args) || '';
  const map = new Map();
  let sha = '';
  // git log lists newest first; apply oldest first so chains resolve.
  const entries = [];
  for (const line of out.split('\n')) {
    if (line.startsWith('@')) sha = line.slice(1);
    else if (/^R\d*\t/.test(line)) {
      const [, from, to] = line.split('\t');
      entries.push({ from, to, sha });
    }
  }
  for (const e of entries.reverse()) {
    for (const [k, v] of map) if (v.to === e.from) map.set(k, { to: e.to, sha: e.sha });
    map.set(e.from, { to: e.to, sha: e.sha });
  }
  // Staged or unstaged renames in the working tree.
  const st = git(root, ['status', '--porcelain=v1', '-M']) || '';
  for (const line of st.split('\n')) {
    const m = line.match(/^R. (.+) -> (.+)$/);
    if (m) map.set(m[1], { to: m[2], sha: 'working tree' });
  }
  return map;
}

export function trackedAndUntracked(root) {
  const t = (git(root, ['ls-files']) || '').split('\n').filter(Boolean);
  const u = (git(root, ['ls-files', '--others', '--exclude-standard']) || '').split('\n').filter(Boolean);
  return [...new Set([...t, ...u])];
}

const GREP_EXCLUDE = ['--', '.', ':(exclude).claude/nsit', ':(exclude).claude/rules', ':(glob,exclude)**/CLAUDE.md', ':(glob,exclude)**/CLAUDE.local.md', ':(exclude).worklog'];

// Several words in one search: Map word -> hit lines ("file:line:text").
export function grepWords(root, words) {
  const list = [...new Set(words)].filter((w) => /^[\w$]+$/.test(w));
  const map = new Map(list.map((w) => [w, []]));
  if (!list.length) return map;
  const out = git(root, ['grep', '-n', '-w', '-I', '--untracked', ...list.flatMap((w) => ['-e', w]), ...GREP_EXCLUDE]);
  if (out == null) return null; // failed or timed out: callers search one by one
  const res = list.map((w) => [w, new RegExp(`(^|[^\\w$])${w.replace(/\$/g, '\\$')}($|[^\\w$])`)]);
  for (const line of out.split('\n')) {
    if (!line) continue;
    const text = line.split(':').slice(2).join(':');
    for (const [w, re] of res) if (re.test(text)) map.get(w).push(line);
  }
  return map;
}

export function grepWord(root, word) {
  // Exclude nsit's own files and instruction files, which name the word too.
  const out = git(root, ['grep', '-n', '-w', '-I', '--untracked', '-e', word, '--', '.', ':(exclude).claude/nsit', ':(exclude).claude/rules', ':(glob,exclude)**/CLAUDE.md', ':(glob,exclude)**/CLAUDE.local.md', ':(exclude).worklog']);
  return out ? out.split('\n').filter(Boolean) : [];
}
