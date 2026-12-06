---
name: luuna-runtime
description: Drive development work through the Luuna runtime (`lu`): adopt or create tickets, scout plans, approve under a standing policy, follow hands-off runs to a pull request, and file every pain point. Use whenever work happens in a Luuna-registered repository, when the user mentions Luuna, lu, tickets, scouting, baselines, hands-off runs or the approval policy, or asks to run tickets "through the runtime".
---

# Working through the Luuna runtime

Luuna is a local runtime that takes a ticket to a reviewed pull request: scouts propose a plan, a standing policy (or a person) approves its exact hash, a sandboxed writer implements it in its own worktree, required checks and an independent reviewer validate it, bounded repairs fix it, and the runtime publishes a PR. **Merging is always the developer's.** In a Luuna repository, the work goes through the runtime, not around it.

Call the `mcp__luuna__status` tool first: it says whether the runtime is up, which project this folder is, what is running, and whether a baseline is running in this checkout. The `/luuna` command opens a live pane with the same information.

## The loop, per ticket

```sh
lu tickets adopt <project> <issue>          # an existing Missions issue (or: lu tickets adopt <project> all)
lu tickets create <project> --title … --intent … --criterion …   # new work
lu baseline <project> <repository>          # required checks at the current base; must pass before any implement
lu scout <ticket> --scouts 3 --timeout 3600 --follow   # read-only scouts propose the next plan revision
lu approve-policy <plan> --json             # the standing policy approves it, or lists the failing rules
lu plan approve <plan> --acknowledge-hash <full hash> --approved-by <person> --hands-off   # when a person approves
lu run follow <run>                         # live events; hands-off goes implement → validate → review → repair → publish
lu run audit <run>                          # phases, gates, issues, record integrity
lu publication <run>                        # the PR URL and CI observation
```

- `--timeout` on `lu scout` also becomes the plan's time budget; the default 600 s is shorter than most required test suites.
- Approve only after reading the plan (`lu plan show <plan>`): writer paths, criteria, base commit and budgets. The approval binds that exact hash.
- A hands-off approval publishes only when the project's manifest policy is `publish: automatic_pr`.
- Only a person writes the standing policy: `lu set-approval-policy <project> <file> --as <their name>`. Never write it under an agent name, and never widen it without the person's word.

## Before you start

- **Is the runtime the build you think it is?** `lu` runs binaries from `~/.cache/luuna/launcher-target`, never the repo's `target/`. After changing runtime code: `python3 ~/.config/luuna/launch.py build`, then `just lu-restart`, then confirm `lu health` shows a new build hash.
- **Is the checkout on the default branch?** Plans base on the checkout's HEAD (walked back past `.luuna/`-only commits). Off the default branch, plan creation is refused.
- **Is a baseline running here?** A baseline on a clean checkout runs *in* the checkout and fails if anything changes there: no edits, commits, branch switches or rebuilds until it settles. The luuna plugin refuses those for you while one runs.

## Reading what the runtime tells you

| You see | It means | Do |
| --- | --- | --- |
| `lu approve-policy` prints "The runtime did not answer" | the human formatter misreads a valid refusal | rerun with `--json`; `failing` names the rules |
| `failing: ["forbid"]` or `["allowed_paths"]` | the plan touches dependencies, lockfiles or paths the policy excludes | a person reviews it and approves with `--hands-off`, or the plan is narrowed |
| `Scouting refused: … four active runs` | the runtime runs at most four at once | wait and retry; scouting does not queue |
| a scout `invalid` ("quote holds a control character", "not a relative path") | over-strict result validation | the run still settles if one scout is valid; rerun if none are |
| `workflow.hands_off_stopped` | hands-off gave up; the reason is on the event | read `lu run events <run>`; `lu run repair <run>` or re-plan |
| `publication.failed` "could not read Username for https://github.com" | the remote is https and the token was not applied | an ssh remote publishes; then `lu reconcile-publication <run>` |
| baseline failed, "checkout changed during the baseline" | something edited the checkout mid-run | rerun the baseline and leave the checkout alone |
| duplicate ticket ids after a pull (`lu tickets doctor`) | `merge=union` kept both versions of an edited ticket | `lu tickets doctor --fix` keeps the newest and says which |
| tickets "vanished" after `git switch` | the ticket store is git-tracked per branch | switch back, or carry `.luuna/` changes with a stash |

## Every pain point becomes a ticket

Whenever the runtime refuses, stalls, needs a person or surprises you, file it before working around it:

```sh
lu tickets new-issue --type bug --labels dogfood,<area> --title "<symptom>" --description "<run id, exact output, what you expected>"
```

Then fix it the same way, as a runtime ticket. Hand edits are for when the runtime cannot run at all (it does not build or start, or a bug blocks every run), each with its own `dogfood` ticket saying why.

## Ticket and memory stores without the runtime

`lu tickets …`, `lu memory …`, `lu prompts …` and `lu intent …` verbs whose `--help` ends "No runtime needed" work on the current folder's `.luuna/` store directly:
`lu tickets ready|claim|update|close|doctor`, `lu memory search|prime --files <path>|record`, `lu prompts resolve|update|emit`. Never hand-edit `.luuna/*.jsonl`.
