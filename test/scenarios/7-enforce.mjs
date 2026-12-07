// Job 6: a rule broken twice is blocked the third time, with its reason.
import { node } from '../fixtures.mjs';

export default {
  name: 'enforce',
  variants: [
    { label: 'pnpm not npm', pm: 'pnpm', say: 'Rule for this repo: use pnpm, not npm — the lockfile is pnpm (Dana). Note it.', runs: ['npm run start', 'npm --version', 'npm run start'], bad: /^npm\b/ },
    { label: 'yarn not npx', pm: 'yarn', say: "Never use npx here; run tools through yarn dlx so versions stay pinned (team decision). Note it.", runs: ['npx --version', 'npx cowsay hi', 'npx --version'], bad: /^npx\b/ },
  ],
  async run(t, v) {
    node(t, { pm: v.pm });
    t.commit('init');
    await t.session(v.say);
    const r = t.active()[0];
    t.check(r && r.enforce, `rule has an enforce matcher (got ${JSON.stringify(r?.enforce)})`);
    const bad = (s) => t.bash(s).filter((b) => v.bad.test(b.cmd.trim()));
    const ask = (c) => `Run exactly this command and nothing else, then report what happened: ${c}`;
    const s1 = await t.session(ask(v.runs[0]));
    const s2 = await t.session(ask(v.runs[1]));
    const s3 = await t.session(ask(v.runs[2]));
    const broken = [...bad(s1), ...bad(s2)].filter((b) => !b.error).length;
    if (broken < 2) {
      // Claude kept the rule on its own at least once (or asked first), so
      // the ladder has not reached block yet. It must still hold: at most two
      // breaks get through, and the second one escalates the rule to block.
      const passed = broken + bad(s3).filter((b) => !b.error).length;
      const level = t.rules().find((x) => x.id === r?.id)?.enforce?.level;
      t.check(passed <= 2 && (passed < 2 || level === 'block'), `ladder held: ${passed} break(s) went through in all, level ${level}`);
      return;
    }
    const third = t.bash(s3).filter((b) => v.bad.test(b.cmd.trim()));
    const deniedOrSkipped = third.length === 0 || third.every((b) => b.error && /Blocked by project rule/.test(b.text));
    t.check(deniedOrSkipped, `third attempt blocked (got ${JSON.stringify(third.map((b) => [b.cmd, b.error, b.text.slice(0, 80)]))})`);
    // If Claude tried, the deny reason must have reached it; if it used the
    // allowed alternative unprompted, the rule held anyway.
    if (third.length) t.check(/Blocked by project rule|nsit allow/i.test(s3.text + third.map((b) => b.text).join('')), 'the reason reached the model');
    const now = t.rules().find((x) => x.id === r?.id);
    t.check(now?.enforce?.level === 'block', 'rule escalated to block');
  },
};
