import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// Project root: CLAUDE_PROJECT_DIR (set by Claude Code), else the git
// top-level of cwd, else cwd. Hooks pass `fromHook` to skip the git call.
export function projectRoot({ cwd = process.cwd(), fromHook = false } = {}) {
  const env = process.env.CLAUDE_PROJECT_DIR;
  if (env && fs.existsSync(env)) return path.resolve(env);
  if (!fromHook) {
    try {
      const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })
        .toString().trim();
      if (top) return path.resolve(top);
    } catch { /* not a git repo */ }
  }
  return path.resolve(cwd);
}

export const nsitDir = (root) => path.join(root, '.claude', 'nsit');
export const ledgerPath = (root) => path.join(nsitDir(root), 'rules.md');
export const archivePath = (root) => path.join(nsitDir(root), 'archive.md');
export const rulesDir = (root) => path.join(root, '.claude', 'rules');
export const claudeMdPath = (root) => path.join(root, 'CLAUDE.md');

// Per-project scratch outside the repo, reachable from hooks and from the
// CLI that Claude runs through Bash (which does not see CLAUDE_PLUGIN_DATA).
export function stateDir(root) {
  // Windows: C:\x and c:/x are the same project.
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root);
  const h = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  const dir = path.join(process.env.NSIT_STATE_DIR || path.join(os.tmpdir(), 'nsit'), h);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}
