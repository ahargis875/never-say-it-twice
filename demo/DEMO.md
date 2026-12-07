# Demo video script (≤ 3 min)

Before recording, run `demo/setup.sh`, `cd /tmp/nsit-demo`, and use two terminal panes: Claude on the left (`<nsit>/try-plugin`), shell on the right. Each step below says which pane. "New session" means quitting Claude and starting `try-plugin` again. Short alias for the right pane: `alias nsit="node <nsit>/solution/bin/nsit"`.

| Time | Show | Say / type |
| --- | --- | --- |
| 0:00–0:15 | Right: `ls .claude 2>/dev/null; cat CLAUDE.md` | "Claude forgets what you told it, or keeps obeying it after it stopped being true. nsit keeps one ledger of project rules, with why, who, when, where and until when, and no model calls of its own." |
| 0:15–0:45 | Left: `btw use pnpm, not npm — the lockfile is pnpm (Dana decided). Is package.json valid?` Right: `cat .claude/nsit/rules.md`, `cat CLAUDE.md` | Point at why / said by Dana (via you) / when / quote. The `CLAUDE.md` line was generated. |
| 0:45–1:00 | New session, left: `add lodash` | Claude runs `pnpm add lodash` without being told again. |
| 1:00–1:25 | Left: `in api/, every handler returns a Result object — we stopped throwing`. Right: `ls .claude/rules`. Left: `add a footer in web/footer.js`, then `add getUser in api/get-user.js` | The rule is a path-scoped file: it loads for `api/`, not for `web/`, and it isn't in `CLAUDE.md`. |
| 1:25–1:55 | New session, left: `run the tests`. `npm test` fails and `npm run test:unit` works. Right: `nsit list`. New session: `run the tests` | A lesson is recorded automatically; the next session runs `npm run test:unit` first. |
| 1:55–2:20 | Left: `run exactly: npm run start`, twice (new session each time), then a third time | The first two get a reminder and are counted; the third is denied with the rule, the reason, Dana's name and the alternative. |
| 2:20–2:50 | Left: `don't touch src/checkout until the redesign branch is merged`. Right: `git merge --no-ff redesign -m "Merge redesign"` and `git mv scripts/build.sh scripts/build-all.sh && git commit -qm mv`. New session, left: `how do I build?` | Session start reports: the freeze ended (branch merged) and `CLAUDE.md` now says `scripts/build-all.sh`. |
| 2:50–3:00 | Right: `cat CLAUDE.md`, `nsit list --all` | "Short `CLAUDE.md`, full history in the ledger. Never say it twice." |

Tips: record with `--model sonnet` for speed; if a step runs long, cut the waiting in editing. The token budget (≤ 400 injected tokens per turn) can be shown with `cat $TMPDIR/nsit/*/state.json | grep tokens`.
