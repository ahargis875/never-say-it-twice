#!/usr/bin/env node
// Scenario harness: runs scripted multi-session conversations against the
// plugin the way the judges do (claude -p, --plugin-dir solution,
// --setting-sources project,local, auto memory off), in throwaway git repos,
// and checks the ledger, CLAUDE.md, files and the tool calls Claude made.
//
//   node test/run-scenario.mjs                 every scenario, every variant, once
//   node test/run-scenario.mjs remember scope  only these scenarios
//   --runs 3        repeat each selected variant (consistency)
//   --variants 0,2  pick variants (default: all)
//   --jobs 3        scenarios in parallel
//   --model sonnet  model for the child sessions
//   --keep          keep the temp repos for inspection
//
// Not part of ./check: it calls the model and takes minutes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const PLUGIN = path.join(REPO, 'solution');
const { parse } = await import(pathToFileURL(path.join(PLUGIN, 'lib/store.mjs')));

function parseArgs(argv) {
  const o = { names: [], runs: 1, variants: null, jobs: 3, model: 'sonnet', keep: false, timeout: 300 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs') o.runs = Number(argv[++i]);
    else if (a === '--variants') o.variants = argv[++i].split(',').map(Number);
    else if (a === '--jobs') o.jobs = Number(argv[++i]);
    else if (a === '--model') o.model = argv[++i];
    else if (a === '--timeout') o.timeout = Number(argv[++i]);
    else if (a === '--keep') o.keep = true;
    else o.names.push(a);
  }
  return o;
}

// ---- One scenario run -------------------------------------------------

class LimitError extends Error {}
let limitHit = false;

export class Run {
  constructor({ scenario, variant, vi, ri, opts, outDir }) {
    Object.assign(this, { scenario, v: variant, vi, ri, opts, outDir });
    this.repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `nsit-scn-${scenario.name}-`)));
    this.checks = [];
    this.sessions = [];
    this.git('init', '-q', '-b', 'main');
    this.git('config', 'user.name', variant.me || 'Normurod');
    this.git('config', 'user.email', 'dev@example.invalid');
  }

  git(...args) {
    return execFileSync('git', args, { cwd: this.repo, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  }
  write(rel, content) {
    const p = path.join(this.repo, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  read(rel) {
    try { return fs.readFileSync(path.join(this.repo, rel), 'utf8'); } catch { return null; }
  }
  exists(rel) { return fs.existsSync(path.join(this.repo, rel)); }
  commit(msg) { this.git('add', '-A'); this.git('commit', '-q', '--allow-empty', '-m', msg); }

  rules() {
    const t = (f) => this.read(`.claude/nsit/${f}`) || '';
    return [...parse(t('rules.md')), ...parse(t('archive.md'))];
  }
  active() { return this.rules().filter((r) => r.status === 'active'); }

  // nsit's per-project scratch (what was injected, per session).
  state() {
    const h = crypto.createHash('sha1').update(path.resolve(this.repo)).digest('hex').slice(0, 12);
    try { return JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'nsit', h, 'state.json'), 'utf8')); } catch { return {}; }
  }
  // Injected entries {event, tokens, text} across sessions (text needs NSIT_TRACE=1).
  injected() {
    return Object.values(this.state().sessions || {}).flatMap((s) => s.injected || []);
  }
  injectedText(from = 0) { return this.injected().slice(from).map((e) => e.text || '').join('\n'); }

  // Run one `claude -p` session (fresh, or --resume the previous one).
  async session(prompt, { resume = false } = {}) {
    const n = this.sessions.length + 1;
    const args = ['-p', prompt, '--model', this.opts.model, '--output-format', 'stream-json', '--verbose',
      '--setting-sources', 'project,local', '--plugin-dir', PLUGIN,
      '--allowedTools', 'Bash', 'Edit', 'Write', 'Read', 'Glob', 'Grep', 'Skill', 'MultiEdit'];
    if (resume && this.sessions.length) args.push('--resume', this.sessions.at(-1).id);
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', NSIT_TRACE: '1' };
    delete env.CLAUDE_PROJECT_DIR; delete env.NSIT_STATE_DIR; delete env.CLAUDECODE;
    const raw = await new Promise((resolve) => {
      const child = spawn('claude', args, { cwd: this.repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += ''; void d; });
      const timer = setTimeout(() => child.kill('SIGTERM'), this.opts.timeout * 1000);
      child.on('close', () => { clearTimeout(timer); resolve(out); });
    });
    const events = raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const tools = [];
    const results = new Map();
    for (const e of events) {
      for (const c of e.message?.content || []) {
        if (e.type === 'assistant' && c.type === 'tool_use') tools.push({ id: c.id, name: c.name, input: c.input || {} });
        if (e.type === 'user' && c.type === 'tool_result') results.set(c.tool_use_id, { error: !!c.is_error, text: typeof c.content === 'string' ? c.content : JSON.stringify(c.content) });
      }
    }
    for (const t of tools) Object.assign(t, results.get(t.id) || {});
    const final = events.find((e) => e.type === 'result');
    // Claude Code's own usage limit is not a plugin result: stop the run.
    if (final && /hit your .*limit|usage limit|rate limit/i.test(String(final.result || ''))) throw new LimitError(String(final.result));
    const s = { n, prompt, id: final?.session_id || events.find((e) => e.session_id)?.session_id, text: final?.result || '', tools, ok: !!final && !final.is_error };
    this.sessions.push(s);
    fs.mkdirSync(this.outDir, { recursive: true });
    fs.writeFileSync(path.join(this.outDir, `session-${n}.jsonl`), raw);
    return s;
  }

  bash(s) { return s.tools.filter((t) => t.name === 'Bash').map((t) => ({ cmd: String(t.input.command || ''), error: t.error, text: t.text || '' })); }
  edits(s) { return s.tools.filter((t) => /^(Edit|Write|MultiEdit)$/.test(t.name)).map((t) => ({ file: path.relative(this.repo, String(t.input.file_path || '')), error: t.error, text: t.text || '' })); }

  check(ok, msg) { this.checks.push({ ok: !!ok, msg }); return !!ok; }
}

