---
name: luuna-runtime
description: Drive development work through the Luuna runtime (`lu`): adopt or create tickets, scout plans, approve under a standing policy, follow hands-off runs to a pull request, and file every pain point. Use whenever work happens in a Luuna-registered repository, when the user mentions Luuna, lu, tickets, scouting, baselines, hands-off runs or the approval policy, or asks to run tickets "through the runtime".
---

# Working through the Luuna runtime

Luuna is a local runtime that takes a ticket to a pull request. Read-only scouts propose a plan. A standing policy, or a person, approves that plan's exact hash. A writer then implements it in a Luuna-owned worktree, with host permissions (native execution is not a sandbox). The required checks and an independent reviewer validate the result, bounded repairs fix it, and the runtime publishes a pull request. **Merging is always the developer's.** In a Luuna repository, do the work through the runtime, not around it.

## Start here

1. Call the `mcp__luuna__status` tool, or type `/luuna status`. It tells you:
   - whether the runtime is up, and which build;
   - which registered project this folder belongs to;
   - what **needs you** (plans to approve, failed or stopped runs), what is running or queued, and recent pull requests;
   - whether a baseline is running in this checkout.

   `/luuna` opens the same information as a live pane.
2. Run `lu prime` once per session. It prints open tickets, project expertise and the prompt workflow from the folder's `.luuna/` stores. `lu home` summarises every project. `lu` with no arguments opens the interactive workbench.
3. If the runtime is not answering, run `lu health`, which starts it through the launcher when one is configured. Then run `lu doctor`, which names a missing credential, Pi version or data folder. If `lu` is not installed, the plugin stays quiet, and the work can only use the `.luuna/` stores directly (last section).

## The loop, per ticket

```sh
lu tickets adopt [project] <issue>          # an existing Missions issue (or: lu tickets adopt [project] all)
lu tickets create [project] --title … --intent … --criterion …   # new work
lu baseline <project> <repository>          # required checks at the current base; must pass before any implement
lu scout <ticket> --scouts 3 --timeout 3600 --follow   # read-only scouts propose the next plan revision
lu approve-policy <plan> --json             # the standing policy approves it, or lists the failing rules
lu plan approve <plan> --acknowledge-hash <full hash> --approved-by <person> --hands-off   # when a person approves
lu run follow <run>                         # live events; hands-off goes implement → validate → review → repair → publish
lu run audit <run>                          # phases, gates, issues, record integrity
lu publication <run>                        # the pull request and what the runtime observed of it
```

- `[project]` defaults to the project whose checkout holds the current folder. Check `lu <command> --help` when in doubt: the help is generated from the runtime's own command map.
- Give `lu scout` a `--timeout` that covers the project's required checks, because it also becomes the plan's time budget.
- Approve only after reading the plan (`lu plan show <plan>`): its writer paths, criteria, base commit and budgets. The approval binds that exact hash.
- A hands-off approval publishes only when the project's manifest policy says `publish: automatic_pr`.
- Only a person writes the standing policy: `lu set-approval-policy <project> <file> --as <their name>`. Never write it under an agent's name, and never widen it without the person's word.
- Never edit files a run is writing. Runs work in their own worktrees; leave those alone.

## Before you change anything in a checkout

- **Is a baseline running here?** A baseline on a clean checkout runs *in* the checkout, and fails if anything tracked changes there. While one runs, do not edit, commit, switch branches, stash, install dependencies or restart the runtime. The plugin refuses those for you while one runs. Its guard is best effort: it reads the runtime a few seconds before judging, and judges shell commands by the folder they run in.
- **Is the checkout on the default branch?** Plans base on the checkout's HEAD, walked back past `.luuna/`-only commits. Off the default branch, plan creation is refused.

## Reading what the runtime tells you

These are current known issues, each with its Luuna ticket. Check `lu tickets show-issue <id>`: once one is closed, trust the runtime's own message instead.

| You see | It means | Do |
| --- | --- | --- |
| `lu approve-policy` prints "The runtime did not answer" (luuna-8e16) | the human formatter misreads a valid refusal | rerun with `--json`; `failing` names the rules |
| `failing: ["forbid"]` or `["allowed_paths"]` | the plan touches dependencies, lockfiles or paths the policy excludes | a person reviews it and approves with `--hands-off`, or the plan is narrowed |
| `Scouting refused: … active runs` (luuna-cc09) | the runtime caps concurrent runs, and scouting does not queue | wait for a run to finish and retry |
| a scout result `invalid` (luuna-aae9) | over-strict result validation | the run still settles if one scout is valid; rerun if none are |
| `workflow.hands_off_stopped` | hands-off gave up; the reason is on the event | read `lu run events <run>`, then `lu run repair <run>` or re-plan |
| `publication.failed` "could not read Username for https://github.com" (luuna-8fca) | an https remote, and the runtime's token was not applied | use an ssh remote, or wait for the fix; then `lu reconcile-publication <run>` |
| baseline failed with "checkout changed during the baseline" | something changed the checkout mid-run | leave the checkout alone and rerun the baseline |
| duplicate ticket ids after a pull (luuna-1e92) | `merge=union` kept both versions of a ticket edited on two branches | `lu tickets doctor --fix` keeps the newest copy and says which |
| tickets "vanished" after `git switch` (luuna-b643) | the ticket store is tracked per branch | switch back, or carry `.luuna/` changes across with a stash |

## Every pain point becomes a ticket

Whenever the runtime refuses, stalls, needs a person or surprises you, file it before working around it:

```sh
lu tickets new-issue --type bug --labels dogfood,<area> --title "<symptom>" --description "<run id, exact output, what you expected>"
```

Then fix it the same way, as a runtime ticket. Edit by hand only when the runtime cannot run at all (it does not build or start, or a bug blocks every run), and give each such case its own `dogfood` ticket that says why.

## When you are developing Luuna itself

In the Luuna repository, `lu` runs the runtime the launcher built from `~/.config/luuna/runtime.json`'s `target_dir`, not the repository's `target/`. After changing runtime code:

1. Rebuild through the launcher (`python3 ~/.config/luuna/launch.py build`, or `just lu-build` where the launcher's just recipes are installed).
2. Restart the runtime (`just lu-restart`).
3. Confirm that `lu health` shows a new build hash.

## Ticket and memory stores without the runtime

Verbs whose `--help` ends "No runtime needed" work on the current folder's `.luuna/` stores directly:
- `lu tickets ready|claim|update|close|doctor`
- `lu memory search|prime --files <path>|record`
- `lu prompts resolve|update|emit`

Never hand-edit `.luuna/*.jsonl`.
