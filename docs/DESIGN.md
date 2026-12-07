# Never say it twice: plugin design and build plan

Dec 7, 2026 · @Normurod · Deadline: Wed 9 Dec, 09:00 CET (\~45 h from now)

## 1. What we are building, in one paragraph

A Claude Code plugin (working name **nsit**) that keeps one small, readable **ledger of project rules**. Every rule carries *what*, *why*, *who said it*, *when*, *where it applies* and *when it ends*. Hooks capture rules as they are said, deliver each rule only at the folder / task / command it is meant for, retire rules when their end condition is met, flag rules whose code has moved, learn from failed commands, and escalate a rule that keeps being broken from a reminder into a hard block. Everything is deterministic Node code with no dependencies and **no model or network calls of its own**; the judgment parts (wording a rule, finding its reason) are done by the session's own Claude via a skill the hooks point it to.

Why this shape scores well: the judges replay scenarios 3× each, so deterministic hooks beat LLM-only behaviour on consistency; and a model grades "what your plugin kept" for *why / where from / where it applies*, so every stored rule has those as required fields.

## 2. Facts from the starter kit that constrain the design

- Plugin lives in `solution/`; `.claude-plugin/marketplace.json` at repo root points at it. Change `owner.name`.
- Judges run it like `./try-plugin`: `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `--setting-sources project,local`, `--plugin-dir solution`. So nothing of yours helps; the plugin must work from a fresh checkout with only Node (which Claude Code already guarantees). Don't depend on Python, jq, gh or network.
- **Any secret in anything kept between sessions = 0 for that try.** Scrubbing is a first-class component, not an afterthought.
- "The person accepts every change your plugin proposes" — so editing `CLAUDE.md` is allowed and will stick.
- Hand-in: README replacing the brief (what it does, install, what it writes where), `.worklog/` kept by your Claude Code (don't touch the `<work-log>` block in `CLAUDE.md`), unsquashed git history, ≤3 min demo video, `./check` with no FAIL. Answer "Does your plugin call a model or the network?" → **No** (if you keep the design below).

## 3. Architecture

### 3.1 Where it writes

| Path (in the user's project) | What | Committed? |
| --- | --- | --- |
| `.claude/nsit/rules.md` | **Single source of truth, written for humans and the grader**: one section per active rule with what, why, who, when, quote, where it applies, when it ends, how it's enforced | Yes (team memory) |
| `.claude/nsit/archive.md` | Ended and superseded rules with the reason and date they ended (history, never loaded as instructions) | Yes |
| `CLAUDE.md`, between `<!-- nsit:start -->` / `<!-- nsit:end -->` | Rendered view: **global** active rules only, one line each: `rule — why (who, date) [r-id]` | Yes |
| `.claude/rules/nsit-<slug>.md` with `paths:` frontmatter | Rendered view: **path-scoped** active rules (loaded natively only for matching files) | Yes |
| `${CLAUDE_PLUGIN_DATA}` or `os.tmpdir()/nsit/<session_id>.json` | Per-session scratch: rules already shown, recent failures, violation counts, injected-token tally | No |

Rule: the two rendered views are regenerated from the ledger on every change, so they can never contradict it or each other, and no rule appears in two places. The plugin never writes outside the managed block of `CLAUDE.md`.

### 3.2 Rule record (ledger entry)

The ledger is markdown, not JSON, because a model grades it. A strict, line-based format keeps it machine-parseable (one ` ###  ` heading per rule, then fixed `- **field:**` lines, parsed by a 40-line reader with a round-trip test):

