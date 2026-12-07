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
