# nsit — Never say it twice

A Claude Code plugin that keeps one small, readable ledger of project rules. For every rule it records what the rule is, why it exists, who said it, when, where it applies and when it ends. Hooks then do the rest:
- capture rules said in passing;
- deliver each rule only where it applies;
- end rules when their condition is met;
- follow the code when it moves;
- learn from failed commands;
- block a rule that keeps being broken.

- **No model or network calls.** The plugin is deterministic Node code (Node ≥ 18, no dependencies). The parts that need judgment, like wording a rule and finding its reason, are done by your own Claude session through a skill that the hooks point it to.
- **Secrets are never kept.** Everything the plugin writes to disk (the ledger, `CLAUDE.md`, the rule files and its scratch state) is scrubbed first: API keys, tokens, private keys, JWTs, credentials in URLs, secret-looking `KEY=value` lines and long random strings.
- **Hooks can't break your session.** Every hook exits 0 with no output on any internal error. A fuzz test covers malformed input and corrupt state.

## The six jobs

| Job | How | Where it writes | How to see it |
| --- | --- | --- | --- |
| **Remember** a decision said in passing, with why, who and when | A cue detector on each prompt tells Claude to record it with the `remember` skill. A Stop backstop makes Claude record it, or say it isn't a rule, before finishing. When a rule is recorded, `nsit add` checks it against the repo. "Till redesign lands" with a `redesign` branch becomes "ends when `redesign` is merged". A rule that names a folder but has no paths gets a one-line hint to scope it (`nsit update <id> --paths …`). A path matcher on a rule that isn't "don't edit X" is left out, so correct code there isn't counted as a break | `.claude/nsit/rules.md` | `/nsit:rules`, `nsit show <id>` |
| **End** rules when their condition is met, and follow **moved code** | End conditions are checked at session start and after git commands: date, branch merged, tag, version, file exists or missing, commit message, or "ask". Paths, scripts and identifiers in rules and in human-written `CLAUDE.md` lines are fingerprinted. Renames are followed, and changed code is flagged. A name that did not exist when the rule was recorded (an API like `console.log`, an import path, a folder still to be made) is never reported as gone | `archive.md`, `CLAUDE.md` lines fixed in place | "Since last time" notes at session start; `nsit check` |
| **Apply a rule only where it belongs** | Each rule has a scope: global, paths, tasks or commands. Global rules go into `CLAUDE.md`; path rules become `.claude/rules/nsit-<id>.md` files that load only for matching files; task and command rules are injected by hooks. Each rule is delivered once per session, within a 400-token budget per turn, again after compaction, and to subagents | `CLAUDE.md` block, `.claude/rules/` | `nsit list` |
| **Learn from what went wrong** | A failed command followed by one that works becomes a lesson. Piped commands that hide a failure are caught too, and so are several commands chained in one call (`npm test; echo "exit: $?"; npm run test:unit`): each one's outcome is read from the exit echoes or separators in the output. Transient failures (timeouts, network errors, a locked git index, rate limits, login problems) never become lessons, and a lesson that contradicts a person's rule is refused. Next session the lesson is shown first, and the known-bad command is stopped once with the working alternative | `rules.md` (`kind: lesson`) | `nsit list` |
| **Keep the instructions clean** | A new rule is checked against existing rules and human-written `CLAUDE.md` lines. Duplicates are merged; a contradiction replaces the older rule, which is archived with the reason. The `CLAUDE.md` block holds at most 25 lines. `nsit tidy` proposes merges and moves lines that only concern one folder into scoped rules | `rules.md`, `archive.md`, `CLAUDE.md` | `/nsit:tidy` |
| **Stop a rule being broken again** | Rules about actions get matchers: commands, or paths for Edit/Write and shell writes. The first two breaks get a reminder and are counted, and so is a correction like "I told you…". From the second break on, attempts are denied with the rule, its reason, who decided it and the allowed alternative. The person can make an exception by saying so ("yes, run it anyway, just this once") or with `nsit allow <id> --once`; Claude itself cannot | `rules.md` (`broken`, `enforced`) | the deny message |

