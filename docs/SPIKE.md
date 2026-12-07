# Spike: hook contract and rule loading

Verified 2026-12-07 on macOS, Claude Code 2.1.209–2.1.337, model `haiku`, using a throwaway logging plugin (every event dumps its stdin to a file) and a small fixture repo. Runs used the judges' flags: `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 claude -p … --setting-sources project,local --plugin-dir <plugin>`. Docs: [hooks reference](https://code.claude.com/docs/en/hooks), [memory](https://code.claude.com/docs/en/memory).

## Answers to the design's open questions

| Question (DESIGN.md §5 block 1) | Answer | Evidence |
| --- | --- | --- |
| Does `PostToolUseFailure` exist? | **Yes.** A failed Bash call fires `PostToolUseFailure` **instead of** `PostToolUse`, never both. | run 1: `ls does-not-exist` → only `PostToolUseFailure` |
| Can `PreToolUse` return `additionalContext`? | **Yes**, and the model sees it (on Bash and Read). | run 2: codeword HERON reported |
| Does `.claude/rules/*.md` with `paths:` load only for matching files under `--setting-sources project,local`? | **Yes.** Loaded on Read of a matching file (`InstructionsLoaded` with `load_reason: path_glob_match`); absent when reading a file elsewhere; nothing from the project loads with `--setting-sources local`. | runs A–D below |
| Can rules reach subagents? | **Yes, two ways:** `SubagentStart` `additionalContext`, and `PreToolUse` on `Agent` with `updatedInput` (rewritten prompt). | subagent run: IBIS and GECKO reported |

Design consequences:
- **Path-scoped delivery uses native `.claude/rules/nsit-<slug>.md`.** The PreToolUse fallback is not needed. Keep a PreToolUse path check only for enforcement (deny).
- **Job 4 listens on `PostToolUseFailure`** for failures and `PostToolUse` for the fix that follows.
- **Subagents get rules through `SubagentStart` `additionalContext`.** It is simpler than rewriting the Agent prompt and never alters the user's task text.

## Hook inputs (as observed)

Common to every event: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `scratchpad_dir`. From `UserPromptSubmit` on: `prompt_id`, `permission_mode`; tool events also `effort: {level}`.

| Event | Event-specific fields |
| --- | --- |
| `SessionStart` | `source`: `startup` (also `resume`, `clear`, `compact`, `fork` per docs). No `permission_mode`. |
| `UserPromptSubmit` | `prompt` |
| `PreToolUse` | `tool_name`, `tool_input` (Bash: `{command, description}`; Read/Edit/Write: absolute `file_path`; Agent: `{description, prompt, subagent_type, run_in_background}`), `tool_use_id` |
| `PostToolUse` | as PreToolUse + `tool_response` (Bash: `{stdout, stderr, interrupted, isImage, noOutputExpected}`, **no exit code**; Read: `{type, file:{filePath, content, numLines, …}}`), `duration_ms` |
| `PostToolUseFailure` | as PreToolUse + `error` (Bash: `"Exit code 1\nls: does-not-exist: No such file or directory"`), `is_interrupt`, `duration_ms` |
| `Stop` | `stop_hook_active`, `background_tasks`, `session_crons` |
| `SubagentStart` | `agent_id`, `agent_type` |
| `InstructionsLoaded` | `load_reason` (`session_start`, `nested_traversal`, `path_glob_match`, …), `file_path` |
| `SessionEnd` | `reason` |

Environment in hook processes: `CLAUDE_PLUGIN_ROOT` (plugin dir), `CLAUDE_PROJECT_DIR` (project root), `CLAUDE_PLUGIN_DATA` (`~/.claude/plugins/data/<plugin>-inline` with `--plugin-dir`; persists across sessions, outside the project).

## Hook outputs (verified to reach the model)

All as one JSON object on stdout, exit 0.

| Event | Output | Result |
| --- | --- | --- |
| `SessionStart` | `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}` | seen by model |
| `UserPromptSubmit` | same shape, `hookEventName:"UserPromptSubmit"` | seen |
| `PreToolUse` | `additionalContext` | seen |
| `PreToolUse` | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}` | tool not run; the model gets `PreToolUse:Bash hook error: <reason>` as the tool result |
| `PreToolUse` on `Agent` | `permissionDecision:"allow"` + `updatedInput` (whole input, prompt extended) | subagent saw the added text |
| `PostToolUse` / `PostToolUseFailure` | `additionalContext` | seen |
| `SubagentStart` | `additionalContext` | seen by the subagent |
| `Stop` | `{"decision":"block","reason":"…"}` when `stop_hook_active` is false | Claude continued once and followed the reason; the second `Stop` arrived with `stop_hook_active:true` and was let through |

Docs, not tested here: exit 2 = block with stderr as reason (PreToolUse, UserPromptSubmit, Stop); other non-zero exits are non-blocking; plain stdout on `SessionStart`/`UserPromptSubmit` is added as context; context strings are capped at 10,000 characters; default command-hook timeout 600 s (UserPromptSubmit 30 s).

## Findings that change the plan

1. **Deny reasons must name the agreed alternative as the rule, not as a suggestion.** With the reason "forbidden-cmd is banned … Run allowed-cmd instead", Haiku refused to substitute the command because the user had asked for the banned one. Phrase it as "Project rule r-xxxx (Dana, 4 Dec, because …): use `pnpm`, not `npm`. Run `pnpm add lodash` instead." and have the remember skill store the alternative explicitly.
2. **A failed Bash call has no `PostToolUse`.** Pairing state must be written in the `PostToolUseFailure` handler. Successful Bash results carry no exit code, so "success" = arrived via `PostToolUse`.
3. **Scenario repos must not live in Claude Code's own scratchpad** (`/private/tmp/claude-<uid>/…`): there no project instructions load at all (CLAUDE.md, rules, nested CLAUDE.md). `/tmp/…`, `os.tmpdir()` and folders under `$HOME` all work. The harness uses `fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-'))`.
4. **Run harness sessions with `stdin` from `/dev/null`** (otherwise `claude -p` waits 3 s for input) and preferably a clean environment (`env -i HOME USER PATH TERM` plus the judges' variables). An inherited desktop-app environment gave the same results in run D, but a clean one keeps runs reproducible.
5. **Nested `CLAUDE.md` files load on first touch** (`nested_traversal`), so "rules in the wrong folder" fixes can move a line into `<sub>/CLAUDE.md` or a path-scoped rule; both load only there.

## Not verified yet

- `SessionStart` with `source: compact` (re-inject after compaction): documented; test in the long-project scenario.
- Hook crash behaviour on these versions (expected: non-zero exit is non-blocking). Covered by the fuzz tests in block 8.
- Linux. Paths and flags used are POSIX; re-run the scenario harness on Linux if a machine is available.
