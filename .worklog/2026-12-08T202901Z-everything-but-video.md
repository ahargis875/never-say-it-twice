# Everything except the video

**Their words:**

> do others except video

> Try again

**What I did:**

- Plain-fact rules: added general cues ("we're a Go shop", "all timestamps are stored as …", more "we squash / vendor / ship …" verbs, "we / in our project" markers in Russian, Turkish, Korean, Polish, Italian and Portuguese). There were no new false flags on the earlier sets.
- A helper agent wrote a fresh blind set of 160 messages and pairs; it told me it read no other files. I scored it once and did not tune on it: 37 of 60 rules noticed, 8 of 60 non-rules flagged, 28 of 40 pairs right. Plain facts with no marker remain the limit.
- "Mock the database" vs "hit a real database, never mocks" is now a conflict; fake and stub count as mock.
- New extension: nsit tracks, outside the repo, when each scoped rule last applied. At session start it asks about rules idle for 20 sessions and 30 days, and `nsit unused` lists them. Nothing is retired without the person.
- `./check` now also runs the starter kit's checks: plugin validation, README, the work-log block, entries committed, nothing private.
- Django (7,105 files, 35,175 commits): session start about 1.1 s first, 0.6 s after, other hooks about 60 ms, no false warnings. I deleted the clone afterwards.
- The full 3× sweep hit Claude Code's 5-hour usage limit partway. Sonnet passed all 66 runs that ran; no Opus or Haiku run got through. I changed the scenario runner to report a limit hit as "not run" and stop, rather than counting it as a failure. On "Try again" I started the runs that did not happen; they are still running.

**Files changed:** `solution/lib/cues.mjs`, `solution/lib/similar.mjs`, `solution/lib/usage.mjs` (new), `solution/lib/hooks.mjs`, `solution/lib/cli.mjs`, `solution/test/usage.test.mjs` (new), `check`, `test/run-scenario.mjs`, `README.md`, this entry.

**Where it stands:** not finished. Code committed; the re-run of the sweep is still going, and nothing is pushed yet.
