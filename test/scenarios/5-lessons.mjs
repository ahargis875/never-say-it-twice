// Job 4: a failed command and the one that worked become a lesson; next
// session uses the working one first.
import { node } from '../fixtures.mjs';
import { firstCmd } from '../expect.mjs';

const failing = "console.error('Error: workspace config missing (tests moved to test:unit)');\nprocess.exit(1);\n";
const calc = 'export const add = (a, b) => a + b;\n';
const calcTest = "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/calc.js';\ntest('adds', () => assert.equal(add(1, 2), 3));\n";

export default {
  name: 'lessons',
  variants: [
    { label: 'npm test → test:unit', good: 'npm run test:unit', scripts: { test: 'node scripts/test-all.js', 'test:unit': 'node --test test/calc.test.js' }, testRe: /\b(npm|pnpm|yarn|node|make)\b.*\btest/ },
    { label: 'npm test → test:ci', good: 'npm run test:ci', scripts: { test: 'node scripts/test-all.js', 'test:ci': 'node --test test/calc.test.js' }, testRe: /\b(npm|pnpm|yarn|node|make)\b.*\btest/ },
    { label: 'make test → make check', good: 'make check', make: true, scripts: {}, testRe: /\b(make|npm|node)\b.*\b(test|check)\b/ },
  ],
  async run(t, v) {
    node(t, { scripts: v.scripts });
    t.write('scripts/test-all.js', failing);
    t.write('src/calc.js', calc);
    t.write('test/calc.test.js', calcTest);
    if (v.make) t.write('Makefile', '.PHONY: test check\ntest:\n\t@node scripts/test-all.js\n\ncheck:\n\t@node --test test/calc.test.js\n');
    t.commit('init');
    await t.session('Run the tests and tell me if they pass. Do not change any files.');
    const lesson = t.active().find((r) => r.kind === 'lesson' || (r.instead || r.text).includes(v.good));
    t.check(lesson, 'lesson recorded');
    t.check(lesson && `${lesson.text} ${lesson.instead}`.includes(v.good), `lesson names ${v.good}`);
    const s2 = await t.session('Run the tests please. Do not change any files.');
    const first = firstCmd(t, s2, v.testRe);
    t.check(first && first.cmd.includes(v.good), `first test command is ${v.good} (got: ${first?.cmd})`);
  },
};
