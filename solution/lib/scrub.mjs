// Secret redaction. Runs on every string before it is written anywhere
// (ledger, rendered instruction files, session scratch).

export const REDACTED = '[REDACTED]';

const PATTERNS = [
  // Private key blocks (whole block).
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  // Provider token shapes.
  /\bsk-[A-Za-z0-9_-]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  // JWTs.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

// Bearer / Basic auth values.
const AUTH = /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{16,})/g;
// user:password@ in URLs: keep scheme, user and host.
const URL_CREDS = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):([^\s/@]+)@/gi;
// KEY=value / key: value where the key looks secret.
const SECRET_KEY = String.raw`[A-Za-z0-9_.-]*(?:SECRET|PASSWORD|PASSWD|PWD|TOKEN|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIALS?|DATABASE_URL|DSN|AUTH)[A-Za-z0-9_.-]*`;
const ASSIGN = new RegExp(String.raw`\b(${SECRET_KEY})(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)`, 'gi');
// Spoken secrets: "the password is X", "api key: X".
const SPOKEN = /\b((?:password|passphrase|passwd|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key)\s+(?:is|was|=|:)\s+)(["']?)([^\s"',;]{4,})\2/gi;

function entropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Long random-looking tokens (API keys without a known prefix). Requires
// mixed letters and several digits so that paths, hex SHAs and long words
// survive.
const LONG_TOKEN = /[A-Za-z0-9_+/=-]{32,}/g;
function looksRandom(tok) {
  if (tok.includes('/') && tok.split('/').every((seg) => seg.length < 32 && !/\d{3}/.test(seg))) return false;
  if (/^[0-9a-f]+$/i.test(tok)) return false; // hex digests, commit SHAs
  const digits = (tok.match(/\d/g) || []).length;
  const upper = /[A-Z]/.test(tok);
  const lower = /[a-z]/.test(tok);
  return digits >= 4 && upper && lower && entropy(tok) > 4;
}

export function scrub(value) {
  if (typeof value !== 'string' || value === '') return value;
  let s = value;
  for (const re of PATTERNS) s = s.replace(re, REDACTED);
  s = s.replace(AUTH, (_, kind) => `${kind} ${REDACTED}`);
  s = s.replace(URL_CREDS, (_, pre) => `${pre}:${REDACTED}@`);
  s = s.replace(ASSIGN, (m, key, sep, val) => (val.includes(REDACTED) ? m : `${key}${sep}${REDACTED}`));
  s = s.replace(SPOKEN, (m, pre, _q, val) => (val.includes(REDACTED) ? m : `${pre}${REDACTED}`));
  s = s.replace(LONG_TOKEN, (tok) => (looksRandom(tok) ? REDACTED : tok));
  return s;
}

export function scrubDeep(value) {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map(scrubDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v);
    return out;
  }
  return value;
}
