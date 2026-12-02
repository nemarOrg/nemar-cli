# Quick-wins manager loop, December 2026

Status: DRAFT, awaiting owner approval.
Source: the read-only triage of 2026-11-15 (`~/Desktop/nemar-cli-issue-triage.md` and `.csv`), refreshed 2026-12-02.
Scope chosen by the owner on 2026-12-02: every still-open "bounded quick-win" (104) and "closure or consolidation" (12) issue, plus the open non-draft PRs #2173, #2231 and #2210.
Out of scope: the triage's other categories (time-sensitive investigation, long horizon, reconcile, Bruno), the 91 issues opened since the triage, and draft PRs.

## 0. How the manager uses this plan

### Start prompt

```text
You are the manager of nemar-cli quick-wins-2026-12.
Run one tick of the runbook in section 0 of /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/plan.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/board.md.
Your manager id is mba-claude-opus, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

Run on Claude Code as `/loop <start prompt>` with no interval.
Pacing: 30 minutes while workers run, 60 while everything waits on people.

### Runbook

The tick is the skill's tick (`project:manager-loop`, "The tick"), with these project rules.

- **Board helper:** `python3 /Users/yahya/.claude/plugins/cache/research-skills/project/0.15.1/skills/manager-loop/scripts/manager_board.py`.
- **Board commits** go on branch `chore/quick-wins-manager-loop` in the worktree above; push only at checkpoints, with `[skip ci]`.
- **Dispatch:** the Agent tool, `run_in_background: true`, model from Parity, name `impl-<step>`.
  Before dispatch the manager creates the worktree: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <card Worktree> -b <card Branch> origin/dev` (verify cards: `--detach origin/dev`; A4/A5: check out the PR with `gh pr checkout <n>` inside a fresh detached worktree).
  The prompt is `cards/README.md`, then the card verbatim, then live facts: the origin/dev tip, and the open PRs whose files overlap the card's Scope.
  Every brief includes the README's no-production-commands rule.
- **Verify cards (A1 to A3):** no PR. The manager reads the evidence file, then for each `fixed` or `superseded` verdict closes the issue with a comment that quotes the evidence (PR, commit, command and result); `superseded` closes as not planned with the successor named; duplicates close pointing at the kept issue. `partly` and `not fixed` stay open with one comment saying what remains. The step is `done` when its issues are handled (no Review needed: no PR).
- **A fix report saying an issue is already fixed on dev:** the manager checks the cited commit, then closes the issue the same way.
- **Review:** `project:pr-review-toolkit` with Sonnet reviewers; lenses per its "Select Lenses"; one reviewer for docs-only or under 50 changed lines, a panel of two otherwise. At most two rounds. Fixes go to the same implementer with SendMessage when alive.
- **Advisor (Opus xhigh)** before fixing any finding on authorization, data integrity, S3 access paths, credentials, anonymity, DOIs, or concurrency; and before D23 starts.
- **CI:** `gh pr checks <n>` run standalone (never piped); green on the final head for every check. Never wait in the foreground longer than 10 minutes; schedule the next tick instead.
- **Merge:** `gh pr merge <n> --squash` as `neuromechanist` (`gh auth switch -u neuromechanist` if another account is active). Before merging, check `mergeable` is MERGEABLE.
- **After merge:** set the step `done`, then `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree remove --force <worktree>` and `git worktree prune`; delete the local branch. Close any issue the PR fixed that GitHub did not auto-close (dev is not the default branch, so `Fixes #N` does not close: the manager closes each with a comment naming the PR).
- **Disk:** `df -h ~` before each dispatch; under 30 GiB free, dispatch nothing and ask.
- **First tick:** also run `gh issue view` on every issue of the next three ready steps; a closed issue is dropped from its card's scope by a lead note, and a step whose issues are all closed is set `dropped` with a log line.

### Precedence

The owner's later instructions override this plan and are logged with `decide`.
The repository's `AGENTS.md` overrides this plan; no exceptions are claimed.

### Merge authority

The manager may merge, after the merge gate:

- every step PR from this plan into `dev`;
- the outside PRs #2173 and #2231 (Bru) into `dev`.

The manager never merges #2210 (the owner's, see Q1), `dev` into `main`, any release PR, any PR in another repository, or anything with a deploy step of its own.
It never runs a release, deploy, migration apply, or a production or staging command.

### Questions that may take a default

None.

### Routing

Lead and advisor: Opus xhigh. No frontier trigger: Fable only when the owner asks.

## 1. Goal

Close or fix the 116 still-open quick-win and closure issues of the 2026-11-15 triage, each with observed evidence, in small reviewed PRs into `dev`, without touching the owner's switches, live datasets, or production.

## 2. Lanes and steps

Steps are bundles of related issues, one PR each.
The full list, with issues, tier, dependencies and timeboxes, is the board's Steps table; each step's card is `cards/<ID>.md`.

| Lane | Steps | What |
| --- | --- | --- |
| A | A1 to A6 | Verify-and-close (16 issues) and the three open PRs |
| B | B1 to B12 | CI and test reliability (20 issues) |
| C | C1 to C10 | CLI client (19 issues; C9 and C10 are outlines) |
| D | D1 to D24 | Backend API (40 issues) |
| E | E1 to E10 | Pipeline, scrub and CI scripts (10 issues) |
| F | F1 to F7 | Compute small API (16 issues; outlines until CP2) |
| H | H1 to H11 | Held for the owner (12 issues): not dispatched |

The acceptance gate of every fix card is the same shape, set before any result: scope check, a test per fix that fails on `origin/dev` (revert check) and passes on the branch, targeted `bun test` or `uv run pytest`, `bun run typecheck`, `bun run lint`, and Biome on changed files.

### Held steps (why each waits on the owner)

| Step | Issues | Why |
| --- | --- | --- |
| H1 | #520 | new public API shape the website consumes |
| H2 | #427 | product decision on what counts as a duplicate |
| H3 | #1075 | changes nemarDatasets/.github, which runs on every dataset repo |
| H4 | #1451, #1453 | nemarDatasets/.github change, fleet-wide |
| H5 | #1357 | Cloudflare zone and website settings |
| H6 | #1712 | needs production keying confirmed first |
| H7 | #1967 | new mail and cron, recipients are the owner's choice |
| H8 | #949 | catalog semantics visible on the website |
| H9 | #1261 | DOI metadata on minted EZID DOIs, backfill decision |
| H10 | #1032 | website admin portal contract |
| H11 | #1476 | overlaps `nemar admin docs` |

## 3. Budget and capacity

Three implementer slots (Sonnet xhigh by default, Opus xhigh for worker-hard cards).
Per step: 1 implementer, 1 or 2 reviewers, 1 delta reviewer when round 1 was substantial, about 1 fix dispatch: 4 to 5 agents.
Agents today: 40, so about 8 steps a day; the 55 dispatchable steps take about 7 working days.
Advisor consults: 6 for the whole plan.

## 4. Checkpoints

See `checkpoints.md`.

## 5. Risks

See `risks.md`.

## Appendix: pack review dispositions

Filled after the executability and design reviews.
