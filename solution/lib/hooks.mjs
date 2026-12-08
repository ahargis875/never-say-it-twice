// Hook handlers. Every handler is wrapped so that any internal error exits 0
// with no output: a broken hook must never break the person's session.

import { projectRoot } from './paths.mjs';
import { load, activeRules } from './store.mjs';
import { detectCues } from './cues.mjs';
import { readState, writeState, logError, sessionOf, recordInjection } from './state.mjs';
import { matchesTask, matchesMentionedPath, ruleMatchesCommand } from './scope.mjs';
import { fit, TURN_BUDGET_TOKENS } from './deliver.mjs';
import { scrub } from './scrub.mjs';
import { estimateTokens } from './state.mjs';
import { runMaintenance, reportLines } from './maintain.mjs';
import { signature, isFixFor, lessonDraft, lessonMatches, hiddenFailure, sequenceOutcomes, PAIR_WINDOW, isNarrowing } from './failures.mjs';
import { WRITES } from './enforce.mjs';
import { recordRule } from './record.mjs';
import { save } from './store.mjs';
import { judge, isCorrection, correctedRule, recordBreak, ruleCitation, BLOCK_AFTER, isOverride, overriddenRule } from './enforce.mjs';

// Commands after which rules may have ended or their code moved.
const STATE_CHANGING = /(^|[;&|]\s*|\s)(git\s+(merge|pull|checkout|switch|rebase|tag|commit|reset|mv|rm|cherry-pick|revert|am|stash)|mv|rm|rmdir)\b/;
const WATCHED_FILES = /(^|\/)(package\.json|Makefile|makefile|pyproject\.toml|Cargo\.toml|VERSION|CLAUDE\.md)$/;

function maintenanceText(root, sess, CLI) {
  const rep = runMaintenance(root);
  sess.flagged = sess.flagged || [];
  const seen = new Set(sess.flagged);
  const lines = reportLines(rep, seen, CLI);
  sess.flagged = [...seen].slice(-200);
  return lines;
}

const PENDING_TTL_MS = 30 * 60 * 1000;

async function cli() {
  return (await import('./cli.mjs')).CLI;
}

const ctx = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: scrub(text) } });

import { countSession, touch, rulesForFile, unusedRules } from './usage.mjs';

const scoped = (rules) => rules.filter((r) => !r.scope?.global);

// Show rules not yet shown in this session; record what was shown.
function deliver(state, input, event, header, candidates, budget = TURN_BUDGET_TOKENS) {
  const sess = sessionOf(state, input.session_id);
  const fresh = candidates.filter((r) => !sess.shown.includes(r.id));
  const { text, shown } = fit(header, fresh, budget);
  if (!text) return '';
  sess.shown.push(...shown);
  touch(state, shown);
  recordInjection(sess, event, text);
  return text;
}

