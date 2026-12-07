// Learning from what went wrong: a failed command followed by a working one
// for the same purpose becomes a lesson, delivered before the failing
// command is tried again.

import { splitCommand, matchesCommand } from './scope.mjs';
import { scrub } from './scrub.mjs';

export const PAIR_WINDOW = 6; // later Bash calls in which a fix may appear

const FAMILIES = [
  ['js-pm', ['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'corepack']],
  ['node', ['node', 'tsx', 'ts-node', 'deno']],
  ['js-tools', ['tsc', 'eslint', 'prettier', 'jest', 'vitest', 'mocha', 'playwright', 'vite', 'next', 'webpack', 'turbo', 'nx', 'biome']],
  ['python', ['python', 'python3', 'py', 'pip', 'pip3', 'uv', 'poetry', 'pipenv', 'pytest', 'tox', 'nox', 'ruff', 'mypy', 'black', 'flake8', 'hatch', 'pdm']],
  ['go', ['go', 'gofmt', 'golangci-lint']],
  ['rust', ['cargo', 'rustc', 'rustup']],
  ['jvm', ['mvn', 'gradle', './gradlew', 'gradlew', 'java', 'sbt']],
  ['ruby', ['ruby', 'bundle', 'bundler', 'rake', 'rails', 'rspec', 'gem']],
  ['make', ['make', 'just', 'task']],
  ['docker', ['docker', 'docker-compose', 'podman']],
  ['dotnet', ['dotnet']],
  ['php', ['php', 'composer', 'phpunit']],
];
const FAMILY_OF = new Map(FAMILIES.flatMap(([f, ps]) => ps.map((p) => [p, f])));
// Same purpose across families (npm test vs make test vs pytest).
const INTENTS = ['test', 'build', 'lint', 'typecheck', 'format', 'install', 'dev', 'start', 'serve', 'migrate', 'deploy', 'check', 'run', 'compile', 'bundle'];

// Errors about the command itself (wrong tool, script, flag, workspace),
// rather than about the code it ran.
const COMMAND_LEVEL = [
  /command not found/i, /not found: /i, /missing script/i, /unknown (command|option|flag|script|argument)/i,
  /no such (file|command)/i, /could not find/i, /cannot find/i, /can't find/i, /is not recognized/i, /ENOENT/, /ENOWORKSPACES/, /missing workspace/i, /no workspace/i,
  /ERR_PNPM_\w+/, /No module named/i, /ModuleNotFoundError/, /not installed/i, /cannot find module/i,
  /unrecognized (arguments|option)/i, /invalid (command|option|choice)/i, /usage: /i, /no test files? found/i,
  /no tests? ran/i, /does not exist/i, /not a (git|valid|known)/i, /couldn'?t find (a )?(package\.json|project|config)/i,
  /permission denied/i, /use (`|')?[\w -]+(`|')? instead/i,
];

const programOf = (simple) => {
  const toks = simple.trim().split(/\s+/);
  const t = toks[0] || '';
  return t.replace(/^.*\/(?=[^/]+$)/, (m) => (t.startsWith('./') ? m : '')) || t;
};

// The simple command that matters in a shell line: the last one run by a
// known tool, else the last one that is not a cd/export.
const stripRedirects = (s) => s.replace(/\s+\d?>>?&?\s*\S+/g, '').replace(/\s+<\s*\S+/g, '').trim();

export function primaryCommand(cmd) {
  const parts = splitCommand(cmd).map(stripRedirects).filter((p) => !/^(cd|pushd|popd|export|source|\.|set|echo|true)\b/.test(p));
  const known = parts.filter((p) => FAMILY_OF.has(programOf(p)));
  return (known.length ? known[known.length - 1] : parts[parts.length - 1]) || String(cmd || '').trim();
}

export function familyOf(program) {
  return FAMILY_OF.get(program) || null;
}

// Purposes that stand in for each other (make test → make check).
const SAME_PURPOSE = [['test', 'check'], ['build', 'compile', 'bundle'], ['dev', 'start', 'serve']];
function intentWords(simple) {
  const words = simple.toLowerCase().split(/[\s:/._-]+/);
  const found = new Set(INTENTS.filter((i) => words.includes(i) || words.some((w) => w.startsWith(i))));
  for (const g of SAME_PURPOSE) if (g.some((i) => found.has(i))) g.forEach((i) => found.add(i));
  return found;
}

export function firstErrorLine(error) {
  const lines = String(error || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const useful = lines.filter((l) => !/^exit code \d+$/i.test(l) && !/^>\s/.test(l) && !/^npm (error|ERR!) (A complete log|code|path|errno|syscall|Log files)/i.test(l));
  const hit = useful.find((l) => COMMAND_LEVEL.some((re) => re.test(l))) || useful.find((l) => /error|fail|not found|cannot|unable/i.test(l)) || useful[0] || '';
  return scrub(hit.replace(/^npm (error|ERR!)\s*/i, '').slice(0, 160));
}

// Output that says the code under test is wrong, not the command.
const CODE_FAILURE = [/AssertionError/, /\bassert(ion)?\b.*\b(fail|error)/i, /\bexpected\b.*\b(to|but|received|got)\b/i, /^not ok\b/m, /^#\s*fail\s+[1-9]/m, /\b[1-9]\d*\s+(failed|failing)\b/i, /\bTests?:\s+[1-9]\d*\s+failed/i, /^FAILED\b/m, /SyntaxError|TypeError|ReferenceError|NameError|ImportError(?!.*No module)/];
// Failures that say nothing about which command is right: the network, a
// busy port or lock, a timeout, a missing login. Never turned into lessons.
const TRANSIENT = [/\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EADDRINUSE|EBUSY|EPERM|EACCES)\b/, /\b(timed? ?out|timeout)\b/i, /address already in use|port \d+ (is )?(already )?in use/i, /\b(rate.?limit|too many requests|429|502|503|504)\b/i, /could not resolve host|network (is )?unreachable|connection (refused|reset)|getaddrinfo/i, /\block(file)?\b.*\b(exists|held|busy)|another (git )?process|index\.lock/i, /\b(not logged in|unauthori[sz]ed|authentication (failed|required)|permission denied)\b/i, /killed|out of memory|ENOMEM|SIGKILL|interrupted/i];
export const looksTransient = (text) => TRANSIENT.some((re) => re.test(String(text || '')));
export const looksLikeCodeFailure = (text) => CODE_FAILURE.some((re) => re.test(String(text || '')));

// The "fix" only narrows the failing command (npm test → npm test -- --grep x).
export const isNarrowing = (failPrimary, successCmd) => primaryCommand(successCmd).startsWith(`${failPrimary} `);

export function signature(cmd, error) {
  const primary = primaryCommand(cmd);
  const program = programOf(primary);
  const errLine = firstErrorLine(error);
  return {
    cmd: scrub(String(cmd).slice(0, 300)),
    primary: scrub(primary.slice(0, 200)),
    program,
    family: familyOf(program),
    errLine,
    commandLevel: COMMAND_LEVEL.some((re) => re.test(String(error || ''))),
    codeFailure: looksLikeCodeFailure(error),
    transient: looksTransient(error),
  };
}

// Is `success` a fix for `fail`? Same tool family (or same purpose), not the
// identical command (that means the code was fixed, not the command).
export function isFixFor(fail, successCmd) {
  const sp = primaryCommand(successCmd);
  if (!sp || sp === fail.primary) return false;
  const prog = programOf(sp);
  if (!fail.family && !familyOf(prog)) return false;
  const sameFamily = fail.family && fail.family === familyOf(prog);
  const fi = intentWords(fail.primary);
  const si = intentWords(sp);
  const sharedIntent = [...fi].some((i) => si.has(i));
  if (sameFamily && (sharedIntent || fi.size === 0 || si.size === 0)) return true;
  return sharedIntent && !!familyOf(prog);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A regex that catches the failing command again: program plus the
// subcommand words (npm run test → ^npm run test\b; pytest tests/x → ^pytest\b).
export function patternFor(primary) {
  const toks = primary.trim().split(/\s+/);
  const out = [toks[0]];
  const PAIRED = ['-m', '-F', '--filter', '-C', '--prefix', '-w', '--workspace', '-p', '--project', '--cwd'];
  const RUNNERS = ['run', 'run-script', 'exec', 'x', 'dlx'];
  for (let i = 1; i < toks.length && out.length < 5;) {
    const t = toks[i];
    if (PAIRED.includes(t) && toks[i + 1]) { out.push(t, toks[i + 1]); i += 2; continue; }
    if (t.startsWith('-') || /[/=]/.test(t) || (/\./.test(t) && !/^[\w-]+(:[\w-]+)+$/.test(t))) break;
    out.push(t);
    i++;
    if (!RUNNERS.includes(t)) break;
  }
  return `^${out.map(escapeRe).join('\\s+')}(\\s|$)`;
}

export const lessonMatches = (rule, cmd) => rule.kind === 'lesson' && matchesCommand(rule.scope?.commands, cmd);

// Rule input for `recordRule`, from a failure and the command that worked.
export function lessonDraft(fail, successCmd) {
  const fix = scrub(primaryCommand(successCmd));
  return {
    kind: 'lesson',
    text: `Use \`${fix}\`, not \`${fail.primary}\``,
    why: fail.errLine ? `\`${fail.primary}\` fails here: ${fail.errLine}` : `\`${fail.primary}\` fails here`,
    quote: `${fail.primary} → ${fail.errLine || 'failed'}; then ${fix} worked`,
    source: 'observed in a session (a failed command, then one that worked)',
    scope: { commands: [patternFor(fail.primary)] },
    instead: `\`${fix}\``,
  };
}

// A piped command (`npm test 2>&1 | tail`) reports the exit status of the
// last stage, so a failure can arrive as a "success". Treat it as a failure
// when the output of the primary tool shows one.
const FAILURE_MARKS = [
  /^#\s*fail\s+[1-9]/m, /^not ok\b/m, /\b[1-9]\d*\s+(failed|failing|errors?)\b/i, /\bTests?:\s+[1-9]\d*\s+failed/i,
  /npm (error|ERR!)/, /^\s*(Error|ERROR|error)(\s*\[[^\]]*\])?:/m, /\bTraceback \(most recent call last\)/, /^FAILED\b/m,
  /\bexit (code|status) [1-9]/i, /ELIFECYCLE/, /\bcommand failed\b/i, /\bBuild failed\b/i,
];

export function hiddenFailure(cmd, response) {
  if (!/\|/.test(String(cmd || ''))) return null;
  const primary = primaryCommand(cmd);
  if (!familyOf(programOf(primary))) return null;
  const out = typeof response === 'string' ? response : [response?.stdout, response?.stderr].filter(Boolean).join('\n');
  if (!out) return null;
  const s = String(out);
  return FAILURE_MARKS.some((re) => re.test(s)) || s.split('\n').some((l) => COMMAND_LEVEL.some((re) => re.test(l))) ? s : null;
}

// One Bash call that runs several commands in sequence (`npm test; echo
// "exit: $?"; npm run test:unit`) reports only the last exit status. Split it
// at top-level `;` and newlines and read each command's outcome from the
// output: an `echo … $?` after it gives its exit code, and an echoed
// separator (`echo ---`) cuts the output into per-command chunks. Returns
// [{ cmd, failed, out }] for the tool commands, or null when the call is not
// such a sequence or the output cannot be lined up with it.
function splitSequence(cmd) {
  const segs = [];
  let cur = ''; let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { cur += c; if (c === q && cmd[i - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ';' || c === '\n') { if (cur.trim()) segs.push(cur.trim()); cur = ''; continue; }
    // `a && b` runs b only after a worked; for reading outcomes it is a sequence
    // (if a failed, b's marker is missing and the call is left alone).
    if (c === '&' && cmd[i + 1] === '&') { if (cur.trim()) segs.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
  }
  if (cur.trim()) segs.push(cur.trim());
  return segs;
}
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/s, '$2');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function sequenceOutcomes(cmd, response, lastOk) {
  const segs = splitSequence(String(cmd || ''));
  if (segs.length < 2) return null;
  const out = typeof response === 'string' ? response : [response?.stdout, response?.stderr].filter(Boolean).join('\n');
  const lines = String(out || '').split('\n');
  const items = []; // { cmd } | { mark: RegExp, exit: bool }
  for (const s of segs) {
    const m = s.match(/^(?:echo|printf)\s+(.*)$/s);
    if (m) {
      const arg = unquote(m[1].replace(/\s+[12]?>&?\s*\S+$/, ''));
      if (!arg.trim()) continue;
      const exit = /\$\?/.test(arg);
      if (!exit && /\$/.test(arg)) continue;
      items.push({ mark: new RegExp(`^\\s*${arg.split('$?').map((p) => escRe(p.replace(/\\n$/, '').trim())).join('\\s*(\\d+)\\s*')}\\s*$`), exit });
    } else items.push({ cmd: s });
  }
  const tools = items.filter((x) => x.cmd && familyOf(programOf(primaryCommand(x.cmd))));
  // One tool command needs its own exit echo to tell; several need any marker.
  if (!tools.length || !items.some((x) => x.mark) || (tools.length === 1 && !items.some((x) => x.exit))) return null;
  const res = [];
  let pos = 0; let group = [];
  const close = (chunk, code) => {
    const t = group.filter((x) => familyOf(programOf(primaryCommand(x.cmd))));
    t.forEach((x, i) => {
      const last = i === t.length - 1;
      const failed = last && code != null ? code !== 0 : FAILURE_MARKS.some((re) => re.test(chunk)) || chunk.split('\n').some((l) => COMMAND_LEVEL.some((re) => re.test(l)));
      res.push({ cmd: x.cmd, failed, out: chunk });
    });
    group = [];
  };
  for (const it of items) {
    if (it.cmd) { group.push(it); continue; }
    let k = pos;
    while (k < lines.length && !it.mark.test(lines[k])) k++;
    if (k >= lines.length) return null; // output does not line up
    const code = it.exit ? Number(lines[k].match(it.mark)[1]) : null;
    close(lines.slice(pos, k).join('\n'), code);
    pos = k + 1;
  }
  // After the last marker: the call's own exit status belongs to the last command.
  const tail = group.some((x) => familyOf(programOf(primaryCommand(x.cmd))));
  if (group.length) close(lines.slice(pos).join('\n'), null);
  if (tail && !lastOk) res[res.length - 1].failed = true;
  return res.length ? res : null;
}