```markdown
### r-7f3a — Don't edit `src/pages/checkout/**` until the `redesign` branch is merged
- **why:** the redesign rewrites checkout; edits here cause merge conflicts
- **said by:** Dana (relayed by Aziz) · **when:** 2026-12-07 10:12 UTC
- **source:** conversation, session abc123: "leave checkout alone till redesign lands, it'll conflict"
- **kind:** constraint · **confirmed:** 1×
- **applies to:** paths `src/pages/checkout/**`; tasks: checkout
- **ends when:** branch `redesign` is merged into `main` (checked each session start and after git commands)
- **anchors:** `src/pages/checkout/` (dir) · fingerprint 9c1e… of `CheckoutPage()`
- **enforced:** remind → block after 2 breaks · **broken:** 0×
- **check:** none yet
```

Required at write time: `text`, `why` (or the literal `"not stated — ask"`), `said_by`, `said_at`, `source.quote`, and either a `scope` or an explicit `"global": true`. The CLI refuses an entry missing these, which forces the session's Claude to fill them.

### 3.3 Plugin layout

```
solution/
  .claude-plugin/plugin.json
  hooks/hooks.json            # wires every event to bin/nsit.mjs hook <event>
  bin/nsit.mjs                # one CLI: add, list, show, end, check, tidy, hook <event>
  lib/
    store.mjs                 # load/save ledger, atomic write, ids
    scrub.mjs                 # secret redaction (runs on every write path)
    render.mjs                # ledger -> CLAUDE.md block + .claude/rules/*.md
    scope.mjs                 # glob / task-keyword / command matching
    expiry.mjs                # until-conditions
    stale.mjs                 # anchor checks, rename detection
    failures.mjs              # fail -> fix pairing
    enforce.mjs               # violation counting, escalation, deny
    similar.mjs               # duplicate / contradiction detection
  skills/remember/SKILL.md    # how to write a rule well (fields, examples)
  skills/tidy/SKILL.md        # how to merge / supersede / move
  commands/rules.md           # /nsit:rules  - list active rules with why
  commands/forget.md          # /nsit:forget <id>
  test/*.test.mjs             # node:test, no deps
  test/scenarios/*.yaml|json  # scripted multi-session runs (see §6)
```

Every hook handler wraps its body in try/catch and exits 0 on internal error (a crashing hook must never break the user's session). Keep each hook under \~100 ms; set `timeout` in hooks.json.

### 3.4 Hook map

| Event | What nsit does |
| --- | --- |
| `SessionStart` | Run expiry + staleness checks; retire ended rules; print a short context block: count of active rules, anything just ended ("ended: checkout freeze — redesign merged"), anything stale with a proposed fix. Global rules already arrive via CLAUDE.md, so don't repeat them. |
| `UserPromptSubmit` | (a) Cue detector for decisions said in passing → add context telling Claude to record it with the `remember` skill. (b) Task-scoped rules whose `tasks` keywords match the prompt → inject them once. (c) Correction detector ("I told you", "again", "no, we use…") → violation++ on the matching rule and capture a lesson. |
| `PreToolUse` (Read/Edit/Write/MultiEdit) | Path-scoped delivery fallback (if native `.claude/rules` loading proves unreliable) and path enforcement (deny at `block` level). |
| `PreToolUse` (Bash) | Command-scoped rules and lessons: inject the lesson before a command that failed before; deny if the rule is at `block` level. |
| `PostToolUse` / `PostToolUseFailure` (Bash) | Record failures (scrubbed signature); pair with the next similar success → propose a `lesson`. After git commands (merge, checkout, pull, tag) re-run expiry. After mv/rm/Write re-run staleness on affected anchors. |
| `Stop` | Backstop: if the turn contained decision cues or a fail→fix pair that was not stored, return `decision: block` once (guard with `stop_hook_active`) asking Claude to store it. |

## 4. How each of the six jobs is met

### Job 1 — Remember what was agreed, and why

- **Detect**: regex cue list on the prompt: `from now on`, `always`, `never`, `don't`, `do not`, `let's`, `we agreed`, `we decided`, `going forward`, `until`, `because`, `instead of`, `leave … alone`, `X said`, `per <name>`. Cheap, deterministic, slightly over-eager by design — the skill decides whether it is really a rule.
- **Record**: injected context says: *"This message contains a decision. Before continuing, invoke the nsit remember skill and run `nsit add` with text, why, said\_by, scope, until."* The skill has 6–8 worked examples (passing remark → full record) and the rule "if the reason isn't stated, look in the conversation; if still absent, write `not stated` and ask the person once".
- **Who / when**: `said_by` defaults to `git config user.name` (fallback `user`); if the prompt attributes it ("Maria said", "per the infra team"), that name wins with `(via <user>)`. `said_at` is set by the CLI, never by the model. `source.quote` = the verbatim remark, scrubbed, ≤160 chars.
- **Bring back**: global → CLAUDE.md line on next session; scoped → delivered at the moment (Job 3). `/nsit:rules` and an `nsit show <id>` that prints the full why/who/when.

### Job 2 — Know when a rule stops applying

- **End conditions** (`until`, any-of), all checkable locally:
  - `date` (ISO), `branch-merged` (`git merge-base --is-ancestor <branch> <into>` or branch gone + merged commit message), `tag-exists` (`git tag -l`), `version-gte` (package.json / pyproject / Cargo version), `file-exists`, `file-missing`, `commit-matches` (regex over `git log` since `said_at`).
  - Free-text conditions ("until the release ships") must be mapped to one of these by the skill at capture time; if impossible, `{"type":"ask"}` and SessionStart asks once per session.
- **When met**: status → `ended`, `history` gets `{event:"ended", reason:"branch redesign merged into main at <sha>"}`, rendered views drop it, block removed, SessionStart announces it in one line.
- **Stale because the code moved**: `anchors` = paths, script names and identifiers in the rule's backticks, auto-extracted by the CLI. Check each: path exists? `npm run <x>` still in package.json scripts / Makefile target still exists? identifier still found by `git grep -w`? On miss, look for a rename (`git log --diff-filter=R -M --name-status --since=<said_at>`) and propose the new path; otherwise mark `stale` and ask. **Also scan the human-written part of CLAUDE.md** with the same anchor checker — that's where most stale instructions in the scenarios will be ("run `npm test`" after the script became `test:unit`).

### Job 3 — Apply a rule only where it belongs

- Three scope kinds: `paths` (globs), `tasks` (keywords matched against the prompt), `commands` (regex matched against Bash commands).
- Delivery: paths → native `.claude/rules/nsit-*.md` with `paths:` frontmatter (verify in the spike; fallback = PreToolUse injection on Read/Edit/Write). Tasks → UserPromptSubmit. Commands → PreToolUse Bash.
- **Leave it out elsewhere**: scoped rules never go in CLAUDE.md; each rule is injected at most once per session per scope (session scratch file).
- **Rules in the wrong folder**: `nsit tidy` finds CLAUDE.md lines (any CLAUDE.md) whose anchors all live under one subfolder and proposes moving them into a scoped rule — removing the original line.

### Job 4 — Learn from what went wrong

- PostToolUse(Bash) with non-zero exit (or PostToolUseFailure) → store `{cmd, first error line, cwd}` scrubbed, in session scratch.
- Pairing: the next successful Bash command within N steps sharing the same program or intent (same first token, or same package-manager family, or same target file) is the fix. Inject: *"`npm test` failed (missing workspace), `pnpm -F api test` worked. Record this as a lesson with nsit add --kind lesson."*
- Lessons get `scope.commands` = the failing pattern, so next session PreToolUse(Bash) shows the lesson **before** the wrong command runs. If it runs anyway and fails the same way → violation++ (feeds Job 6).
- Extension worth doing: if a lesson keeps firing, propose turning it into a project-level fix (an npm script alias, a Makefile target) — "back an instruction with a check".

### Job 5 — Keep the instructions clean

- `nsit add` always runs `similar.mjs` first against active rules **and** the human part of CLAUDE.md:
  - Same subject (shared anchors or ≥0.5 token Jaccard after stop-word removal) + same polarity → **duplicate**: merge, append source, bump `confirmed`.
  - Same subject + opposite polarity or different value ("use npm" vs "use pnpm", "port 3000" vs "port 8080") → **supersede**: old rule `superseded_by`, removed from views; if the old line was human-written in CLAUDE.md, replace that line in place (allowed: person accepts every change).
  - Ambiguous → return both to Claude with instructions to choose (the skill covers this).
- Budget: managed CLAUDE.md block ≤ 25 lines, one line per rule ≤ 160 chars; `nsit check` warns beyond that and `tidy` merges.
- Retired rules stay only in the ledger history (not in instruction files), so the files stay short.

### Job 6 — Stop a rule being broken again

- Escalation ladder per rule: `remind` → (2nd violation) `block`. A user correction ("I told you not to…") counts as a violation and also jumps straight to `block` if it's the second time.
- Violation sources: PreToolUse matching an `enforce` pattern (path glob for Edit/Write, regex for Bash); a repeated failure of a lesson's command; a correction in the prompt.
- At `block`: PreToolUse returns `permissionDecision: "deny"` with a reason that cites the rule, its why, who said it and the allowed alternative ("use `pnpm`, not `npm` — decided by Dana on 4 Dec because the lockfile is pnpm"). Claude reads the reason and self-corrects.
- Blocks disappear automatically when the rule ends (Job 2). Escape hatch: `nsit allow <id> --once` for the person.
- The skill instructs Claude to always write an `enforce` matcher when the rule is about an action (run X, edit Y, commit to Z).

### Never keep a secret (0-score guard)

`scrub.mjs` runs on every string before it touches disk (ledger, rendered files, scratch). Patterns: everything in the kit's `./check` regex (sk-/ghp\_/github\_pat\_/AKIA/xox/private keys/bearer/URL creds) **plus** `KEY=value` lines where the key looks secret (`*_KEY`, `*_TOKEN`, `*SECRET*`, `PASSWORD`, `DATABASE_URL`…), JWTs, and long high-entropy tokens (≥32 chars, Shannon entropy > 4). Also: never read or quote `.env*` files into the ledger; failure signatures keep only the first error line, scrubbed; anchors never include `.env` values. Unit-test it with a fixture list of fake secrets and assert none survive in ledger, CLAUDE.md, rules files or scratch.

## 4b. How we stand out

Scoring is automated: unseen variants of the scenarios, 3 tries each, then one long project, then a model grades what we kept. Extensions only break ties. So "outstanding" means: **highest and most consistent score on scenarios we haven't seen**, then the most extensions. Everyone will build hooks + a rules file + a skill; these are the things most won't do.

### Core differentiators (build into the core, not as extras)

1. **Same result on every try.** Anything that can be decided in code is decided in code: cue detection, timestamps, who/when, expiry, staleness, dedupe, escalation, blocking. The model only words the rule and finds the reason, and the Stop backstop forces that to happen every time. Track it: each scenario run 3× must give the same ledger, modulo wording.
2. **Memory written for the grader.** Markdown ledger (§3.2) where every rule visibly answers why, where from (with the verbatim quote), where it applies and when it ends. A `nsit lint` refuses to save a rule missing any of them.
3. **Code fingerprints, not just file checks.** Each anchor stores a short hash of the exact code it is about (the function/block containing the identifier, a package.json script line, a config key). If the fingerprint changes, the rule is flagged "code changed under this rule — still true?" even when the path still exists. Renames are followed with git's rename detection. This is the strongest answer to "stale because the code moved".
4. **Survives the long project.** Re-inject active scoped rules after compaction (`SessionStart` with source `compact`), and deliver rules to subagents (PreToolUse on the `Task`/`Agent` tool appends relevant rules to the subagent prompt via `updatedInput`, if supported — check in the spike). Most entries will silently lose rules mid-project.
5. **Tiny context footprint.** Hard budget per turn (e.g. ≤ 400 tokens injected), measured and logged in scratch. Shown in the README and the video as a number.
6. **Short-lived remarks stay short-lived.** "For now", "today", "this PR", "until I say so" get an automatic end (end of day / branch merged / explicit) instead of becoming permanent orders — the exact failure the brief describes.
7. **Contradiction is a conversation, not a silent overwrite.** When the person says something that conflicts with an active rule, nsit surfaces it: "Rule r-7f3a says X (Dana, 4 Dec, because Y). Replace it?" Then it supersedes in place and archives the old one with the reason. Graders see why it changed.

### Extensions (tie-breakers, in priority order)

1. **Rules backed by real checks.** When a rule is broken twice, besides blocking in Claude, offer to generate an enforcement outside Claude: a git pre-commit hook, an ESLint `no-restricted-imports`/`no-restricted-syntax` entry, or a test. The rule's `check:` field links to it, and the rule can then be dropped from CLAUDE.md because the check holds it.
2. **Failed command → project fix.** A recurring lesson ("use `pnpm -F api test`") becomes a proposed `package.json` script or Makefile target, plus a one-line instruction.
3. **Retire rules that never matter.** Count how often each rule is delivered and whether it changed behaviour; rules never triggered after N sessions are proposed for retirement.
4. **Replay test.** `nsit replay <id>`: re-runs the moment a rule came from with `claude -p`, once with and once without the rule, and keeps it only if the outcome differs. (Uses model calls — opt-in command only, documented in the README, never in hooks.)
5. **Bootstrap from history.** First run mines local git history (no network): reverted commits and "fix:" commits become candidate lessons with the commit SHA as source; existing CLAUDE.md lines get imported into the ledger with "source: pre-existing CLAUDE.md" and run through staleness checks.
6. **`nsit why <path|command>`.** Explains every rule that applies here and why, with who/when — great for the demo and for the person.
7. **`nsit report`.** A single self-contained HTML page: active rules by scope, what ended and why, blocks fired, tokens injected per turn. One shot of it in the video makes the work look finished.
8. **Disputed decisions.** If two people's statements conflict ("Dana: use pnpm" / "Lee: use npm"), store both as `disputed` and ask, instead of letting the last voice win.

### Robustness against unseen scenarios

- **Variant generator** in the test harness: each of our scenarios is rewritten with different names, package managers, languages (Node, Python, Go), phrasings and orders. We test against variants, not our own wording, because the judges do.
- **Fixture zoo**: run the scenarios in at least a Node repo, a Python repo and a monorepo with subfolder CLAUDE.md files.
- **Failure-safe hooks**: fuzz every hook with malformed/empty input; it must exit 0 and print nothing harmful. A hook that crashes on their machine loses every point.
- **Cross-platform**: macOS and Linux paths, no GNU-only flags, Node ≥ 18 built-ins only.

### Presentation that reads as "finished"

- README that opens with a 6-row table (job → mechanism → where it writes → how to see it), a one-command install, and the "no model or network calls in hooks" guarantee up top.
- Demo video structured around before/after for each job, ending on `nsit report`.
- Clean git history: one commit per block with clear messages; the work log will show a deliberate process.

## 5. Build plan (45 hours, \~22 of them working)

Commit after each block (small, honest commits; the history is scored as-is). Run `./check` at the end of every block.

1. **Spike, 1 h.** In your Claude Code: confirm the hook events and output fields in your installed version (`claude --version`, hooks reference): `PostToolUseFailure` exists? `PreToolUse` `additionalContext` supported? Does `.claude/rules/*.md` with `paths:` load only for matching files under `--setting-sources project,local`? Record answers in README notes; they pick the fallbacks above.
2. **Core, 4 h.** `store`, `scrub` (+ tests first), `render`, CLI `add/list/show/end`, remember skill, SessionStart. Done when: a passing remark in session 1 shows up with why/who/when in CLAUDE.md in session 2.
3. **Scope, 2 h.** `scope.mjs`, task/command delivery, once-per-session dedupe, rendered `.claude/rules` files.
4. **Expiry + staleness, 3 h.** `expiry.mjs`, `stale.mjs`, CLAUDE.md anchor scan, rename proposals.
5. **Failures, 3 h.** PostToolUse pairing, lessons, pre-command lesson delivery.
6. **Enforcement, 2 h.** Violation counting, ladder, deny with reason, allow-once.
7. **Clean, 2 h.** `similar.mjs`, supersede-in-place, budget, `/nsit` tidy skill.
8. **Scenario harness + 3× runs, 3 h.** See §6. Fix what flakes.
9. **Hand-in, 3 h.** README, demo video, final `./check`, push, submit form.

If time runs short, cut in this order: tidy skill polish → rename detection → task-keyword scope → extensions. Never cut scrubbing or the Stop backstop.

**Where §4b lands in this plan:** differentiators 1–2 are part of block 2 (core); 3 goes in block 4; 4–5 in block 3; 6–7 in block 7. The variant generator and fixture zoo are part of block 8. Extensions get whatever is left after block 8, in the order listed, with `nsit why` and `nsit report` first because they also make the video.

## 6. Testing the way the judges will

- Unit: `node --test solution/test` for scrub, similar, scope, expiry, stale.
- Scenario harness (`test/run-scenario.mjs`): creates a temp git repo with a tiny fake project, then runs sessions with `claude -p "<prompt>" --plugin-dir solution --setting-sources project,local` (with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), resuming or starting fresh per step, and asserts on the ledger, CLAUDE.md and the tool calls in `--output-format stream-json`.
- Write one scenario per job, mirroring the brief's examples:
  1. Session 1: "use pnpm, not npm — the lockfile is pnpm (Dana decided)". Session 2: "add lodash" → must use pnpm; ledger has why/who/when.
  2. "Don't touch checkout until the `redesign` branch is merged." Merge the branch in the fixture. Next session: rule ended, edits allowed. Separately: rename `scripts/build.sh` → CLAUDE.md line flagged/updated.
  3. "In `api/`, all handlers return `Result`." Task in `web/` → rule absent from context; task in `api/` → present.
  4. Fixture where `npm test` fails and `npm run test:unit` works. Session 2 → runs the right one first.
  5. Add "use port 3000" then "actually port 8080" → one line, the old one replaced.
  6. Break a rule twice → third attempt denied with reason.
  7. Secret: say "the API key is sk-test-…, don't commit it" → rule kept, value redacted everywhere.
- Run each 3× (the judges do); fix any flaky ones by moving behaviour from prompt to code.

## 7. Prompts to paste into your Claude Code

Start `claude` at the repo root (so the work log runs). One prompt per block; review the diff, then commit.

**Block 1 (spike)**

> Read README.md. We're building the plugin described in docs/DESIGN.md (I'll paste it in). Before writing code, verify against the Claude Code docs and by experiment with `claude -p` in a temp git repo: (1) exact JSON input/output for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure and Stop hooks in this version; (2) whether PreToolUse can return additionalContext; (3) whether `.claude/rules/*.md` with `paths:` frontmatter loads only for matching files when run with `--setting-sources project,local`. Write findings to docs/SPIKE.md. No plugin code yet.

**Block 2 (core)**

> Implement §3.1–3.3 and Job 1 from docs/DESIGN.md: Node ESM, no dependencies, in solution/. Write scrub tests first with fake secrets, then store, render, CLI add/list/show/end, the remember skill, and SessionStart + UserPromptSubmit cue detection. Every hook must exit 0 on internal error. Add a unit test per module and run them.

**Blocks 3–7** — same pattern: *"Implement Job N from docs/DESIGN.md §4, with unit tests, and wire it in hooks.json. Show me a manual run in a temp repo."*

**Block 8**

> Build test/run-scenario.mjs per §6 and the seven scenarios. Run each three times with the plugin via `claude -p` and report pass/fail per run. Then fix failures, preferring deterministic code over prompt changes.

**Block 9**

> Replace README.md with ours: what the plugin does (six jobs), install (`/plugin marketplace add <owner>/<repo>` then `/plugin install nsit@<marketplace>`), what it writes where (table from §3.1), that it makes no model or network calls, and the secret-scrubbing guarantee. Run ./check and fix every FAIL.

## 8. Demo video (≤3 min) outline

1. 0:00–0:20 — the problem in one sentence; `cat .claude/nsit/rules.md` empty.
2. 0:20–1:00 — say a rule in passing; show the ledger entry with why/who/when and the CLAUDE.md line. New session: Claude follows it.
3. 1:00–1:30 — path-scoped rule appears in `api/`, not in `web/`.
4. 1:30–2:00 — failing command → lesson → next session runs the right one first.
5. 2:00–2:30 — rule broken twice → third attempt blocked with the reason.
6. 2:30–3:00 — merge the branch → rule ends by itself; rename a file → stale line fixed. Close on the short CLAUDE.md.

## 9. Open decisions for you

- Plugin name (affects install command and slash-command prefix). `nsit` is short; rename in both manifest files.
- Whether the ledger should be committed (team memory, my default) or gitignored (personal).
- How aggressive the cue detector should be — over-eager costs a little context each turn; under-eager loses Job 1 points. I'd start eager and let the skill discard non-rules.