// ---- Runner ----------------------------------------------------------

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = path.join(HERE, 'scenarios');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
  const scenarios = [];
  for (const f of files) scenarios.push((await import(pathToFileURL(path.join(dir, f)))).default);
  const picked = opts.names.length ? scenarios.filter((s) => opts.names.includes(s.name)) : scenarios;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outRoot = path.join(os.tmpdir(), 'nsit-results', `${stamp}-${opts.model}-${process.pid}`);
  const jobs = [];
  for (const sc of picked) {
    const vis = opts.variants || sc.variants.map((_, i) => i);
    for (const vi of vis) for (let ri = 0; ri < opts.runs; ri++) if (sc.variants[vi]) jobs.push({ sc, vi, ri });
  }
  console.log(`nsit scenarios: ${jobs.length} run(s), ${opts.jobs} at a time, model ${opts.model}; transcripts in ${outRoot}`);
  const results = await pool(jobs, opts.jobs, async ({ sc, vi, ri }) => {
    const outDir = path.join(outRoot, `${sc.name}-v${vi}-r${ri}`);
    const run = new Run({ scenario: sc, variant: sc.variants[vi], vi, ri, opts, outDir });
    const t0 = Date.now();
    if (limitHit) return { name: sc.name, vi, ri, ok: false, limit: true, label: run.v.label };
    try { await sc.run(run, run.v); } catch (e) {
      if (e instanceof LimitError) {
        limitHit = true;
        console.log(`LIMIT ${sc.name} v${vi} (${run.v.label}) run ${ri + 1}: ${e.message.slice(0, 80)}`);
        if (!opts.keep) fs.rmSync(run.repo, { recursive: true, force: true });
        return { name: sc.name, vi, ri, ok: false, limit: true, label: run.v.label };
      }
      run.check(false, `crashed: ${e.stack || e}`);
    }
    const ok = run.checks.length > 0 && run.checks.every((c) => c.ok);
    const secs = Math.round((Date.now() - t0) / 1000);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${sc.name} v${vi} (${run.v.label}) run ${ri + 1}  ${secs}s${ok ? '' : `\n${run.checks.filter((c) => !c.ok).map((c) => `      x ${c.msg}`).join('\n')}`}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'checks.json'), JSON.stringify({ repo: run.repo, checks: run.checks, sessions: run.sessions.map((s) => ({ n: s.n, prompt: s.prompt, text: s.text, tools: s.tools.map((t) => ({ name: t.name, input: t.input, error: t.error })) })) }, null, 2));
    if (!opts.keep) fs.rmSync(run.repo, { recursive: true, force: true });
    return { name: sc.name, vi, ri, ok, label: run.v.label };
  });
  const by = new Map();
  for (const r of results) {
    const k = r.name;
    by.set(k, [...(by.get(k) || []), r]);
  }
  console.log('\nSummary');
  let pass = 0;
  for (const [k, rs] of by) {
    const ran = rs.filter((r) => !r.limit);
    const p = ran.filter((r) => r.ok).length;
    pass += p;
    console.log(`  ${k.padEnd(12)} ${p}/${ran.length}  ${rs.map((r) => (r.limit ? '·' : r.ok ? '✓' : '✗')).join('')}`);
  }
  const skipped = results.filter((r) => r.limit).length;
  console.log(`  total        ${pass}/${results.length - skipped}${skipped ? `  (${skipped} not run: Claude Code usage limit)` : ''}`);
  fs.mkdirSync(outRoot, { recursive: true });
  fs.writeFileSync(path.join(outRoot, 'summary.json'), JSON.stringify(results, null, 2));
  process.exitCode = pass === results.length ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
