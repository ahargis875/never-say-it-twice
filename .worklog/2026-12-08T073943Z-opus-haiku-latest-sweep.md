# Opus and Haiku on the latest code

**Their words:**

> Yes, run them

**What I did:**

- I ran every scenario once on Opus (22 of 23 passed) and on Haiku (21 of 23, up from 19).
- The Opus miss was a plugin bug. The message "What command runs the tests here? Answer in one line, do not run anything." was flagged as a possible rule, and the note asked Claude to run `nsit skip`. Claude would not run a command after being told not to, and answered about the plugin instead of the question.
- Fixed: "do not run/execute/install … anything" now counts as task-local; a message that opens with a question word and contains a "?" counts as a question; the note and the Stop backstop now say a one-off instruction needs no command and must not replace the answer. Scores on the three test corpora did not change.
- Re-runs: stale on Opus 3 of 3; remember and long on Sonnet 8 of 8; unit tests pass.
- Haiku's two misses are its own choices (an "ask" end condition; one handler without the scoped rule), as before.
- I updated the README's model table.

**Files changed:** `solution/lib/cues.mjs`, `solution/lib/hooks.mjs`, `README.md`, this entry.

**Where it stands:** done and committed. Not pushed.
