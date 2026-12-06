# luuna

Claude Code plugin for working through the [Luuna](https://github.com/luuna-ai/luuna) runtime (`lu`).

- **Live pane** (`/luuna`): runtime health and build, the registered project this folder belongs to, active runs (scouting, baselines, hands-off workflows) and recent ones. It refreshes every 15 seconds; `/luuna refresh` also prints a summary.
- **Status line**: `luuna <build> · N active`, with a note when a baseline runs in this checkout.
- **Baseline guard**: while a Luuna baseline runs in the current checkout, edits and git moves (commit, switch, reset, stash, pull, rebuilds) are refused, because any change fails the baseline ("checkout changed during the baseline").
- **Runtime context**: in a registered Luuna project, the model's system prompt carries the runtime's current state.
- **`mcp__luuna__status` tool**: the model reads the same state on demand.
- **`luuna-runtime` skill**: the workflow (adopt → baseline → scout → policy approval → hands-off → PR), how to read the runtime's refusals, and the dogfood rule.

Needs `lu` on `PATH` and a running Luuna runtime (`just lu-start`). Without them the plugin stays quiet.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install luuna --marketplace luuna-ai/claude-luuna
```

Answer `y` to add the marketplace, then choose a scope (user scope loads it in every session).

From a shell:

```
claude plugin install luuna --marketplace luuna-ai/claude-luuna
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `luuna-ai/claude-luuna`, then Add plugin.
