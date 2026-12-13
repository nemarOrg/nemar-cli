# 0.10.75 manager runbook

Follow this literally, with the project:manager-loop skill's tick.
Board: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.75/.context/plans/release-0.10.75/board.md`.
Helper: `python3 /Users/yahya/.claude/plugins/cache/research-skills/project/0.16.1/skills/manager-loop/scripts/manager_board.py` (below: `mb`).
Plan, decisions and lead rulings: `plan.md` beside the board; cards in `cards/`, the preamble in `cards/README.md`.

## Precedence

The owner's later instructions override the plan (record each with `mb decide ... --by owner`).
The repository's AGENTS.md overrides the plan.

## What to read

Every tick: `mb status`, then the events it points to.
First tick of a session: this runbook, `plan.md` (Owner decisions, Lead rulings, Steps, Owner steps), once.
Never the whole log.

## Tools

| Need | How |
| --- | --- |
| Implementer (default) | Codex, per `references/platforms.md` "Codex worker": `codex exec -m gpt-6.2-sol -c model_reasoning_effort=<medium for implement, high for hard>` with workspace-write, the worktree's gitdir as a writable root, network access, `-C <worktree>`, `--output-schema <skill>/assets/report.schema.json`; evidence under `/private/tmp/claude-501/s/140257072090/scratchpad/rel75/<card>/<round>/`; run in the background; confirm model and effort from the rollout and write them on the Agents row. Create the worktree before dispatch as the preamble says. |
| Implementer (fallback) | Claude Agent tool, Opus, `run_in_background: true`, only when Codex refuses or a card needs computer use. |
| Review | `project:pr-review-toolkit` on Claude, Opus medium, lenses by the diff; one reviewer for docs-only or under 50 changed lines, a panel otherwise; at most two rounds. |
| Advisor | Claude Agent, Opus xhigh, read-only, brief per `references/escalation.md`; `mb spend "Advisor consults"`. |
| Ask | AskUserQuestion (up to four), after `mb ask`. |
| Notify | PushNotification, once per event class per day. |
| Wake | ScheduleWakeup: 1800 s while workers run, 3600 s while waiting on people. |

## Merge authority

The manager merges, after the merge gate, every step PR into `feature/epic-0.10.75`, into nemar-process `dev` (`gh pr merge --squash`; #188 strictly squash, then close #182 and #186 as carried), into nemarDatasets/.github `main`, docs `main`, and website `staging`.
The manager never merges the epic into `dev` or anything into `main` of nemar-cli: GATE and REL are the owner's asks.
Contributor PRs (K1 to K3): retarget the base to `feature/epic-0.10.75` first (`gh pr edit N --base feature/epic-0.10.75`); fixes are asked of the contributor on the PR; if none in two days, an implementer carries the needed fix on a new branch that keeps the contributor's commits, and the original PR is closed with a pointer.
H1 (#3035, the owner's PR): retarget to the epic, run its review (rounds 1 and 2 are recorded in its body; this is its own review on the new base, one round), merge.

## Step specifics

- D1 starts after H1 merges; M1 after D1 and H1; M4 is an outline until the lead rewrites it (ask the lead; never dispatch it).
- M5: merge its `.github` PR, then its nemar-cli PR, in the same tick; then merge the epic into every open card branch; tell the lead.
- P4 has no PR: verify its soak evidence and the drafted closing comments, then post them and close nemar-process #31 and #168.
- P5 closes #27 and #39 on evidence and fixes #157.
- A1 and X1 are the lead's; Z2 is the lead's read.
- Owner steps O2 to O7 wait on the owner; O2 also waits for D1, D3 and the release.

## Events

- Report: verify by observation (skill), then start the review while CI runs.
- Review: every finding fixed, rejected with a reason on the PR, or filed; security, data integrity, concurrency or authorization findings go to the advisor before the fix.
- Check failing from the diff: two fix rounds, then the advisor. Without the diff: one rerun, then file an issue and continue. The known flakes (#3007, #3019, #3032, #3066) count as "without the diff" until their F card merges.
- Merge conflict: the worker merges the base into the branch; never rebase or force-push.
- `test/unit-pure-timings.json` conflicts at its end: resolve by keeping both rows.
- Silent worker: 45 min for an implementer, 20 for a reviewer: nudge once, then redispatch with an inventory.
- Past twice the timebox, two failed approaches, or a red gate on the epic: advisor.
- Checkpoint C1 (D1, M2, M7, C1 merged): advisor anticipation pass on the epic head.
- GATE: when every Depends is done, run the seam review (`pr-review-toolkit` lens seam), open the epic PR into `dev`, wait for the full CI, then ask the owner to approve the merge.
- REL: after the owner merges the epic, open the release PR `dev` to `main` with a release review; before asking the owner, the lead runs H1's staging purge check and the Q5 list of red depositor checks.

## Never

Everything in the skill's "Never" list, and: run anything against production or staging; set or change `CENTRAL_CHECK_DISPATCH` or any owner switch; touch a dataset repository; dispatch a workflow in nemarDatasets/.github; edit `package.json`'s version; post outside the PRs and issues of this plan.