## Install

```sh
/plugin install nsit --marketplace ahargis875/never-say-it-twice
```

From a terminal: `claude plugin install nsit --marketplace ahargis875/never-say-it-twice`. The two-step form also works: `/plugin marketplace add ahargis875/never-say-it-twice`, then `/plugin install nsit@nsit-marketplace`.

Or run it the way the judges do, from a checkout: `./try-plugin`. This runs `claude --plugin-dir solution --setting-sources project,local` with auto memory off.

## What it writes, and where

| Path in your project | What | Commit it? |
| --- | --- | --- |
| `.claude/nsit/rules.md` | **The source of truth.** One section per active rule: what, why, who (and who relayed it), when, verbatim quote, where it applies, when it ends, the allowed alternative, how it is enforced, and how often it was broken or confirmed. A JSON line under each section is the exact record; the readable lines are regenerated from it | Yes: team memory. A rule said to one person's Claude is then followed in everyone's sessions, with who said it and why, and changes to rules show up in code review |
| `.claude/nsit/archive.md` | Ended, replaced and merged rules, with the reason and date. History only; never loaded as instructions | Yes |
| `CLAUDE.md`, between `<!-- nsit:start -->` and `<!-- nsit:end -->` | Global active rules, one line each, at most 25 | Yes |
| `.claude/rules/nsit-<id>.md` | Path-scoped rules, with `paths:` frontmatter so Claude Code loads them only for matching files | Yes |
| `$TMPDIR/nsit/<project hash>/state.json` | Per-session scratch: rules already shown, injected-token tally, recent failures, allow-once exceptions | No (outside the repo) |

The plugin changes human-written `CLAUDE.md` text in only four cases, and reports each one:
- it fixes a path or script that was renamed;
- it removes a line that a newer rule contradicts or repeats (archived, with who wrote it from `git blame`);
- you ask it to move a line (`nsit adopt`);
- you ask it to remove a line (`nsit drop-line`).

A ledger entry looks like this:

```markdown
### r-a2f2 — Use `pnpm`, not `npm`
- **why:** the lockfile is pnpm-lock.yaml
- **said by:** Dana (via Normurod) · **when:** 2026-12-07 12:26 UTC
- **source:** conversation: "use pnpm, not npm — the lockfile is pnpm (Dana decided)"
- **applies to:** everywhere in the project
- **ends when:** not set — applies until changed
- **instead:** `pnpm add <pkg>`
- **kind:** rule · **enforced:** remind · **broken:** 0× · **confirmed:** 1×
```

and becomes this line in `CLAUDE.md`:

```markdown
- Use `pnpm`, not `npm` — the lockfile is pnpm-lock.yaml (Dana, 2026-12-07) [r-a2f2]
```

## Commands

Claude runs the CLI through Bash; the hooks give it the exact path each session. You can run it too: `node <plugin>/bin/nsit <command>`.

| Command | Does |
| --- | --- |
| `add` | Record a rule. Takes JSON on stdin; refuses a rule that is missing why, quote or scope |
| `list [--all]`, `show <id>` | Active rules; one rule in full |
| `end <id> --reason`, `restore <id>` | Retire a rule; bring it back |
| `check` | End rules whose condition is met, follow renames, flag stale rules and `CLAUDE.md` lines |
| `update <id>`, `confirm <id>` | Reword a rule; confirm it still holds after its code changed |
| `tidy`, `merge <keep> <drop>`, `adopt <file>:<line>`, `drop-line <file>:<line>` | Keep the instructions short and consistent |
| `allow <id> --once` | For the person: one exception to a blocked rule |
| `skip` | The flagged message was not a lasting rule |
| `unused` | Scoped rules that have not applied for 20 sessions and 30 days: candidates to retire. Session start asks the person about them too; nothing is retired without their say |
| `why <id or words>` | Where a rule came from: who, why, the quote, scope, end condition, breaks and its full history |
| `report [--out file]` | A self-contained HTML page of all rules grouped by scope, lessons, ended rules and counters ([sample](docs/sample-report.html)) |

