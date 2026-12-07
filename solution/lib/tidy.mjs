// `nsit tidy`: find what makes the instructions longer or contradictory —
// duplicate or conflicting rules, CLAUDE.md lines that repeat or contradict
// a rule, lines in the root CLAUDE.md that only concern one folder, and a
// managed block over budget. It only reports, with the exact command for
// each fix; Claude applies them with the person's agreement.

import fs from 'node:fs';
import path from 'node:path';
import { load, activeRules } from './store.mjs';
import { compare, humanLines } from './similar.mjs';
import { anchorsInText } from './stale.mjs';
import { blockRules, MAX_BLOCK_RULES } from './render.mjs';

export function tidyReport(root) {
  const rules = activeRules(load(root));
  const pairs = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const res = compare(rules[i], rules[j]);
      if (res && res.relation !== 'related') pairs.push({ a: rules[i], b: rules[j], ...res });
    }
  }
  const lines = humanLines(root);
  const lineIssues = [];
  for (const h of lines) {
    for (const r of rules) {
      const res = compare(h, r);
      if (res && res.relation !== 'related') lineIssues.push({ line: h, rule: r, ...res });
    }
  }
  const misplaced = [];
  for (const h of lines.filter((l) => l.scope.global && l.file === 'CLAUDE.md')) {
    const locs = anchorsInText(h.text).filter((a) => a.kind === 'path' || a.kind === 'dir')
      .map((a) => a.value.replace(/^\.\//, '')).filter((v) => fs.existsSync(path.join(root, v)));
    if (!locs.length) continue;
    const tops = new Set(locs.map((v) => v.split('/')[0]));
    const top = [...tops][0];
    if (tops.size === 1 && locs.every((v) => v.includes('/') || fs.statSync(path.join(root, v)).isDirectory())) {
      misplaced.push({ line: h, folder: top });
    }
  }
  const { shown, hidden } = blockRules(rules);
  return { pairs, lineIssues, misplaced, budget: { global: shown.length + hidden.length, max: MAX_BLOCK_RULES, hidden } };
}

const q = (s) => `"${String(s).replace(/"/g, "'")}"`;

export function tidyLines(rep, CLI = 'nsit') {
  const out = [];
  for (const p of rep.pairs) {
    const [older, newer] = String(p.a.said_at) <= String(p.b.said_at) ? [p.a, p.b] : [p.b, p.a];
    if (p.relation === 'duplicate') out.push(`Duplicate: ${older.id} ${q(older.text)} and ${newer.id} ${q(newer.text)}. Merge: \`${CLI} merge ${older.id} ${newer.id}\` (keeps ${older.id}).`);
    else out.push(`Conflict (${p.why}): ${older.id} ${q(older.text)} (${older.said_by}) vs ${newer.id} ${q(newer.text)} (${newer.said_by}). Ask the person which holds, then \`${CLI} merge <keep> <drop>\`.`);
  }
  for (const l of rep.lineIssues) {
    out.push(`${l.line.file}:${l.line.line} ${l.relation === 'duplicate' ? 'repeats' : `contradicts (${l.why})`} ${l.rule.id} ${q(l.rule.text)}: ${q(l.line.text)}. Remove the line${l.relation === 'conflict' ? ' if the rule holds (ask the person)' : ''}: \`${CLI} drop-line ${l.line.file}:${l.line.line}\`.`);
  }
  for (const m of rep.misplaced) {
    out.push(`CLAUDE.md:${m.line.line} only concerns \`${m.folder}/\`: ${q(m.line.text)}. Move it into a scoped rule: \`${CLI} adopt CLAUDE.md:${m.line.line} --paths "${m.folder}/**"\`.`);
  }
  if (rep.budget.hidden.length) {
    out.push(`${rep.budget.global} global rules exceed the ${rep.budget.max}-line CLAUDE.md budget; ${rep.budget.hidden.map((r) => r.id).join(', ')} are not shown there. Merge duplicates or give rules a narrower scope.`);
  }
  return out;
}
