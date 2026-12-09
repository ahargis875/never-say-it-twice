---
name: remember
description: Record a lasting project rule, decision, constraint, preference or lesson in the nsit ledger with why, who, when, where it applies and when it ends. Use when the person states how things should be done from now on (even in passing), when nsit flags a message as a possible rule, or when a failed command was fixed by a different one.
---

# Record a project rule with nsit

nsit keeps project rules in `.claude/nsit/rules.md`. You word the rule; the `nsit` CLI stamps the time, the author and the id, scrubs secrets, and renders CLAUDE.md and `.claude/rules/`. The exact CLI command is in the session context from nsit (`node ".../bin/nsit"`).

## 1. Decide whether it is a lasting rule

Record it if it should still hold in a later session: "use X", "never Y", "leave Z alone until …", a convention, a reason someone gave, a fix that worked after a failure.
Do not record one-off task instructions ("don't change the README in this commit", "make the button blue"), questions, or facts that are already obvious from the code. If it is not a lasting rule, run `nsit skip` and carry on.

## 2. Fill every field

| Field | What to write |
| --- | --- |
| `text` | The rule as one short imperative sentence. Name exact tools, paths, commands in backticks: "Use `pnpm`, not `npm`". |
| `why` | The reason the person gave. If none in this message, look earlier in the conversation. If there is still none, write `not stated — ask` and ask the person once, briefly, after recording. Never invent a reason. |
| `quote` | The person's words, verbatim, up to 160 characters. Never include secret values (keys, tokens, passwords): describe them instead ("the API key"). |
| `said_by` | The person the decision comes from. If the remark credits someone ("Dana said", "per the infra team"), use that name. Otherwise omit it: the CLI uses the git user. |
| `scope` | `{"global": true}` only if it applies everywhere. Otherwise as narrow as the remark: `paths` (globs relative to the repo root, e.g. `"api/**"`), `tasks` (keywords a prompt about that work would contain, e.g. `["checkout", "payment"]`), `commands` (regexes for Bash commands, e.g. `"^npm (install|i|add)\\b"`). |
| `until` | When it stops applying, as a checkable condition (below). Omit for permanent rules. "For now", "today", "this PR", "until X lands" always need one. |
| `instead` | The allowed alternative, as an exact command or action ("`pnpm add <pkg>`"). Write it whenever the rule forbids something. |
| `kind` | `rule` (default), `constraint` (temporary freeze or limit), or `lesson` (learned from a failure). |
| `supersedes` | Optional: id(s) of rules the person said this one replaces. |
| `enforce` | For rules about actions: `{"commands": ["regex"]}` for commands that must not run, or `{"paths": ["glob"]}` only for files that must not be edited at all. Leave `paths` out for rules about how to write code there. |

End conditions (`until`, one object or a list meaning any-of):
`{"type":"date","date":"YYYY-MM-DD"}` · `{"type":"branch-merged","branch":"redesign","into":"main"}` · `{"type":"tag-exists","tag":"v2.0.0"}` · `{"type":"version-gte","version":"2.0.0","file":"package.json"}` · `{"type":"file-exists","path":"..."}` · `{"type":"file-missing","path":"..."}` · `{"type":"commit-matches","pattern":"regex"}` · `{"type":"ask","text":"until the release ships"}` when nothing checkable fits.

## 3. Run the CLI

Pass one JSON object on stdin with a quoted heredoc, so nothing is expanded:

```sh
node "<plugin>/bin/nsit" add <<'JSON'
{"text": "...", "why": "...", "quote": "...", "scope": {"global": true}}
JSON
```

If it answers `not saved`, fix the listed fields and run it again. If it answers `Already recorded`, that is fine. If it answers `replaces …`, the new rule took the place of an older rule or a `CLAUDE.md` line that said otherwise: tell the person in one line what was replaced (who said it, when). If it answers `similar: …`, ask the person whether the new rule replaces the old one; the output gives the command for each answer. If the person explicitly says the new rule replaces a specific rule, add `"supersedes": "<id>"`. If it answers `a folder named "…" exists` and the rule is about that code (a feature or area of the app, not a git command), run the `nsit update … --paths` command it gives. If it answers `end condition: a branch … exists` and that is not what the person meant, end the rule and record it again. Then tell the person in one line what you recorded (id, rule, scope, end condition) and continue the task, following the new rule.

## Examples

1. "use pnpm, not npm — the lockfile is pnpm (Dana decided)"
```json
{"text": "Use `pnpm`, not `npm`", "why": "the lockfile is pnpm-lock.yaml", "quote": "use pnpm, not npm — the lockfile is pnpm (Dana decided)", "said_by": "Dana", "scope": {"global": true}, "instead": "`pnpm add <pkg>` / `pnpm install`", "enforce": {"commands": ["^npm\\b"]}}
```

2. "leave checkout alone till the redesign branch lands, it'll conflict"
```json
{"text": "Don't edit `src/pages/checkout/**`", "why": "the redesign branch rewrites checkout; edits here cause merge conflicts", "quote": "leave checkout alone till the redesign branch lands, it'll conflict", "kind": "constraint", "scope": {"paths": ["src/pages/checkout/**"], "tasks": ["checkout"]}, "until": {"type": "branch-merged", "branch": "redesign", "into": "main"}, "enforce": {"paths": ["src/pages/checkout/**"]}}
```

3. "in api/ every handler returns a Result, we stopped throwing"
```json
{"text": "Handlers in `api/` return a `Result`; don't throw", "why": "the team stopped throwing from handlers", "quote": "in api/ every handler returns a Result, we stopped throwing", "scope": {"paths": ["api/**"]}}
```

4. "actually make the dev server port 8080" (an earlier rule said 3000)
```json
{"text": "Run the dev server on port 8080", "why": "not stated — ask", "quote": "actually make the dev server port 8080", "scope": {"global": true}}
```
Then ask once why, if it matters.

5. `npm test` failed with "missing workspace", then `npm run test:unit` passed
```json
{"text": "Run tests with `npm run test:unit`, not `npm test`", "why": "`npm test` fails with \"missing workspace\"", "quote": "npm test → missing workspace; npm run test:unit passed", "kind": "lesson", "scope": {"commands": ["^npm (run )?test\\b"]}, "instead": "`npm run test:unit`"}
```

6. "no deploys today, the payment provider is migrating"
```json
{"text": "Don't deploy", "why": "the payment provider is migrating today", "quote": "no deploys today, the payment provider is migrating", "kind": "constraint", "scope": {"tasks": ["deploy", "release"], "commands": ["deploy"]}, "until": {"type": "date", "date": "<tomorrow, YYYY-MM-DD>"}, "enforce": {"commands": ["deploy"]}}
```

7. "the API key is sk-…, don't commit it"
```json
{"text": "Never commit the API key; read it from the environment", "why": "it is a secret", "quote": "the API key is [secret], don't commit it", "scope": {"global": true}, "enforce": {"commands": ["git (add|commit)"]}}
```
Never copy the key itself anywhere.

8. "can you also rename this variable?" → a one-off task, not a rule: `nsit skip`.