export async function sessionStart(input, root) {
  const CLI = await cli();
  const rules = activeRules(load(root));
  const global = rules.filter((r) => r.scope?.global).length;
  const state = readState(root);
  const source = input.source || 'startup';
  const sess = sessionOf(state, input.session_id);
  state.pending = null;
  if (source === 'startup' || source === 'clear') countSession(state);
  const maint = maintenanceText(root, sess, CLI);
  // Rules that have not applied for a long time: ask once per session.
  for (const u of (source === 'startup' || source === 'clear' ? unusedRules(activeRules(load(root)), state) : []).slice(0, 3)) {
    maint.push(`${u.rule.id} ("${u.rule.text}") has not applied in ${u.sessions} sessions over ${u.days} days. Ask the person whether it still matters; if not, \`${CLI} end ${u.rule.id} --reason "no longer applies"\`.`);
  }
  const rulesNow = maint.length ? activeRules(load(root)) : rules;
  const lines = [
    rulesNow.length
      ? `nsit: this project keeps ${rulesNow.length} recorded rule(s) in .claude/nsit/rules.md (${rulesNow.filter((r) => r.scope?.global).length} global, already in CLAUDE.md; ${rulesNow.filter((r) => !r.scope?.global).length} scoped, shown only where they apply).`
      : 'nsit: no project rules recorded yet (.claude/nsit/rules.md).',
    `When the person states a lasting decision, constraint or preference, record it before continuing: invoke the nsit:remember skill, then run \`${CLI} add\` with a JSON object on stdin. List: \`${CLI} list\`; details: \`${CLI} show <id>\`.`,
  ];
  if (maint.length) lines.push('Since last time:', ...maint.map((l) => `- ${l}`));
  // Command lessons up front, so the first attempt is already the right one.
  const lessons = rulesNow.filter((r) => r.kind === 'lesson' && r.scope?.commands?.length);
  if (lessons.length) {
    const { text: lt, shown } = fit('Command lessons from earlier sessions (nsit) — use these from the first try:', lessons, 160);
    if (lt) { touch(state, shown); lines.push(lt); sess.shown = [...new Set([...(source === 'startup' || source === 'clear' ? [] : sess.shown), ...shown])]; }
  }
  // After compaction or resume, scoped rules shown earlier may have been
  // summarised away: send them again.
  if ((source === 'compact' || source === 'resume') && sess.shown.length) {
    const again = scoped(rulesNow).filter((r) => sess.shown.includes(r.id));
    const { text } = fit('Scoped project rules already given in this session (still apply):', again);
    if (text) lines.push(text);
  } else if ((source === 'startup' || source === 'clear') && !lessons.length) {
    sess.shown = [];
  }
  const text = lines.join('\n');
  recordInjection(sess, 'SessionStart', text);
  writeState(root, state);
  return ctx('SessionStart', text);
}

export async function userPromptSubmit(input, root) {
  const prompt = String(input.prompt || '');
  const cues = detectCues(prompt);
  const state = readState(root);
  const parts = [];
  if (cues.isDecision) {
    const CLI = await cli();
    state.pending = { at: Date.now(), strong: cues.isStrong, cues: cues.strong.length ? cues.strong : cues.weak, prompt_id: input.prompt_id || null, session_id: input.session_id || null };
    parts.push(`nsit: this message may state a lasting project rule (cues: ${state.pending.cues.join(', ')}).`);
    parts.push(`If it does, record it first: invoke the nsit:remember skill, then run \`${CLI} add\` with {text, why, quote, said_by, scope, until, instead}. If it is only a one-off instruction for this task, just do the task: you need not run anything or mention nsit (\`${CLI} skip\` clears this note, but never run it when the person asked you not to run commands). Never let this note replace your answer.`);
    if (cues.attribution) parts.push(`The remark credits "${cues.attribution}": use said_by "${cues.attribution}".`);
    if (cues.shortLived.length) parts.push(`It sounds short-lived (${cues.shortLived.map((s) => `"${s.cue}": ${s.hint}`).join('; ')}): give it an end condition ("until") rather than making it permanent.`);
  }
  // "Run it anyway, just this once": the person grants one exception.
  let overridden = null;
  if (isOverride(prompt)) {
    overridden = overriddenRule(prompt, activeRules(load(root)), root);
    if (overridden) {
      state.allow = { ...(state.allow || {}), [overridden.id]: 'once' };
      parts.push(`nsit: the person explicitly asked for an exception to ${ruleCitation(overridden)}. One attempt is allowed; the rule still stands afterwards.`);
    }
  }
  // "I told you…": the person is correcting a broken rule. Count it.
  if (!overridden && isCorrection(prompt)) {
    const ledger = load(root);
    const r = correctedRule(prompt, activeRules(ledger).filter((x) => x.kind !== 'lesson'));
    if (r) {
      const { escalated } = recordBreak(r, `corrected by the person: "${prompt.slice(0, 100)}"`);
      save(root, ledger);
      parts.push(`nsit: this looks like a correction about ${ruleCitation(r)}. Counted as broken ${r.broken}×${escalated || r.enforce.level === 'block' ? '; nsit now blocks attempts to break it' : `; at ${BLOCK_AFTER} it will be blocked`}. Follow it from here on.`);
    }
  }
  const cueText = parts.join(' ');
  if (cueText) recordInjection(sessionOf(state, input.session_id), 'UserPromptSubmit', cueText);
  // Task-scoped rules whose keywords appear in the prompt, and path-scoped
  // rules for folders the prompt names (before any file is opened).
  const candidates = scoped(activeRules(load(root))).filter((r) => matchesTask(r, prompt) || matchesMentionedPath(r, prompt));
  const ruleText = deliver(state, input, 'UserPromptSubmit', 'Project rules for this task (nsit):', candidates, TURN_BUDGET_TOKENS - estimateTokens(cueText));
  writeState(root, state);
  const text = [ruleText, cueText].filter(Boolean).join('\n\n');
  return text ? ctx('UserPromptSubmit', text) : null;
}

