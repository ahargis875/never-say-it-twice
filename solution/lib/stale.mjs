// "Stale because the code moved": anchors are the paths, scripts, make
// targets and identifiers a rule (or a CLAUDE.md line) names. Each is checked
// against the working tree; renames are followed; identifiers and scripts
// carry a fingerprint of the code they point at, so a rule whose code changed
// underneath it is flagged even when the name still exists.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { renames, trackedAndUntracked, grepWord, grepWords } from './git.mjs';

const TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'node', 'deno', 'git', 'make', 'python', 'python3', 'pip', 'uv', 'poetry', 'go', 'cargo', 'docker', 'kubectl', 'bash', 'sh', 'zsh', 'true', 'false', 'null', 'undefined', 'main', 'master', 'README', 'TODO', 'JSON', 'YAML', 'HTML', 'CSS', 'API', 'URL', 'UTC', 'ESLint', 'TypeScript', 'JavaScript', 'GitHub', 'CLAUDE']);
const PM_BUILTINS = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'exec', 'dlx', 'x', 'init', 'create', 'publish', 'pack', 'link', 'unlink', 'audit', 'outdated', 'list', 'ls', 'why', 'version', 'login', 'logout', 'config', 'cache', 'help', 'prune', 'dedupe', 'store', 'workspace', 'workspaces', 'import', 'patch', 'env', 'setup', 'root', 'bin', 'info', 'view', 'search', 'whoami', 'fund', 'doctor', 'rebuild', 'set', 'get']);
const SCRIPT_ALIASES = new Set(['test', 'start', 'stop', 'restart']);

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function pkgScripts(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  return pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;
}

export function makeTargets(root) {
  for (const f of ['Makefile', 'makefile', 'GNUmakefile']) {
    const p = path.join(root, f);
    if (fs.existsSync(p)) {
      const t = fs.readFileSync(p, 'utf8');
      return new Set([...t.matchAll(/^([A-Za-z0-9_.-]+)\s*:(?!=)/gm)].map((m) => m[1]));
    }
  }
  return null;
}

// Script/target references inside a command string, with their exact span.
export function commandRefs(text) {
  const refs = [];
  const re = /\b(npm|pnpm|yarn|bun)\s+(?:(run|run-script)\s+)?([A-Za-z0-9][\w:.-]*)/g;
  for (const m of String(text).matchAll(re)) {
    const [whole, pm, run, name] = m;
    const before = String(text).slice(Math.max(0, m.index - 12), m.index);
    if (/(-F|--filter|-C|--prefix|-w|--workspace)\s*\S*\s*$/.test(before)) continue;
    if (!run && PM_BUILTINS.has(name)) continue;
    if (!run && pm === 'npm' && !SCRIPT_ALIASES.has(name)) continue; // npm <x> without run is not a script
    refs.push({ kind: 'script', value: name, pm, span: whole, index: m.index });
  }
  for (const m of String(text).matchAll(/\bmake\s+([A-Za-z0-9][\w.-]*)/g)) {
    refs.push({ kind: 'make', value: m[1], span: m[0], index: m.index });
  }
  return refs;
}

