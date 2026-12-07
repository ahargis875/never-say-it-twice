# Test on a large real repo, and fixes

**Their words:**

> Yes, test it

**What I did:**

- I cloned `facebook/react` (7,303 files, 21,842 commits, with its own `CLAUDE.md` files) into a temporary folder, added seven rules, and timed every hook the way Claude Code runs it.
- Found: session start took 18–29 s, over its 15 s timeout, so on a big repo Claude Code would kill it. A profile showed the `CLAUDE.md` scan re-ran the git rename search and a `git grep` for every single line.
- Fixed: one shared cache per run; a rename search bounded to the last 300 commits; one batched `git grep` for all names; an unchanged `CLAUDE.md` scan is reused (the cache is scrubbed of secrets); a 6 s time budget. Session start now takes about 1.4 s the first time and 0.4 s after; the other hooks take 60–75 ms.
- Found next: 23 false "out of date" warnings on React's `compiler/CLAUDE.md` (scripts from its own `package.json`, paths relative to a sub-package, code like `identifier.id`, a slash command). Fixed all four cases; it now reports none. A real rename I made in the clone was still fixed in both a rule and a `CLAUDE.md` line.
- I ran three real Claude sessions there with only the plugin loaded. There were no hook errors; a rule said in passing was recorded, followed in the scheduler package and left out of react-dom work. A branch switch in my script failed, so this ran on my test branch; session 3's file had been renamed there, and Claude correctly said so.
- Added unit tests for the reuse, scrubbing and nested `CLAUDE.md` cases; `./check` passes. The stale, scope and long scenarios passed on Sonnet (6/6). I added the results to the README and deleted the React clone.

**Files changed:** `solution/lib/git.mjs`, `solution/lib/stale.mjs`, `solution/lib/maintain.mjs`, `solution/test/stale.test.mjs`, `README.md`, this entry.

**Where it stands:** done and committed. Not pushed.
