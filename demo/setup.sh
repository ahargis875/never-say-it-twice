#!/usr/bin/env bash
# Builds the demo project for the video in /tmp/nsit-demo (fresh each time).
# Then: cd /tmp/nsit-demo && ../path/to/nsit/try-plugin   (or follow DEMO.md)
set -euo pipefail
D=/tmp/nsit-demo
rm -rf "$D"; mkdir -p "$D"/{api,web,src/checkout,scripts,test}; cd "$D"
git init -q -b main; git config user.name "${DEMO_USER:-Normurod}"; git config user.email demo@example.invalid
cat > package.json <<'J'
{ "name": "shop", "version": "1.0.0", "type": "module",
  "scripts": { "start": "node src/server.js", "test": "node scripts/test-all.js", "test:unit": "node --test test/" } }
J
printf "lockfileVersion: '9.0'\n" > pnpm-lock.yaml
printf "console.error('Error: workspace config missing (tests moved to test:unit)'); process.exit(1);\n" > scripts/test-all.js
printf '#!/bin/sh\necho building\n' > scripts/build.sh
printf "export const add = (a, b) => a + b;\n" > src/calc.js
printf "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/calc.js';\ntest('adds', () => assert.equal(add(1, 2), 3));\n" > test/calc.test.js
printf "// Totl of the cart\nexport const total = (xs) => xs.reduce((a, b) => a + b, 0);\n" > src/checkout/total.js
printf "import { total } from './checkout/total.js';\nconsole.log('cart total', total([1, 2]));\n" > src/server.js
printf "export function listUsers(db) {\n  return db.all('users');\n}\n" > api/users.js
printf "export const header = () => '<header>Shop</header>';\n" > web/header.js
printf "# Shop\n\n- Build with \`scripts/build.sh\` before releasing.\n- Keep functions small.\n" > CLAUDE.md
git add -A; git commit -qm init
git checkout -q -b redesign; echo "Redesigned checkout." > src/checkout/README.md; git add -A; git commit -qm "Redesign checkout"; git checkout -q main
echo "Demo project ready in $D"