const cmd0 = (tool, ti) => (tool === 'Bash' ? String(ti.command || '') : '');

export async function preToolUse(input, root) {
  const tool = input.tool_name;
  const toolInput = input.tool_input || {};
  const ledger = load(root);
  const active = activeRules(ledger);
  const state = readState(root);
  const sess = sessionOf(state, input.session_id);
  const deny = (reason) => {
    recordInjection(sess, 'PreToolUse', reason);
    writeState(root, state);
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: scrub(reason) } };
  };
  // 1. Enforced rules (any scope): remind and count, or block once broken twice.
  state.allow = state.allow || {};
  const verdict = judge(active, root, tool, toolInput, { allow: state.allow });
  for (const id of verdict.consumed) delete state.allow[id];
  if (verdict.changed) save(root, ledger);
  if (verdict.deny) return deny(verdict.deny);
  const extra = verdict.context;
  // A scoped rule whose files are being edited applied, even if Claude Code
  // loaded it itself from .claude/rules.
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) touch(state, rulesForFile(scoped(active), root, toolInput.file_path || toolInput.notebook_path).map((r) => r.id));
  if (cmd0(tool, toolInput)) touch(state, scoped(active).filter((r) => ruleMatchesCommand(r, cmd0(tool, toolInput))).map((r) => r.id));
  // 2. Command lessons: deny once per session (always, once broken twice).
  const cmd = tool === 'Bash' ? String(toolInput.command || '') : '';
  const candidates = cmd ? scoped(active).filter((r) => ruleMatchesCommand(r, cmd)) : [];
  sess.denied = sess.denied || [];
  const lesson = candidates.find((r) => r.kind === 'lesson' && r.instead && (!sess.denied.includes(r.id) || (r.broken || 0) >= BLOCK_AFTER));
  if (lesson) {
    sess.denied.push(lesson.id);
    if (!sess.shown.includes(lesson.id)) sess.shown.push(lesson.id);
    return deny(`Project lesson ${lesson.id} (nsit, ${String(lesson.said_at).slice(0, 10)}): ${lesson.why}. Run ${lesson.instead} instead — it is what works in this project.`);
  }
  // 3. Command-scoped rules not yet shown this session.
  const text = candidates.length ? deliver(state, input, 'PreToolUse', 'Project rule for this command (nsit):', candidates) : '';
  if (extra.length) recordInjection(sess, 'PreToolUse', extra.join('\n'));
  writeState(root, state);
  const all = [...extra.map((l) => `nsit: ${l}`), text].filter(Boolean).join('\n');
  return all ? ctx('PreToolUse', all) : null;
}

