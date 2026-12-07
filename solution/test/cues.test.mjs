import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectCues } from '../lib/cues.mjs';

const decisions = [
  'use pnpm, not npm — the lockfile is pnpm',
  'From now on run the linter before committing',
  "Don't touch checkout until the redesign branch is merged",
  'leave the legacy folder alone, it is going away',
  'Dana said we always squash merge',
  'per the infra team, never call the prod database from tests',
  'we decided to keep dates in UTC',
  'actually use port 8080',
  'for now skip the e2e tests',
  'Going forward, prefer named exports over default exports',
];
const nonDecisions = [
  'add lodash to the project',
  'fix the failing test in api/user.test.ts',
  'what does this function do?',
  'rename getUser to fetchUser',
  '',
];

test('flags decisions said in passing', () => {
  for (const d of decisions) assert.ok(detectCues(d).isDecision, `missed: ${d}`);
});

test('leaves ordinary tasks alone', () => {
  for (const d of nonDecisions) assert.ok(!detectCues(d).isDecision, `false positive: ${d}`);
});

test('finds who a remark is credited to', () => {
  assert.equal(detectCues('Dana said we always squash merge').attribution, 'Dana');
  assert.equal(detectCues('per the infra team, never call prod').attribution, 'the infra team');
  assert.equal(detectCues('I said use tabs').attribution, null);
});

test('marks short-lived remarks', () => {
  assert.ok(detectCues('no deploys today').shortLived.some((s) => s.cue === 'today'));
  assert.ok(detectCues('for now skip the e2e tests').shortLived.some((s) => s.cue === 'for now'));
  assert.equal(detectCues('always use UTC').shortLived.length, 0);
});

test('a plain question is not a decision', () => {
  assert.ok(!detectCues('should we use pnpm?').isDecision);
});