const isUrl = (s) => /^[a-z]+:\/\//i.test(s);
// A bare name with a dot is a file only with a common file extension:
// `identifier.id`, `block.phis` and `console.log` are code, not files.
const FILE_EXT = /\.(m?[jt]sx?|c[jt]s|json5?|jsonc|md|mdx|ya?ml|toml|ini|cfg|conf|env|lock|txt|csv|sql|xml|html?|css|s[ac]ss|less|vue|svelte|py|pyi|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|gradle|properties|dart|lua|ex|exs|erl|scala|clj|tf|tfvars|proto|graphql|gql|ipynb|dockerfile|mk|bazel|bzl|nix|plist|pem|cjs|mjs)$/i;
const looksPath = (s) => !isUrl(s) && !/\s/.test(s) && !/^\/[\w-]+$/.test(s) // `/compiler-verify` is a slash command
  && (/\//.test(s) || (/^[\w.-]+\.[a-z][a-z0-9]{0,9}$/i.test(s) && FILE_EXT.test(s))) && !/^[.\d]+$/.test(s) && !/^@[\w-]+\/[\w-]+$/.test(s);
const looksIdent = (s) => /^[A-Za-z_$][\w$]{2,}(\(\))?$/.test(s) && !TOOLS.has(s.replace(/\(\)$/, '')) && (/\(\)$/.test(s) || /[a-z][A-Z]/.test(s) || /_/.test(s));

// Anchors named in free text. Bare (unbackticked) text contributes only
// script commands and slash-paths with an extension.
export function anchorsInText(text, { bare = true } = {}) {
  const out = [];
  const seen = new Set();
  const push = (a) => { const k = `${a.kind}:${a.value}`; if (!seen.has(k)) { seen.add(k); out.push(a); } };
  const s = String(text || '');
  for (const m of s.matchAll(/`([^`\n]+)`/g)) {
    const tok = m[1].trim();
    if (/[*?{]/.test(tok) && !/\s/.test(tok)) {
      const head = tok.split(/[*?{[]/)[0].replace(/\/$/, '');
      if (head && head.includes('/') || (head && !/\./.test(head))) push({ kind: 'dir', value: head.replace(/^\.\//, '') });
      continue;
    }
    if (/\s/.test(tok)) {
      for (const r of commandRefs(tok)) push({ kind: r.kind, value: r.value });
      const p = tok.split(/\s+/).find((w) => looksPath(w) && /\//.test(w));
      if (p) push({ kind: 'path', value: p.replace(/^\.\//, '') });
      continue;
    }
    if (looksPath(tok)) push({ kind: tok.endsWith('/') ? 'dir' : 'path', value: tok.replace(/^\.\//, '').replace(/\/$/, '') });
    else if (looksIdent(tok)) push({ kind: 'ident', value: tok.replace(/\(\)$/, '') });
  }
  if (bare) {
    const noTicks = s.replace(/`[^`\n]*`/g, ' ');
    for (const r of commandRefs(noTicks)) push({ kind: r.kind, value: r.value });
    for (const m of noTicks.matchAll(/(?:^|\s)((?:\.\/)?[\w@-]+(?:\/[\w@.-]+)+\.[a-z][a-z0-9]{0,4})(?=$|[\s,;:)])/gi)) push({ kind: 'path', value: m[1].replace(/^\.\//, '') });
  }
  return out;
}

export function ruleAnchors(rule) {
  const out = anchorsInText(`${rule.text}\n${rule.instead || ''}`);
  for (const g of rule.scope?.paths || []) {
    const head = String(g).replace(/^\.\//, '').split(/[*?{[]/)[0].replace(/\/$/, '');
    if (head && !out.some((a) => a.value === head)) out.push({ kind: /\.[a-z0-9]{1,5}$/i.test(head) && !/[*?{]/.test(g) ? 'path' : 'dir', value: head, fromScope: true });
  }
  return out;
}

// Fingerprint of the code an identifier names: its definition block.
export function identFingerprint(root, ident, known) {
  const hits = known || grepWord(root, ident);
  if (!hits.length) return { found: false };
  const def = new RegExp(`(?:\\b(?:function|class|def|const|let|var|func|fn|type|interface|struct|enum|trait)\\s+\\*?${ident}\\b)|(?:\\b${ident}\\s*[:=]\\s*(?:async\\s*)?(?:function|\\(|[A-Za-z_$]+\\s*=>))`);
  const hit = hits.find((h) => def.test(h.split(':').slice(2).join(':')));
  if (!hit) return { found: true };
  const [file, lineNo] = hit.split(':');
  let lines;
  try { lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n'); } catch { return { found: true }; }
  const start = Number(lineNo) - 1;
  const indent = (l) => l.match(/^\s*/)[0].length;
  const base = indent(lines[start] || '');
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length && block.length < 80; i++) {
    const l = lines[i];
    if (l.trim() === '' || indent(l) > base) { block.push(l); continue; }
    if (/^\s*[)\]}]+[;,]?\s*$/.test(l)) block.push(l);
    break;
  }
  return { found: true, fp: sha(block.map((l) => l.trim()).filter(Boolean).join('\n')), where: `${file}:${lineNo}` };
}

// Search all identifiers at once before checking them one by one.
export function prefetchIdents(root, anchors, ctx) {
  const words = anchors.filter((a) => a.kind === 'ident').map((a) => a.value);
  if (!words.length) return;
  const m = grepWords(root, words);
  if (m) ctx.grep = new Map([...(ctx.grep || []), ...m]);
}

// Current fingerprint for an anchor (for scripts: the script's command).
export function fingerprint(root, a) {
  if (a.kind === 'ident') return identFingerprint(root, a.value).fp;
  if (a.kind === 'script') { const s = pkgScripts(root); return s && s[a.value] != null ? sha(String(s[a.value])) : undefined; }
  return undefined;
}

// Did the anchor exist when the rule was recorded? A name that never existed
// (an API like `console.log`, an import path, a folder still to be made) is
// not code the rule depends on, so it is never reported as gone.
export function anchorExists(root, a) {
  switch (a.kind) {
    case 'path': case 'dir': return fs.existsSync(path.join(root, a.value));
    case 'script': { const s = pkgScripts(root); return !s || s[a.value] != null; }
    case 'make': { const t = makeTargets(root); return !t || t.has(a.value); }
    case 'ident': return identFingerprint(root, a.value).found;
    default: return true;
  }
}

export function withFingerprints(root, anchors) {
  return anchors.map((a) => {
    const fp = fingerprint(root, a);
    const out = fp ? { ...a, fp } : { ...a };
    if (!anchorExists(root, a)) out.absent = true;
    return out;
  });
}

function renameFor(root, value, kind, ctx) {
  // git reports renames with repo-wide paths from any folder: one scan per run.
  const map = ctx.renames || (ctx.renames = renames(root, ctx.since));
  if (map.has(value)) return { to: map.get(value).to, sha: map.get(value).sha };
  if (kind === 'dir') {
    const moved = [...map.entries()].filter(([from]) => from.startsWith(`${value}/`));
    if (moved.length) {
      const [from, { to, sha: s }] = moved[0];
      const rest = from.slice(value.length);
      if (to.endsWith(rest)) return { to: to.slice(0, to.length - rest.length), sha: s };
    }
  }
  // Working-tree move without git history: a unique file with the same name
  // elsewhere, or the same stem next to it.
  if (kind === 'path') {
    ctx.filesBy = ctx.filesBy || new Map();
    if (!ctx.filesBy.has(root)) ctx.filesBy.set(root, trackedAndUntracked(root).filter((f) => fs.existsSync(path.join(root, f))));
    const files = ctx.filesBy.get(root);
    const base = path.posix.basename(value);
    const dir = path.posix.dirname(value);
    const stem = base.replace(/\.[^.]+$/, '');
    let c = files.filter((f) => path.posix.basename(f) === base);
    if (c.length !== 1) c = files.filter((f) => path.posix.dirname(f) === dir && path.posix.basename(f).replace(/\.[^.]+$/, '') === stem);
    if (c.length === 1) return { to: c[0], sha: 'working tree', guessed: true };
  }
  return null;
}

function existsAsSuffix(root, value, ctx) {
  ctx.filesBy = ctx.filesBy || new Map();
  if (!ctx.filesBy.has(root)) ctx.filesBy.set(root, trackedAndUntracked(root).filter((f) => fs.existsSync(path.join(root, f))));
  const v = value.replace(/^\.?\//, '').replace(/\/$/, '');
  if (!v.includes('/') && !/\.[a-z0-9]+$/i.test(v)) return false; // a lone word says too little
  return ctx.filesBy.get(root).some((f) => f === v || f.endsWith(`/${v}`) || f.startsWith(`${v}/`) || f.includes(`/${v}/`));
}

function scriptCandidate(name, scripts) {
  const names = Object.keys(scripts);
  let c = names.filter((n) => n.startsWith(`${name}:`));
  if (c.length !== 1) c = names.filter((n) => n.split(/[:._-]/).includes(name));
  return c.length === 1 ? c[0] : null;
}

// Check one anchor. Returns null if fine, else
// { problem: 'renamed'|'missing'|'changed', to?, sha?, detail }.
export function checkAnchor(root, a, ctx = {}) {
  switch (a.kind) {
    case 'path':
    case 'dir': {
      if (fs.existsSync(path.join(root, a.value))) return null;
      const r = renameFor(root, a.value, a.kind, ctx);
      if (r) return { problem: 'renamed', to: r.to, sha: r.sha, guessed: !!r.guessed, detail: `\`${a.value}\` moved to \`${r.to}\`${r.sha && r.sha !== 'working tree' ? ` (${r.sha})` : ''}` };
      // Written relative to some sub-package (`src/HIR` meaning
      // compiler/packages/x/src/HIR): it exists if a tracked path ends with it.
      if (existsAsSuffix(root, a.value, ctx)) return null;
      return { problem: 'missing', detail: `\`${a.value}\` no longer exists` };
    }
    case 'script': {
      const scripts = pkgScripts(root);
      if (!scripts) return null; // nothing to check against
      if (scripts[a.value] != null) {
        if (a.fp && fingerprint(root, a) !== a.fp) return { problem: 'changed', detail: `script \`${a.value}\` now runs \`${scripts[a.value]}\`` };
        return null;
      }
      const to = scriptCandidate(a.value, scripts);
      if (to) return { problem: 'renamed', to, detail: `package.json has no \`${a.value}\` script; \`${to}\` looks like its replacement` };
      return { problem: 'missing', detail: `package.json has no \`${a.value}\` script` };
    }
    case 'make': {
      const t = makeTargets(root);
      if (!t || t.has(a.value)) return null;
      return { problem: 'missing', detail: `Makefile has no \`${a.value}\` target` };
    }
    case 'ident': {
      ctx.idents = ctx.idents || new Map();
      const key = `${root}\0${a.value}`;
      if (!ctx.idents.has(key)) ctx.idents.set(key, identFingerprint(root, a.value, ctx.grep?.get(a.value)));
      const f = ctx.idents.get(key);
      if (!f.found) return { problem: 'missing', detail: `\`${a.value}\` is no longer in the code` };
      if (a.fp && f.fp && f.fp !== a.fp) return { problem: 'changed', detail: `the code of \`${a.value}\` (${f.where}) changed since the rule was recorded` };
      return null;
    }
    default:
      return null;
  }
}

// Replace a script reference inside a command span, keeping the package
// manager: npm test -> npm run test:unit, pnpm test -> pnpm test:unit.
export function rewriteScriptRefs(text, from, to) {
  return String(text).replace(/\b(npm|pnpm|yarn|bun)\s+(?:(run|run-script)\s+)?([A-Za-z0-9][\w:.-]*)/g, (m, pm, run, name) => {
    if (name !== from) return m;
    const needsRun = pm === 'npm' && !SCRIPT_ALIASES.has(to);
    return `${pm} ${run || needsRun ? 'run ' : ''}${to}`;
  });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function rewritePath(text, from, to) {
  return String(text).replace(new RegExp(`(^|[^\\w./-])(\\./)?${escapeRe(from)}(?=$|[^\\w.-]|/)`, 'g'), (m, pre, dot) => `${pre}${dot || ''}${to}`);
}

export function applyFix(text, anchor, issue) {
  if (anchor.kind === 'script') return rewriteScriptRefs(text, anchor.value, issue.to);
  return rewritePath(text, anchor.value, issue.to);
}
