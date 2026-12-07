// Rendered views, regenerated from the ledger on every change:
//  - CLAUDE.md managed block: global active rules, one line each.
//  - .claude/rules/nsit-<id>.md: path-scoped active rules (loaded by Claude
//    Code only when a matching file is touched).
// A rule appears in exactly one of them; task/command-only rules appear in
// neither and are delivered by hooks.

import fs from 'node:fs';
import path from 'node:path';
import { scrub } from './scrub.mjs';
import { claudeMdPath, rulesDir, writeFileAtomic } from './paths.mjs';
import { activeRules, describeUntil } from './store.mjs';

export const START = '<!-- nsit:start -->';
export const END = '<!-- nsit:end -->';
export const MAX_LINE = 160;
export const MAX_BLOCK_RULES = 25;

const date = (iso) => String(iso || '').slice(0, 10);

function clip(s, n) {
  return s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`;
}

export function ruleLine(r) {
  const who = `${r.said_by}, ${date(r.said_at)}`;
  const why = r.why ? ` — ${r.why}` : '';
  const until = r.until?.length ? ` (until ${describeUntil(r.until)})` : '';
  const tail = ` (${who}) [${r.id}]`;
  return `- ${clip(`${r.text}${why}${until}`, MAX_LINE - tail.length - 2)}${tail}`;
}

// Which global rules get a line when there are more than fit: enforced and
// often-confirmed ones first, then the newest. Order shown stays by time.
export function blockRules(rules) {
  const global = rules.filter((r) => r.status === 'active' && r.scope?.global);
  if (global.length <= MAX_BLOCK_RULES) return { shown: global, hidden: [] };
  const weight = (r) => (r.enforce?.level === 'block' ? 1000 : 0) + (r.broken || 0) * 100 + (r.confirmed || 1) * 10;
  const ranked = [...global].sort((x, y) => weight(y) - weight(x) || String(y.said_at).localeCompare(String(x.said_at)));
  const keep = new Set(ranked.slice(0, MAX_BLOCK_RULES - 1).map((r) => r.id));
  return { shown: global.filter((r) => keep.has(r.id)), hidden: global.filter((r) => !keep.has(r.id)) };
}

export function claudeBlock(rules) {
  const { shown, hidden } = blockRules(rules);
  if (!shown.length) return '';
  return [
    START,
    '## Project rules (kept by nsit)',
    'Why, who and when for each: `.claude/nsit/rules.md`.',
    ...shown.map(ruleLine),
    ...(hidden.length ? [`- ${hidden.length} more global rule(s) over the ${MAX_BLOCK_RULES}-line budget: ${hidden.map((r) => r.id).join(', ')} (\`nsit show <id>\`; \`nsit tidy\` to merge or scope them)`] : []),
    END,
  ].join('\n');
}

// Replace the managed block in CLAUDE.md text; never touch anything else.
export function applyBlock(text, block) {
  const src = String(text || '');
  const s = src.indexOf(START);
  const e = src.indexOf(END, s + 1);
  if (s !== -1 && e !== -1) {
    const before = src.slice(0, s);
    const after = src.slice(e + END.length);
    if (block) return before + block + after;
    const b = before.replace(/\n*$/, '');
    const a = after.replace(/^\n*/, '');
    if (!b) return a;
    if (!a) return `${b}\n`;
    return `${b}\n\n${a}`;
  }
  if (!block) return src;
  if (!src.trim()) return `${block}\n`;
  return `${src.replace(/\n*$/, '\n\n')}${block}\n`;
}

export function pathRuleFiles(rules) {
  const files = new Map();
  for (const r of rules) {
    if (r.status !== 'active' || r.scope?.global || !r.scope?.paths?.length) continue;
    const lines = [
      '---',
      'paths:',
      ...r.scope.paths.map((p) => `  - ${JSON.stringify(p)}`),
      '---',
      `# Project rule ${r.id} (kept by nsit)`,
      '',
      `${r.text}`,
      '',
      `- Why: ${r.why}`,
      `- Said by ${r.relayed_by ? `${r.said_by} (via ${r.relayed_by})` : r.said_by} on ${date(r.said_at)}`,
    ];
    if (r.instead) lines.push(`- Instead: ${r.instead}`);
    if (r.until?.length) lines.push(`- Ends when: ${describeUntil(r.until)}`);
    files.set(`nsit-${r.id}.md`, `${lines.join('\n')}\n`);
  }
  return files;
}

export function writeViews(root, ledger) {
  // Same order as the ledger file, whatever order rules were added in.
  const rules = [...activeRules(ledger)].sort((a, b) => String(a.said_at).localeCompare(String(b.said_at)) || a.id.localeCompare(b.id));
  // CLAUDE.md block.
  const cm = claudeMdPath(root);
  const before = fs.existsSync(cm) ? fs.readFileSync(cm, 'utf8') : '';
  const after = applyBlock(before, scrub(claudeBlock(rules)));
  if (after !== before) {
    if (!after.trim()) {
      if (fs.existsSync(cm)) fs.unlinkSync(cm);
    } else {
      writeFileAtomic(cm, after);
    }
  }
  // Path-scoped rule files.
  const dir = rulesDir(root);
  const want = pathRuleFiles(rules);
  const existing = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^nsit-.*\.md$/.test(f)) : [];
  for (const f of existing) if (!want.has(f)) fs.unlinkSync(path.join(dir, f));
  for (const [f, content] of want) {
    const p = path.join(dir, f);
    const clean = scrub(content);
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== clean) writeFileAtomic(p, clean);
  }
  const globalCount = rules.filter((r) => r.scope?.global).length;
  return {
    global: globalCount,
    pathFiles: want.size,
    overBudget: globalCount > MAX_BLOCK_RULES,
  };
}
