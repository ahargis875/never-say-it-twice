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

const scoped = (rules) => rules.filter((r) => !r.scope?.global);

// Show rules not yet shown in this session; record what was shown.
function deliver(state, input, event, header, candidates, budget = TURN_BUDGET_TOKENS) {
  const sess = sessionOf(state, input.session_id);
  const fresh = candidates.filter((r) => !sess.shown.includes(r.id));
  const { text, shown } = fit(header, fresh, budget);
  if (!text) return '';
  sess.shown.push(...shown);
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
  const maint = maintenanceText(root, sess, CLI);
  const rulesNow = maint.length ? activeRules(load(root)) : rules;
  const lines = [
    rulesNow.length
      ? `nsit: this project keeps ${rulesNow.length} recorded rule(s) in .claude/nsit/rules.md (${rulesNow.filter((r) => r.scope?.global).length} global, already in CLAUDE.md; ${rulesNow.filter((r) => !r.scope?.global).length} scoped, shown only where they apply).`
      : 'nsit: no project rules recorded yet (.claude/nsit/rules.md).',
    `When the person states a lasting decision, constraint or preference, record it before continuing: invoke the nsit:remember skill, then run \`${CLI} add\` with a JSON object on stdin. List: \`${CLI} list\`; details: \`${CLI} show <id>\`.`,
  ];
  if (maint.length) lines.push('Since last time:', ...maint.map((l) => `- ${l}`));
  // After compaction or resume, scoped rules shown earlier may have been
  // summarised away: send them again.
  if ((source === 'compact' || source === 'resume') && sess.shown.length) {
    const again = scoped(rulesNow).filter((r) => sess.shown.includes(r.id));
    const { text } = fit('Scoped project rules already given in this session (still apply):', again);
    if (text) lines.push(text);
  } else if (source === 'startup' || source === 'clear') {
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
    parts.push(`If it does, record it first: invoke the nsit:remember skill, then run \`${CLI} add\` with {text, why, quote, said_by, scope, until, instead}. If it is only a one-off instruction for this task, run \`${CLI} skip\`.`);
    if (cues.attribution) parts.push(`The remark credits "${cues.attribution}": use said_by "${cues.attribution}".`);
    if (cues.shortLived.length) parts.push(`It sounds short-lived (${cues.shortLived.map((s) => `"${s.cue}": ${s.hint}`).join('; ')}): give it an end condition ("until") rather than making it permanent.`);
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

export async function preToolUse(input, root) {
  if (input.tool_name !== 'Bash') return null;
  const cmd = input.tool_input?.command;
  if (!cmd) return null;
  const candidates = scoped(activeRules(load(root))).filter((r) => ruleMatchesCommand(r, cmd));
  if (!candidates.length) return null;
  const state = readState(root);
  const text = deliver(state, input, 'PreToolUse', 'Project rule for this command (nsit):', candidates);
  writeState(root, state);
  return text ? ctx('PreToolUse', text) : null;
}

export async function postToolUse(input, root) {
  const tool = input.tool_name;
  const cmd = input.tool_input?.command || '';
  const file = input.tool_input?.file_path || '';
  const relevant = (tool === 'Bash' && STATE_CHANGING.test(cmd)) || (/^(Edit|Write|MultiEdit)$/.test(tool) && WATCHED_FILES.test(file));
  if (!relevant) return null;
  const CLI = await cli();
  const state = readState(root);
  const sess = sessionOf(state, input.session_id);
  const lines = maintenanceText(root, sess, CLI);
  if (!lines.length) { writeState(root, state); return null; }
  const text = ['nsit:', ...lines.map((l) => `- ${l}`)].join('\n');
  recordInjection(sess, 'PostToolUse', text);
  writeState(root, state);
  return ctx('PostToolUse', text);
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
    reason: `nsit: the person's last message looked like a lasting project rule (cues: ${p.cues.join(', ')}) but nothing was recorded. Record it now with the nsit:remember skill and \`${CLI} add\`, or run \`${CLI} skip\` if it is not a lasting rule. Then finish your reply.`,
  };
}

const HANDLERS = {
  SessionStart: sessionStart,
  UserPromptSubmit: userPromptSubmit,
  PreToolUse: preToolUse,
  PostToolUse: postToolUse,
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
