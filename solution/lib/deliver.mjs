// Which scoped rules to show now, worded compactly, within a token budget.

import { describeUntil } from './store.mjs';
import { estimateTokens } from './state.mjs';

export const TURN_BUDGET_TOKENS = 400;

export function deliveryLine(r) {
  const who = `${r.said_by}, ${String(r.said_at).slice(0, 10)}`;
  let s = `- ${r.text} — ${r.why} (${who}) [${r.id}]`;
  if (r.instead) s += ` Instead: ${r.instead}.`;
  if (r.until?.length) s += ` Until ${describeUntil(r.until)}.`;
  return s;
}

// Header + as many rule lines as fit; the rest are named by id only.
export function fit(header, rules, budget = TURN_BUDGET_TOKENS) {
  if (!rules.length) return { text: '', shown: [] };
  const lines = [header];
  const shown = [];
  let used = estimateTokens(header);
  for (const r of rules) {
    const line = deliveryLine(r);
    const t = estimateTokens(line) + 1;
    if (shown.length && used + t > budget) break;
    lines.push(line);
    shown.push(r.id);
    used += t;
  }
  const rest = rules.slice(shown.length);
  if (rest.length) lines.push(`(+${rest.length} more: ${rest.map((r) => r.id).join(', ')} — \`nsit show <id>\`)`);
  return { text: lines.join('\n'), shown };
}
