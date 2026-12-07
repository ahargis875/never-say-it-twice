---
name: tidy
description: Keep the project's instructions short and consistent with nsit — merge duplicate rules, settle contradictions, move CLAUDE.md lines that only concern one folder into scoped rules, and stay within the CLAUDE.md budget. Use when the person asks to clean up, tidy or review the rules or CLAUDE.md, when `nsit add` reports a similar rule, or when `nsit check` reports tidy proposals.
---

# Tidy the project's instructions with nsit

The exact CLI command is in the session context from nsit (`node ".../bin/nsit"`); below it is written `nsit`.

## 1. Get the proposals

Run `nsit tidy`. It compares every active rule with every other rule and with each instruction line people wrote in any `CLAUDE.md`. It reports:

| Proposal | What it means | Fix |
| --- | --- | --- |
| Duplicate | Two rules say the same thing | `nsit merge <older> <newer>` (keeps the older id, adds up confirmations) |
| Conflict | Two rules disagree (one prefers what the other rules out, different values, or one forbids what the other allows) | Ask the person which holds, then `nsit merge <keep> <drop>` |
| CLAUDE.md line repeats / contradicts a rule | Same or opposite instruction in two places | `nsit drop-line <file>:<line>` (for a contradiction, only after the person confirms the rule holds) |
| Line only concerns one folder | A root `CLAUDE.md` line whose paths are all under one folder | `nsit adopt CLAUDE.md:<line> --paths "<folder>/**"`: it becomes a scoped rule loaded only there |
| Over budget | More than 25 global rules; the lowest-weight ones are left out of `CLAUDE.md` | Merge duplicates, or end or narrow rules that do not apply everywhere |

## 2. Apply

- Duplicates, repeated lines and folder-only lines: apply directly; they change no meaning.
- Contradictions: never pick a side yourself. Show the person both, with who said each and when (`nsit show <id>`), and ask one short question: "Rule r-1 says X (Dana, 4 Dec, because Y); r-2 says Z (Sam, 6 Dec). Which holds?" Then apply their answer.
- Never edit `.claude/nsit/rules.md` or the nsit block in `CLAUDE.md` by hand; the CLI regenerates them.
- Removed lines and replaced rules stay in `.claude/nsit/archive.md` with the reason; `nsit restore <id>` brings one back.

## 3. Report

Tell the person in a few lines what changed: merged ids, removed or moved lines, and any question still open.

## When adding a rule

`nsit add` already does this for the new rule: an exact or near duplicate is confirmed instead of added; a rule that contradicts an older rule or a `CLAUDE.md` line replaces it (archived, with the reason). Tell the person in one line what was replaced. If `add` reports `similar:`, decide with the person whether the new rule replaces the old one (`nsit merge <new> <old>` or `nsit drop-line <file>:<line>`) or both hold.
