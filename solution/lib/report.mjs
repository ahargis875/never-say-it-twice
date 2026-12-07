// `nsit why` (one rule's story) and `nsit report` (one self-contained HTML
// page: rules by scope, lessons, what ended and why, breaks and blocks,
// tokens injected). Both read only the ledger and the scratch state.

import { load, describeScope, describeUntil, displayTime, saidByLine, findRule } from './store.mjs';
import { readState } from './state.mjs';
import { scrub } from './scrub.mjs';

const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

// A rule by id, or the best match for some words.
export function pickRule(ledger, query) {
  const byId = findRule(ledger, query);
  if (byId) return byId;
  const q = words(query);
  let best = null;
  for (const r of ledger.rules) {
    const w = words(`${r.text} ${r.why} ${r.instead || ''}`);
    let n = 0;
    for (const x of q) if (w.has(x)) n++;
    if (n && (!best || n > best.n || (n === best.n && r.status === 'active' && best.r.status !== 'active'))) best = { r, n };
  }
  return best?.r || null;
}

export function whyText(ledger, r) {
  const out = [];
  out.push(`${r.id} — ${r.text}${r.status !== 'active' ? `  [${r.status}]` : ''}`);
  out.push(`Why: ${r.why}`);
  out.push(`Who: ${saidByLine(r)}, ${displayTime(r.said_at)}`);
  out.push(`Source: ${r.source || 'conversation'}: "${r.quote}"`);
  out.push(`Applies to: ${describeScope(r.scope)}`);
  out.push(`Ends when: ${describeUntil(r.until)}`);
  if (r.instead) out.push(`Instead: ${r.instead}`);
  if (r.enforce) out.push(`Enforced: ${r.enforce.level}${r.enforce.commands?.length ? `; commands ${r.enforce.commands.join(', ')}` : ''}${r.enforce.paths?.length ? `; paths ${r.enforce.paths.join(', ')}` : ''}`);
  out.push(`Broken ${r.broken || 0}×, blocked ${r.blocked || 0}×, confirmed ${r.confirmed || 1}×`);
  const replaced = ledger.rules.filter((x) => x.superseded_by === r.id);
  if (replaced.length) out.push(`Replaced: ${replaced.map((x) => `${x.id} "${x.text}" (${x.said_by})`).join('; ')}`);
  if (r.superseded_by) out.push(`Replaced by: ${r.superseded_by}`);
  if (r.stale) out.push(`Needs a check: ${r.stale.issues.join('; ')}`);
  out.push('History:');
  for (const h of r.history || []) out.push(`  ${displayTime(h.at)}  ${h.event}${h.note ? ` — ${h.note}` : ''}`);
  return scrub(out.join('\n'));
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const code = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

function scopeKind(r) {
  if (r.scope?.global) return 'Global (in CLAUDE.md)';
  if (r.scope?.paths?.length) return 'Folders and files';
  if (r.scope?.tasks?.length) return 'Tasks';
  return 'Commands';
}

function card(r) {
  const tags = [r.kind, r.enforce ? `enforced: ${r.enforce.level}` : null, r.broken ? `broken ${r.broken}×` : null, r.blocked ? `blocked ${r.blocked}×` : null, r.confirmed > 1 ? `confirmed ${r.confirmed}×` : null, r.stale ? 'needs a check' : null].filter(Boolean);
  return `<article class="rule ${r.enforce?.level === 'block' ? 'block' : ''}">
  <h3><span class="id">${esc(r.id)}</span> ${code(r.text)}</h3>
  <p class="why">${code(r.why)}</p>
  <dl><dt>Who</dt><dd>${esc(saidByLine(r))}, ${esc(displayTime(r.said_at))}</dd>
  <dt>Quote</dt><dd>“${esc(r.quote)}”</dd>
  <dt>Applies to</dt><dd>${code(describeScope(r.scope))}</dd>
  <dt>Ends when</dt><dd>${code(describeUntil(r.until))}</dd>
  ${r.instead ? `<dt>Instead</dt><dd>${code(r.instead)}</dd>` : ''}</dl>
  <p class="tags">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>
</article>`;
}

export function reportHtml(root, { now = new Date() } = {}) {
  const ledger = load(root);
  const active = ledger.rules.filter((r) => r.status === 'active');
  const ended = ledger.rules.filter((r) => r.status !== 'active').sort((a, b) => String(b.ended_at).localeCompare(String(a.ended_at)));
  const state = readState(root);
  const sessions = Object.entries(state.sessions || {});
  const injections = sessions.flatMap(([, s]) => s.injected || []);
  const tokens = injections.reduce((n, e) => n + (e.tokens || 0), 0);
  const maxTurn = injections.reduce((n, e) => Math.max(n, e.tokens || 0), 0);
  const groups = new Map();
  for (const r of active.filter((x) => x.kind !== 'lesson')) groups.set(scopeKind(r), [...(groups.get(scopeKind(r)) || []), r]);
  const lessons = active.filter((r) => r.kind === 'lesson');
  const breaks = ledger.rules.reduce((n, r) => n + (r.broken || 0), 0);
  const blocks = ledger.rules.reduce((n, r) => n + (r.blocked || 0), 0);
  const stat = (n, l) => `<div class="stat"><b>${n}</b><span>${esc(l)}</span></div>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>nsit report</title>
<style>
:root{color-scheme:light dark;--bg:#fbfaf8;--fg:#1f1d1a;--mut:#6b665e;--line:#e4e0d8;--acc:#b4532a;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#191817;--fg:#ece9e4;--mut:#a39d93;--line:#34312d;--acc:#e08a5f;--card:#22201e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:40px 24px 80px}h1{font-size:28px;margin:0 0 4px}h2{font-size:18px;margin:36px 0 12px;border-bottom:1px solid var(--line);padding-bottom:6px}
.sub{color:var(--mut);margin:0 0 24px}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}.stat b{display:block;font-size:24px}.stat span{color:var(--mut);font-size:13px}
.rule{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:10px 0}.rule.block{border-left:4px solid var(--acc)}
.rule h3{font-size:15px;margin:0 0 4px}.id{color:var(--mut);font-weight:400;font-family:ui-monospace,monospace;font-size:13px;margin-right:6px}
.why{margin:0 0 8px;color:var(--mut)}dl{display:grid;grid-template-columns:100px 1fr;gap:2px 10px;margin:0;font-size:13.5px}dt{color:var(--mut)}dd{margin:0}
code{font-family:ui-monospace,monospace;font-size:.92em;background:color-mix(in srgb,var(--line) 60%,transparent);padding:1px 4px;border-radius:4px}
.tags span{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin:6px 6px 0 0;color:var(--mut)}
table{width:100%;border-collapse:collapse;font-size:13.5px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mut);font-weight:500}
</style></head><body><main>
<h1>Project rules</h1>
<p class="sub">Kept by nsit · ${esc(displayTime(now.toISOString().replace(/\.\d{3}Z$/, 'Z')))} · source of truth: <code>.claude/nsit/rules.md</code></p>
<div class="stats">${stat(active.length, 'active rules')}${stat(lessons.length, 'lessons from failures')}${stat(ended.length, 'ended or replaced')}${stat(breaks, 'breaks counted')}${stat(blocks, 'attempts blocked')}${stat(sessions.length ? `${tokens}` : '—', `tokens injected (${sessions.length} session${sessions.length === 1 ? '' : 's'}, max ${maxTurn}/turn)`)}</div>
${[...groups].map(([g, rs]) => `<h2>${esc(g)} · ${rs.length}</h2>${rs.map(card).join('')}`).join('')}
${lessons.length ? `<h2>Lessons from failed commands · ${lessons.length}</h2>${lessons.map(card).join('')}` : ''}
${ended.length ? `<h2>Ended and replaced · ${ended.length}</h2><table><tr><th>Rule</th><th>Status</th><th>When</th><th>Why it ended</th></tr>${ended.map((r) => `<tr><td><span class="id">${esc(r.id)}</span> ${code(r.text)}<br><small>${esc(saidByLine(r))}</small></td><td>${esc(r.status)}</td><td>${esc(displayTime(r.ended_at))}</td><td>${code(r.end_reason || '')}</td></tr>`).join('')}</table>` : ''}
${!active.length && !ended.length ? '<p>No rules recorded yet.</p>' : ''}
</main></body></html>
`;
  return scrub(html);
}