Slash commands: `/nsit:rules`, `/nsit:forget`. Skills: `nsit:remember`, `nsit:tidy`.

## Hooks

| Event | What it does |
| --- | --- |
| `SessionStart` | Ends rules whose condition is met, follows renames, flags stale rules and `CLAUDE.md` lines, and lists command lessons. After compaction or resume, re-sends the scoped rules already shown |
| `UserPromptSubmit` | Detects decisions said in passing and corrections. Injects task rules and rules for folders the prompt names |
| `PreToolUse` (Bash, Edit, Write, MultiEdit, NotebookEdit) | Reminds and counts breaks, then blocks. Stops a known-bad command once. Injects command rules |
| `PostToolUse` / `PostToolUseFailure` | Pairs a failure with the fix that worked and records a lesson. Re-checks rules after git commands and edits to `package.json`, `Makefile` or `CLAUDE.md` |
| `SubagentStart` | Gives subagents the scoped rules the main session is following |
| `Stop` | Backstop: a rule-like message that was neither recorded nor skipped makes Claude finish the job |

## Testing

```sh
./check                                   # manifests, owner, secret scan, 151 unit tests, plugin validation, README and work log (no model calls)
node test/run-scenario.mjs --runs 3       # scripted multi-session runs with claude -p (calls the model)
```

`test/run-scenario.mjs` runs 9 scenarios, one per job plus secrets and a long project (resume, `/compact`, a subagent and a rule said during a question that only the Stop backstop catches), each with 1–3 variants. The variants change the people, the package managers, the language (Node, Python, monorepo) and the wording. Each run is set up the way the judges run the plugin, in a throwaway git repo. The runner checks the ledger, `CLAUDE.md`, the files and the commands Claude actually ran.

Final code, every variant once per model, long project included (2026-12-09):

| Model | Passed | Notes |
| --- | --- | --- |
| Sonnet | 23 / 23 | |
| Haiku | 23 / 23 | Was 19 / 22 before `nsit add` started checking rules against the repo. Haiku had read "checkout is frozen" as `git checkout`, set "ask" instead of "when `redesign` is merged", and set a path matcher on a logging rule that then flagged a correct new file. A second Haiku round of the scenarios without the long one: 39 / 44, which was before the folder hint covered global rules. The misses were the same three choices, plus a first rule it did not record |
| Opus | 21 / 23 | Both misses were in lessons. Once, Opus read the test script and never ran the failing command, so there was nothing to learn. Once it learned "`make test` fails, use `node --test test/`" and used that the next session, but the check expected `make check`. In the round just before, Opus passed 22 / 22 |

Earlier sweeps, one run of every variant per model (2026-12-08):

| Model | Passed | Notes |
| --- | --- | --- |
| Sonnet | 23 / 23 | (2026-12-07; 3× replay on 2026-12-08 below) |
| Opus | 22 / 23 | The miss was a plugin bug, now fixed. "Answer in one line, do not run anything" was flagged as a possible rule, and the note asked Claude to run `nsit skip`, so it answered about the plugin instead of the question. Such messages are no longer flagged, and the note and backstop now say a one-off instruction needs no command. That scenario then passed 3 / 3 |
| Haiku | 21 / 23 | Haiku's own choices: it set an "ask" end condition instead of "when the branch is merged", and wrote one api handler without the scoped rule. The hooks fired in every run |

Sonnet, every variant 3 times, as the judges replay each moment (2026-12-08): **68 / 69**. The one failure was a test that was too strict. In that run, the replaced Node 20 rule was archived correctly, but the new rule's reason said "upgraded from Node 20 to Node 22", and the check rejected any mention of 20. The check now rejects only a line that states the old value alone, and supersede then passed 9 / 9.

3× replay on the final code (2026-12-08/09):

