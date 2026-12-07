# Add an MIT license

**Their words:**

> Add an MIT LICENSE

**What I did:**

- I added the standard MIT license text as `LICENSE` at the top of the repo, with "Copyright (c) 2026 Normurod", the owner name already used in the plugin manifests.
- I set `"license": "MIT"` in `solution/.claude-plugin/plugin.json` and added a License section at the end of the README.
- `claude plugin validate solution` no longer warns about a missing license. Two warnings that matter only for publishing on claude.ai remain: files in `bin/` and no icon.
- Our `./check` passes, unit tests included, and the starter kit's check says "All good."

**Files changed:** `LICENSE`, `solution/.claude-plugin/plugin.json`, `README.md`, this entry.

**Where it stands:** done and committed. Waiting for the person to say whether to push.
