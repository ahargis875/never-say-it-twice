# nsit — Never say it twice

A Claude Code plugin that keeps one small, readable ledger of project rules. Every rule records what, why, who said it, when, where it applies and when it ends. Hooks capture rules as they are said, deliver each rule only where it applies, retire rules when they end, learn from failed commands and block a rule that keeps being broken.

**Status:** scaffold. The full design and build plan is in [docs/DESIGN.md](docs/DESIGN.md). This README will be replaced at hand-in.

## Layout

| Path | What |
| --- | --- |
| `solution/` | The plugin (`.claude-plugin/plugin.json`, `hooks/`, `bin/`, `lib/`, `skills/`, `commands/`, `test/`) |
| `.claude-plugin/marketplace.json` | Marketplace entry pointing at `./solution` |
| `try-plugin` | Runs Claude Code as the judges do: this plugin only, `--setting-sources project,local`, auto memory off |
| `check` | Hand-in checks: manifests, owner name, secret scan, unit tests |

## Develop

```sh
./try-plugin            # interactive session with the plugin
./try-plugin -p "hi"    # one-shot
./check                 # must print no FAIL before hand-in
```

The plugin makes no model or network calls and needs only Node ≥ 18.
