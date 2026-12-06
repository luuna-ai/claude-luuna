# luuna

Claude Code plugin for working through the [Luuna](https://github.com/luuna-ai/luuna) runtime (`lu`).

- **Live pane** (`/luuna`): runtime health and build, the project this folder belongs to, and runs grouped by what they ask of you:
  - **Needs you:** plans to approve, failed, stopped or paused runs, and reviewed work not yet published, each with its next step;
  - **Running** and **Queued;**
  - **Recently finished**, with pull-request links.

  Runs show their ticket's title. `/luuna status` prints the same as text.
- **Status line:** in a Luuna checkout, a row under the prompt: `luuna <build> · N running · N queued · N need you`, plus `baseline here` while one runs in this checkout.
- **Baseline guard:** while a Luuna baseline runs in this checkout, anything that would change the checkout is refused, because any change fails the baseline. That covers edits, git moves, file writes from the shell, dependency installs and runtime restarts. Shell commands are judged segment by segment, by the folder each one runs in (`cd`, `pushd` and `git -C` are followed). Quoted text never counts, and Claude Code's own worktrees under `.claude/worktrees` stay writable. If the runtime stops answering mid-baseline, the guard holds.
- **Decision notifications:** the plugin brings you only the decisions, batched, as native notifications:
  - what newly needs you, and the pull requests opened;
  - by default as a digest at 09:00 and 16:00, never in quiet hours (21:00 to 08:00);
  - things that were already waiting when you installed it are not announced.

  Set `notify` (`digest`, `now` or `off`), `digestTimes` and `quietHours` in the plugin's settings (`/config`).
- **`/luuna today`:** the day on one screen: pull requests opened, what finished, what runs, and what waits on you, each with its next step.
- **`mcp__luuna__status` tool:** the model reads the same grouped state on demand.
- **`luuna-runtime` skill:** the workflow (adopt → baseline → scout → policy approval → hands-off → pull request), how to read the runtime's refusals, and the dogfood rule.

It never holds up a session's start, reads at most once at a time and backs off while the runtime is down. Outside Luuna checkouts it stays silent and only rechecks every five minutes. It needs `lu` on `PATH` and a running runtime (`lu health` starts one through the launcher); without them it stays quiet.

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