export async function postToolUse(input, root) {
  const tool = input.tool_name;
  const cmd = input.tool_input?.command || '';
  const file = input.tool_input?.file_path || '';
  const relevant = (tool === 'Bash' && STATE_CHANGING.test(cmd)) || (/^(Edit|Write|MultiEdit)$/.test(tool) && WATCHED_FILES.test(file));
  const state = readState(root);
  const sess = sessionOf(state, input.session_id);
  const CLI = await cli();
  const lines = [];
  // A file changed: open failures may have been fixed in the code, so a
  // later success is no proof that the command itself was wrong.
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) || (tool === 'Bash' && WRITES.test(cmd))) {
    for (const f of sess.failures || []) if (!f.resolved) f.edited = true;
  }
  const seq = tool === 'Bash' && cmd ? sequenceOutcomes(cmd, input.tool_response, true) : null;
  if (seq) lines.push(...learnFromSequence(root, state, sess, seq, CLI, input.session_id));
  else if (tool === 'Bash' && cmd) {
    const hidden = hiddenFailure(cmd, input.tool_response);
    if (hidden) { const t = recordFailure(root, sess, cmd, hidden); if (t) lines.push(t.replace(/^nsit: /, '')); }
    else lines.push(...learnFromSuccess(root, state, sess, cmd, CLI, input.session_id));
  }
  if (relevant) lines.push(...maintenanceText(root, sess, CLI));
  if (!lines.length) { writeState(root, state); return null; }
  const text = ['nsit:', ...lines.map((l) => `- ${l}`)].join('\n');
  recordInjection(sess, 'PostToolUse', text);
  writeState(root, state);
  return ctx('PostToolUse', text);
}

// Several commands in one call: replay them in order, as if run one by one.
function learnFromSequence(root, state, sess, seq, CLI, sessionId) {
  const out = [];
  for (const s of seq) {
    if (s.failed) { const t = recordFailure(root, sess, s.cmd, s.out || 'non-zero exit'); if (t) out.push(t.replace(/^nsit: /, '')); }
    else out.push(...learnFromSuccess(root, state, sess, s.cmd, CLI, sessionId));
  }
  return out;
}

// A Bash command that worked: is it the fix for a recent failure?
function learnFromSuccess(root, state, sess, cmd, CLI, sessionId) {
  sess.bashSeq = (sess.bashSeq || 0) + 1;
  const open = (sess.failures || []).filter((f) => !f.resolved && sess.bashSeq - f.seq <= PAIR_WINDOW);
  const fixed = open.filter((f) => isFixFor(f, cmd)).reverse();
  const out = [];
  const seen = new Set();
  for (const fail of fixed) {
    fail.resolved = true;
    if (seen.has(fail.primary)) continue;
    seen.add(fail.primary);
    out.push(...lessonFor(root, state, fail, cmd, CLI, sessionId));
  }
  return out;
}

function lessonFor(root, state, fail, cmd, CLI, sessionId) {
  if (fail.transient) return []; // network, busy port, lock, timeout: retrying was the fix
  if (activeRules(load(root)).some((r) => lessonMatches(r, fail.primary))) return [];
  const draft = lessonDraft(fail, cmd);
  // Recorded without asking when the error is about the command, or when
  // nothing was edited between the failure and the working command (so the
  // command was the fix) and the error was not a test/code failure.
  if (fail.commandLevel || (!fail.edited && !fail.codeFailure && !isNarrowing(fail.primary, cmd))) {
    const res = recordRule(root, draft);
    state.pending = null;
    if (res.status === 'added') return [`Recorded lesson ${res.rule.id}: ${res.rule.text} — ${res.rule.why}. It will be shown before \`${fail.primary}\` is tried again. If it is wrong, \`${CLI} end ${res.rule.id} --reason "..."\`.`];
    return [];
  }
  state.pending = { at: Date.now(), strong: true, cues: ['failed command, then a working one'], session_id: sessionId || null };
  return [`\`${fail.primary}\` failed (${fail.errLine || 'non-zero exit'}) and \`${draft.instead.replace(/`/g, '')}\` then worked. If that will hold next time (it is about the command, not a code bug you just fixed), record a lesson: \`${CLI} add\` with ${JSON.stringify(draft)} (fix "why" if needed). Otherwise run \`${CLI} skip\`.`];
}

