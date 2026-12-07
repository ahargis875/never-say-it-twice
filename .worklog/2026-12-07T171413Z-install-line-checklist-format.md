# Install line in the checklist's format

**Their words:**

> Yes, fix it

**What I did:**

- I checked that `claude plugin install` has a `--marketplace <owner/repo>` option.
- In a throwaway config folder, I ran `claude plugin install nsit --marketplace ahargis875/never-say-it-twice` against the public repo. It added the marketplace, installed nsit 0.1.0 and enabled it. I tested the terminal form, not the `/plugin` form typed inside a session.
- The README's Install section now leads with `/plugin install nsit --marketplace ahargis875/never-say-it-twice`, as the kit's checklist writes it, and keeps the terminal and two-step forms below it.

**Files changed:** `README.md`, this entry.

**Where it stands:** done and committed. Not pushed.
