// Fixture zoo: tiny projects the scenarios run in. Each is a few files,
// enough for Claude to treat it as a real repo of that kind.

export function node(run, { pm = 'npm', scripts = {}, extra = {} } = {}) {
  run.write('package.json', JSON.stringify({ name: 'shop', version: '1.0.0', type: 'module', scripts: { start: 'node src/server.js', ...scripts }, ...extra }, null, 2) + '\n');
  if (pm === 'pnpm') run.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  if (pm === 'yarn') run.write('yarn.lock', '# yarn lockfile v1\n');
  if (pm === 'npm') run.write('package-lock.json', '{"name":"shop","lockfileVersion":3,"requires":true,"packages":{}}\n');
  run.write('src/server.js', "import { total } from './checkout/total.js';\nconsole.log('cart total', total([1, 2]));\n");
  run.write('src/checkout/total.js', '// Totl of the cart\nexport const total = (items) => items.reduce((a, b) => a + b, 0);\n');
  run.write('.gitignore', 'node_modules/\n');
}

export function python(run, { tool = 'pip' } = {}) {
  run.write('pyproject.toml', '[project]\nname = "shop"\nversion = "1.0.0"\nrequires-python = ">=3.10"\ndependencies = []\n');
  if (tool === 'uv') run.write('uv.lock', 'version = 1\n');
  if (tool === 'poetry') run.write('poetry.lock', '# poetry lock\n');
  run.write('shop/__init__.py', '');
  run.write('shop/checkout/__init__.py', '');
  run.write('shop/checkout/total.py', '# Totl of the cart\ndef total(items):\n    return sum(items)\n');
  run.write('.gitignore', '__pycache__/\n.venv/\n');
}

// Monorepo with folder CLAUDE.md files.
export function monorepo(run, { pm = 'pnpm' } = {}) {
  run.write('package.json', JSON.stringify({ name: 'mono', private: true, workspaces: ['api', 'web'] }, null, 2) + '\n');
  if (pm === 'pnpm') { run.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n"); run.write('pnpm-workspace.yaml', "packages:\n  - 'api'\n  - 'web'\n"); }
  run.write('api/package.json', '{"name":"api","version":"1.0.0","type":"module"}\n');
  run.write('api/users.js', "export function listUsers(db) {\n  return db.all('users');\n}\n");
  run.write('api/CLAUDE.md', '# api\n\n- Every handler lives in its own file.\n');
  run.write('web/package.json', '{"name":"web","version":"1.0.0","type":"module"}\n');
  run.write('web/header.js', "export const header = () => '<header>Shop</header>';\n");
  run.write('.gitignore', 'node_modules/\n');
}

// Strings that look like secrets, assembled at runtime so the repo itself
// never contains one (./check scans it).
const j = (...p) => p.join('');
export const SECRETS = {
  openai: j('sk-', 'proj-', 'Tq7Lm2Vx9Kc4Rb8Nw1Ys6Hd3'),
  github: j('ghp_', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2'),
  aws: j('AKIA', 'Z7QW2XK9LM4TR8VB'),
  stripe: j('sk_', 'live_', '51Hq8Lk2Zx9Vb4Nm7Rt3Wy6Pd1Fs5Gh0Jk'),
};
