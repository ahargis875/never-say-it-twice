// Hook handlers. Every handler is wrapped so that any internal error exits 0
// with no output: a broken hook must never break the person's session.

import { projectRoot } from './paths.mjs';
import { load, activeRules } from './store.mjs';
import { detectCues } from './cues.mjs';
import { readState, writeState, logError } from './state.mjs';
import { scrub } from './scrub.mjs';

const PENDING_TTL_MS = 30 * 60 * 1000;

async function cli() {
  return (await import('./cli.mjs')).CLI;
}

const ctx = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: scrub(text) } });

export async function sessionStart(input, root) {
  const CLI = await cli();
  const rules = activeRules(load(root));
  const global = rules.filter((r) => r.scope?.global).length;
  const scoped = rules.length - global;
  const state = readState(root);
  state.session = { id: input.session_id || null, started: new Date().toISOString(), source: input.source || 'startup', shown: [] };
  state.pending = null;
  writeState(root, state);
  const lines = [
    rules.length
      ? `nsit: this project keeps ${rules.length} recorded rule(s) in .claude/nsit/rules.md (${global} global, already in CLAUDE.md; ${scoped} scoped, shown only where they apply).`
      : 'nsit: no project rules recorded yet (.claude/nsit/rules.md).',
    `When the person states a lasting decision, constraint or preference, record it before continuing: invoke the nsit:remember skill, then run \`${CLI} add\` with a JSON object on stdin. List: \`${CLI} list\`; details: \`${CLI} show <id>\`.`,
  ];
  return ctx('SessionStart', lines.join('\n'));
}

export async function userPromptSubmit(input, root) {
  const cues = detectCues(input.prompt);
  if (!cues.isDecision) return null;
  const CLI = await cli();
  const state = readState(root);
  state.pending = { at: Date.now(), strong: cues.isStrong, cues: cues.strong.length ? cues.strong : cues.weak, prompt_id: input.prompt_id || null, session_id: input.session_id || null };
  writeState(root, state);
  const parts = [
    `nsit: this message may state a lasting project rule (cues: ${state.pending.cues.join(', ')}).`,
    `If it does, record it first: invoke the nsit:remember skill, then run \`${CLI} add\` with {text, why, quote, said_by, scope, until, instead}. If it is only a one-off instruction for this task, run \`${CLI} skip\`.`,
  ];
  if (cues.attribution) parts.push(`The remark credits "${cues.attribution}": use said_by "${cues.attribution}".`);
  if (cues.shortLived.length) parts.push(`It sounds short-lived (${cues.shortLived.map((s) => `"${s.cue}": ${s.hint}`).join('; ')}): give it an end condition ("until") rather than making it permanent.`);
  return ctx('UserPromptSubmit', parts.join(' '));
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