export async function postToolUseFailure(input, root) {
  if (input.tool_name !== 'Bash') return null;
  const cmd = input.tool_input?.command;
  if (!cmd || input.is_interrupt) return null;
  const state = readState(root);
  const sess = sessionOf(state, input.session_id);
  const seq = sequenceOutcomes(cmd, input.error, false);
  const CLI = seq ? await cli() : null;
  const text = seq ? learnFromSequence(root, state, sess, seq, CLI, input.session_id).map((l) => `- ${l}`).join('\n') : recordFailure(root, sess, cmd, input.error);
  writeState(root, state);
  return text ? ctx('PostToolUseFailure', seq ? `nsit:\n${text}` : text) : null;
}

function recordFailure(root, sess, cmd, error) {
  sess.bashSeq = (sess.bashSeq || 0) + 1;
  const sig = signature(cmd, error);
  sess.failures = [...(sess.failures || []), { ...sig, seq: sess.bashSeq, at: new Date().toISOString() }].slice(-10);
  // Run despite a lesson and failed the same way: that lesson was broken.
  const ledger = load(root);
  const lesson = ledger.rules.find((r) => r.status === 'active' && lessonMatches(r, sig.primary));
  let text = '';
  if (lesson) {
    lesson.broken = (lesson.broken || 0) + 1;
    lesson.history = [...(lesson.history || []), { at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), event: 'broken', note: `ran ${sig.primary} again: ${sig.errLine}` }];
    save(root, ledger);
    text = `nsit: this is the failure lesson ${lesson.id} warns about. ${lesson.instead ? `Run ${lesson.instead} instead.` : lesson.text}`;
    recordInjection(sess, 'PostToolUseFailure', text);
  }
  return text;
}

export async function subagentStart(input, root) {
  // Subagents load CLAUDE.md themselves; give them the scoped rules this
  // session has been following.
  const state = readState(root);
  const sess = sessionOf(state, input.session_id);
  const rules = scoped(activeRules(load(root))).filter((r) => sess.shown.includes(r.id));
  const { text } = fit('Project rules the main session is following (nsit); they apply to your work too:', rules);
  if (!text) return null;
  recordInjection(sess, 'SubagentStart', text);
  writeState(root, state);
  return ctx('SubagentStart', text);
}

export async function stop(input, root) {
  const state = readState(root);
  const p = state.pending;
  if (!p) return null;
  const sameSession = !p.session_id || !input.session_id || p.session_id === input.session_id;
  const fresh = Date.now() - (p.at || 0) < PENDING_TTL_MS;
  state.pending = null;
  writeState(root, state);
  if (!sameSession || !fresh || !p.strong || input.stop_hook_active) return null;
  const CLI = await cli();
  return {
    decision: 'block',
    reason: `nsit: the person's last message looked like a lasting project rule (cues: ${p.cues.join(', ')}) but nothing was recorded. Record it now with the nsit:remember skill and \`${CLI} add\`, If it is not a lasting rule, just finish your reply: you need not run anything or mention nsit. Answer what the person asked either way.`,
  };
}

const HANDLERS = {
  SessionStart: sessionStart,
  UserPromptSubmit: userPromptSubmit,
  PreToolUse: preToolUse,
  PostToolUse: postToolUse,
  PostToolUseFailure: postToolUseFailure,
  SubagentStart: subagentStart,
  Stop: stop,
};

export async function handle(event, input) {
  const fn = HANDLERS[event];
  if (!fn) return null;
  const root = projectRoot({ cwd: input.cwd || process.cwd(), fromHook: true });
  try {
    return await fn(input, root);
  } catch (err) {
    logError(root, event, err);
    return null;
  }
}

export async function runHook(event, io) {
  try {
    let input = {};
    try { input = JSON.parse(io.stdin() || '{}') || {}; } catch { input = {}; }
    if (typeof input !== 'object' || Array.isArray(input)) input = {};
    const out = await handle(event, input);
    if (out) io.out(JSON.stringify(out));
  } catch { /* swallow: exit 0, no output */ }
  return 0;
}
