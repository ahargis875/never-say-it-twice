// Where a rule applies: file globs, task keywords, command patterns.

import path from 'node:path';

const reCache = new Map();

// Glob → RegExp. Supports **, *, ?, {a,b}, character classes; a pattern
// without a slash matches at any depth ("*.ts"); a trailing slash or a bare
// directory name matches everything below it.
export function globToRegex(glob) {
  if (reCache.has(glob)) return reCache.get(glob);
  let g = String(glob).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (g.endsWith('/')) g += '**';
  const anyDepth = !g.includes('/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '/' && g.slice(i) === '/**') { re += '(?:/.*)?'; break; }
    if (c === '*') {
      if (g[i + 1] === '*') {
        const slash = g[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end === -1) { re += '\\{'; continue; }
      re += `(?:${g.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
      i = end;
    } else if (c === '[') {
      const end = g.indexOf(']', i);
      if (end === -1) { re += '\\['; continue; }
      re += g.slice(i, end + 1);
      i = end;
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  const out = new RegExp(`^${anyDepth ? '(?:.*/)?' : ''}${re}(?:/.*)?$`);
  reCache.set(glob, out);
  return out;
}

export function toRel(root, file) {
  if (!file) return '';
  const abs = path.isAbsolute(file) ? file : path.join(root, file);
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  return rel.startsWith('..') ? '' : rel;
}

export function matchesPath(rule, rel) {
  if (!rel) return false;
  return (rule.scope?.paths || []).some((g) => globToRegex(g).test(rel));
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Task keywords match whole words, allowing simple suffixes
// (checkout → checkouts, checkout's; deploy → deploying, deployed).
export function matchesTask(rule, prompt) {
  const text = String(prompt || '');
  if (!text) return false;
  return (rule.scope?.tasks || []).some((k) => {
    const kw = String(k).trim();
    if (!kw) return false;
    const body = kw.split(/\s+/).map(escape).join('\\s+');
    return new RegExp(`(^|[^\\w])${body}(s|es|ed|ing|'s)?(?=$|[^\\w])`, 'i').test(text);
  });
}

function commandRe(pattern) {
  try { return new RegExp(pattern); } catch { return new RegExp(escape(pattern)); }
}

// Command patterns are regexes tested against each simple command of a
// shell line (split on && || ; |), so "^npm install" also catches
// "cd web && npm install".
export function splitCommand(cmd) {
  return String(cmd || '').split(/&&|\|\||;|\||\n/).map((s) => s.trim().replace(/^(?:sudo|env(?:\s+\w+=\S+)*|\w+=\S+)\s+/, '')).filter(Boolean);
}

export function matchesCommand(patterns, cmd) {
  const parts = splitCommand(cmd);
  return (patterns || []).some((p) => {
    const re = commandRe(p);
    return re.test(String(cmd || '')) || parts.some((part) => re.test(part));
  });
}

export const ruleMatchesCommand = (rule, cmd) => matchesCommand(rule.scope?.commands, cmd);

// Path-like tokens mentioned in a prompt ("in api/", "src/pages/checkout",
// "api/users.ts"), relative to the repo root.
export function pathsInText(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s`'"(])((?:\.\/)?[\w@.-]+(?:\/[\w@.*-]*)+|[\w-]+\.[a-z]{1,5})(?=$|[\s`'",:;)!?])/gi)) {
    const p = m[1].replace(/^\.\//, '').replace(/\/$/, '');
    if (p && !/^https?:/i.test(p) && !p.includes('..')) out.add(p);
  }
  return [...out];
}

// Does a path-scoped rule apply to anything named in the prompt? A
// directory mention matches if the glob covers something inside it.
export function matchesMentionedPath(rule, text) {
  const mentions = pathsInText(text);
  if (!mentions.length) return false;
  return mentions.some((m) => (rule.scope?.paths || []).some((g) => {
    const re = globToRegex(g);
    if (re.test(m) || re.test(`${m}/x`)) return true;
    const head = g.replace(/\\/g, '/').replace(/^\.\//, '').split(/[*?{[]/)[0].replace(/\/$/, '');
    return head && (head === m || head.startsWith(`${m}/`) || m.startsWith(`${head}/`));
  }));
}
