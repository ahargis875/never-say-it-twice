// Per-project scratch state outside the repo (see paths.stateDir). Scrubbed
// like everything else. Never loaded as instructions.

import fs from 'node:fs';
import path from 'node:path';
import { stateDir, writeFileAtomic } from './paths.mjs';
import { scrub, scrubDeep } from './scrub.mjs';

const file = (root) => path.join(stateDir(root), 'state.json');

export function readState(root) {
  try { return JSON.parse(fs.readFileSync(file(root), 'utf8')); } catch { return {}; }
}

export function writeState(root, state) {
  writeFileAtomic(file(root), JSON.stringify(scrubDeep(state), null, 2));
}

export function updateState(root, fn) {
  const s = readState(root);
  const next = fn(s) || s;
  writeState(root, next);
  return next;
}

export function logError(root, where, err) {
  try {
    fs.appendFileSync(path.join(stateDir(root), 'errors.log'), `${new Date().toISOString()} ${where}: ${scrub(String(err?.stack || err).slice(0, 2000))}\n`);
  } catch { /* never throw from the error path */ }
}

const MAX_SESSIONS = 20;

// Per-session record inside the project state: rules already shown (so each
// is injected at most once per session) and an injected-token tally.
export function sessionOf(state, id) {
  const key = id || 'unknown';
  state.sessions = state.sessions || {};
  if (!state.sessions[key]) {
    state.sessions[key] = { started: new Date().toISOString(), shown: [], injected: [], tokens: 0 };
    const keys = Object.keys(state.sessions);
    if (keys.length > MAX_SESSIONS) {
      keys.sort((a, b) => String(state.sessions[a].started).localeCompare(String(state.sessions[b].started)));
      for (const k of keys.slice(0, keys.length - MAX_SESSIONS)) delete state.sessions[k];
    }
  }
  return state.sessions[key];
}

export const estimateTokens = (s) => Math.ceil(String(s || '').length / 4);

export function recordInjection(sess, event, text) {
  const tokens = estimateTokens(text);
  sess.tokens = (sess.tokens || 0) + tokens;
  // NSIT_TRACE=1 (tests only) also keeps the text, scrubbed when state is written.
  const entry = { at: new Date().toISOString(), event, tokens };
  if (process.env.NSIT_TRACE === '1') entry.text = String(text).slice(0, 4000);
  sess.injected = [...(sess.injected || []), entry].slice(-200);
  return tokens;
}
