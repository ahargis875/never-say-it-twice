import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function tempRepo({ user = 'Normurod' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-test-')));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', user], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'n@example.invalid'], { cwd: dir });
  process.env.CLAUDE_PROJECT_DIR = dir;
  process.env.NSIT_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-test-state-'));
  return dir;
}

export function fakeIo({ cwd, stdin = '', now = new Date('2026-12-07T10:12:00Z') } = {}) {
  const io = { stdout: [], stderr: [] };
  io.out = (s) => io.stdout.push(s);
  io.err = (s) => io.stderr.push(s);
  io.stdin = () => stdin;
  io.now = () => now;
  io.cwd = () => cwd;
  return io;
}

export function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

export function sh(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

export function write(dir, rel, content) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

export function commitAll(dir, msg) {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', msg);
}