| Model | Passed | Notes |
| --- | --- | --- |
| Sonnet | 69 / 69 | The usage limit stopped the long scenario midway, so it was re-run on its own: 3 / 3 |
| Opus | 66 / 69 | Two misses were long-project runs whose sessions stalled for 38–58 minutes. In the third, Opus read the test script first and ran the working command straight away, so nothing failed and there was no lesson to learn. That was a strict check, not a hook fault |
| Haiku | not counted | The API was retrying ("error": "unknown") and sessions timed out after 17–80 minutes with no result. The 29 / 69 from that run measures the outage, not the plugin. The earlier single sweep above is the Haiku result |

The sweep found two plugin bugs, both fixed and covered by unit tests. Opus and Haiku chain the failing and the working command in one Bash call, so no lesson was learned. And a rule naming `console.log` was flagged as stale because the name looks like a file.

### On a large real project

Also on a clone of `django/django` (7,105 files, 35,175 commits, Python), with five rules and a `CLAUDE.md`. Session start takes about 1.1 s the first time and about 0.6 s after; the other hooks take about 60 ms. There were no false warnings.

Tested on a clone of `facebook/react` (7,303 files, 21,842 commits, with its own `CLAUDE.md` files), with seven rules in place:
- Prompt and tool hooks take 60–75 ms each.
- Session start takes about 1.4 s the first time and about 0.4 s after that, well inside its 15 s limit.
- Checks are cached per run, and an unchanged `CLAUDE.md` scan is reused. A 6 s budget stops the checks in time on even larger repos; they finish at the next session.
- The first version took 18–29 s here, so the hook would have been killed. It also flagged 23 lines of React's `compiler/CLAUDE.md` as out of date, all of them wrongly. It now flags none, and a real rename is still fixed in both the rule and the `CLAUDE.md` line.
- Three real `claude -p` sessions ran there with no hook errors: a rule said in passing was recorded with who and why, followed in the scheduler package, and left out of react-dom work.

Set `NSIT_TRACE=1` to keep the text of every injection in the scratch state; the scenarios use it to check what each session was actually told.

### How well it spots rules it has never seen

The cue detector and the duplicate/contradiction check are word patterns, not a model, so they were measured on phrasings written blind by separate agents that never saw the code. Each set was scored once, before any tuning on it:

| Check | Set 1 (2026-12-07) | Set 2 (2026-12-08, a third of its rules are plain facts) |
| --- | --- | --- |
| Lasting rules noticed in passing | 37 / 50 | 37 / 60 |
| Task-local messages wrongly flagged | 11 / 53 (4 strongly) | 8 / 60 (3 strongly) |
| Rule pairs judged right: duplicate, conflict, refinement, unrelated | 35 / 40 | 28 / 40 |

What this means in use: the cue detector only decides when to nudge Claude. A missed cue does not stop Claude from recording a rule on its own, and a wrong flag only adds a short note that Claude can set aside without running anything. The weak spot is rules stated as plain facts with no marker ("the frontend is Next.js app router", "CI runs on Buildkite"). A word pattern cannot tell these from a description of the current state, so Claude has to notice them itself. Common shapes are now caught: "we're a Go shop", "all timestamps are stored as …", "X is the source of truth", "X lives in `dir/`", "X goes through Y", "nobody is allowed to …", "follows the pattern …", "is frozen", "we avoid …". These were added after looking at Set 2's misses, so Set 2 is no longer blind for them. On the same sets, rules noticed went to 44 / 50 and 56 / 60 with the false flags unchanged (11 / 53, 8 / 60). The table keeps the blind first scores. "We / in our project" markers are also caught in Russian, Turkish, Korean, Polish, Italian and Portuguese. "Mock the database" vs "hit a real database, never mocks" is now judged a conflict. When a pair is judged wrong, the older rule is kept in `archive.md` and can be restored.

Design and build plan: [docs/DESIGN.md](docs/DESIGN.md). Hook behaviour verified against Claude Code 2.1: [docs/SPIKE.md](docs/SPIKE.md).

## License

[MIT](LICENSE)
