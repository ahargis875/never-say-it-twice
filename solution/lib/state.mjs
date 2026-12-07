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
