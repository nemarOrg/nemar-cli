# 0.10.76 manager runbook

Follow this literally, with the project:manager-loop skill's tick.
Board: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.76/.context/plans/release-0.10.76/board.md`.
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
| Implementer (default) | Codex, per `references/platforms.md` "Codex worker": `codex exec -m gpt-6.2-sol -c model_reasoning_effort=<medium for implement, high for hard>` with workspace-write, the worktree's gitdir as a writable root, network access, `-C <worktree>`, `--output-schema <skill>/assets/report.schema.json`; evidence under `/private/tmp/claude-501/s/225955690390/scratchpad/rel76/<card>/<round>/`; run in the background; confirm model and effort from the rollout and write them on the Agents row. Create the worktree before dispatch as the preamble says. |
| Implementer (fallback) | Claude Agent tool, Opus, `run_in_background: true`, only when Codex refuses or a card needs computer use. |
| Review | `project:pr-review-toolkit` on Claude, Opus medium, lenses by the diff; one reviewer for docs-only or under 50 changed lines, a panel otherwise; at most two rounds. |
| Advisor | Claude Agent, Opus xhigh, read-only, brief per `references/escalation.md`; `mb spend "Advisor consults"`. |
| Ask | AskUserQuestion (up to four), after `mb ask`. |
| Notify | PushNotification, once per event class per day. |
| Wake | ScheduleWakeup: 1800 s while workers run, 3600 s while waiting on people. |

## Merge authority

The manager merges, after the merge gate, every step PR into `feature/epic-0.10.76` (squash), and the nemarDatasets/.github `main` and nemar-process `dev` PRs that a card names (C3, R1, P1), by `gh pr merge --squash`.
The manager never merges the epic into `dev` or anything into `main` of nemar-cli: GATE and REL are the owner's asks.

## Contributor PRs (K steps)

- First tick: retarget every K PR still open to `feature/epic-0.10.76` (`gh pr edit N --base feature/epic-0.10.76`).
- Fixes are asked of the contributor on the PR, one comment per round, naming each finding. After two days without a reply an implementer carries the fix on a new branch that keeps the contributor's commits (merge, never rebase), and the original PR is closed with a thank-you and a pointer.
- #3080, #3090, #3093, #3095: one comment each asks the contributor to drop the "sync deployed onboarding workflow" commit (a stale copy of `onboard-openneuro.yml`) and merge the epic in; review starts after that.
- K1 (#3087): ask the contributor to add "Fixes #3102" to the body, or close #3102 by hand on merge.
- K3: review #3106 with #3077; the lead writes the ADR 0153 amendment line #3106 needs.
- K9 (#3090): its migration takes the next free number when it merges; the lead edits the ADR 0026 amendment wording in review; merges after C1.
- K11 (#3082): the lead writes the ADR 0139 amendment (owner Q3 of 2026-12-14) on the epic first; then the contributor rebases, bumps the resolver to `license-lineage/9` and updates the pinned tests.
- K12 and K13: post the closing comments the lead drafts (`cards/K12.md`, `cards/K13.md`), then close the PRs. #3091 points to N1; #3083-#3086 point to the records.json enrichment, Neurobagel and MeSH paths.

## Step specifics

- B4 is an outline until the lead rewrites it after B1 and the owner's coverage read (ask the lead; never dispatch it).
- C3: merge its `.github` PR, then the nemar-cli PR, in the same tick; then tell the lead.
- R1: merge only the nemar-cli PR into the epic. Its nemarDatasets/.github PR stays open until 0.10.76 is deployed; the lead merges it at POST.
- P1: merge the nemar-process PR first, then the nemar-cli PR that removes the CI pin.
- P2 waits for the owner's row-parity read (OS); its migration takes the next free number at merge.
- CLOSE (first tick): post the lead's drafted closing comments (`cards/CLOSE.md`) and close or move the issues it names.
- OS and O2 to O7 wait on the owner; list them in one notification per day, never more.

## Events

- Report: verify by observation (skill), then start the review while CI runs.
- Review: every finding fixed, rejected with a reason on the PR, or filed; security, data integrity, concurrency or authorization findings go to the advisor before the fix.
- Check failing from the diff: two fix rounds, then the advisor. Without the diff: one rerun, then file an issue and continue. The known flakes (#2332, #3128, #3056, #2377, #3044) count as "without the diff" until G1, G4 or H3 merges.
- Merge conflict: the worker merges the base into the branch; never rebase or force-push.
- `test/unit-pure-timings.json` conflicts at its end: resolve by keeping both rows.
- Migration numbers collide: the later PR renumbers to the next free number; `test/adr-index.unit.test.ts` likewise for ADRs.
- Silent worker: 45 min for an implementer, 20 for a reviewer: nudge once, then redispatch with an inventory.
- Past twice the timebox, two failed approaches, or a red gate on the epic: advisor.
- Checkpoint C1 (B1, C1, E1, G1 merged): advisor anticipation pass on the epic head.
- GATE: when every Depends is done, run the seam review (`pr-review-toolkit` lens seam), open the epic PR into `dev`, wait for the full CI, then ask the owner to approve the merge.
- REL: after the owner merges the epic, open the release PR `dev` to `main` with a release review (full `main...dev`), then ask the owner.

## Never

Everything in the skill's "Never" list, and: run anything against production or staging; set or change `CENTRAL_CHECK_DISPATCH` or any owner switch; touch a dataset repository; dispatch a workflow in nemarDatasets/.github; edit `package.json`'s version; post outside the PRs and issues of this plan; run a nemar-floor or other compute image change against production.
