import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, scrubDeep, REDACTED } from '../lib/scrub.mjs';

// Fake secrets assembled at runtime so the repo's own secret scan stays clean.
const j = (...p) => p.join('');
export const FAKE_SECRETS = [
  j('sk-', 'test-', 'a1B2c3D4e5F6g7H8i9J0'),
  j('sk-', 'ant-api03-', 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe'),
  j('ghp_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'),
  j('github_pat_', '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEF'),
  j('AKIA', 'IOSFODNN7EXAMPLE'),
  j('xoxb-', '1234567890-abcdefghijkl'),
  j('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
  j('Q7fK2pX9', 'mL4vR8tZ1wB6nY3cJ5hD0sGa7Kq'),
];

test('redacts every known secret shape', () => {
  for (const s of FAKE_SECRETS) {
    const out = scrub(`the key is ${s} ok`);
    assert.ok(!out.includes(s), `survived: ${s}`);
    assert.ok(out.includes(REDACTED));
  }
});

test('redacts private key blocks and bearer tokens', () => {
  const pk = j('-----BEGIN ', 'RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END ', 'RSA PRIVATE KEY-----');
  assert.ok(!scrub(`x ${pk} y`).includes('MIIEow'));
  const bearer = j('Authorization: Bearer ', 'abcdefghijklmnopqrstuvwxyz012345');
  assert.ok(!scrub(bearer).includes('abcdefghijklmnopqrstuvwxyz012345'));
});

test('redacts URL credentials but keeps the host', () => {
  const out = scrub(j('postgres://admin:', 'hunter2pass', '@db.local:5432/app'));
  assert.ok(!out.includes('hunter2pass'));
  assert.ok(out.includes('db.local'));
});

test('redacts secret-looking assignments and spoken secrets', () => {
  for (const s of ['API_KEY=abc123def', 'export GITHUB_TOKEN="zzz999yyy"', 'DATABASE_URL=mysql://u@h/d', 'client_secret: s3cr3tvalue', 'PASSWORD=pa55word']) {
    const out = scrub(s);
    assert.ok(out.includes(REDACTED), `not redacted: ${s} -> ${out}`);
  }
  assert.ok(!scrub('the password is hunter2!').includes('hunter2'));
  assert.ok(!scrub('our api key is abcd-1234-efgh').includes('abcd-1234-efgh'));
});

test('keeps ordinary rule text intact', () => {
  const keep = [
    'Use `pnpm`, not `npm` — the lockfile is pnpm-lock.yaml',
    "Don't edit src/pages/checkout/** until the redesign branch is merged",
    'Run npm run test:unit instead of npm test',
    'commit 3f9c2a1b4d5e6f708192a3b4c5d6e7f809a1b2c3 reverted the change',
    'src/components/VeryLongComponentNameForCheckout.tsx',
    'Never commit the API key; read it from the environment',
    'the password policy requires 12 characters',
    'use port 8080',
  ];
  for (const s of keep) assert.equal(scrub(s), s);
});

test('scrubDeep walks objects and arrays', () => {
  const s = FAKE_SECRETS[0];
  const out = scrubDeep({ a: s, b: [1, `x ${s}`], c: { d: s }, n: null });
  assert.ok(!JSON.stringify(out).includes(s));
  assert.equal(out.b[0], 1);
  assert.equal(out.n, null);
});

test('scrub is idempotent and tolerates non-strings', () => {
  const once = scrub(`k ${FAKE_SECRETS[1]}`);
  assert.equal(scrub(once), once);
  assert.equal(scrub(undefined), undefined);
  assert.equal(scrub(42), 42);
});
