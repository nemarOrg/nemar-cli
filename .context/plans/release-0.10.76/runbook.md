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

The manager merges, after the merge gate, every step PR into `feature/epic-0.10.76` (squash), and the nemarDatasets/.github `main` PRs that a card names (C3 in the epic; R1 at REL, below), by `gh pr merge --squash`.
The manager never merges the epic into `dev` or anything into `main` of nemar-cli: GATE and REL are the owner's asks.
The manager never pushes a commit itself: not to the epic, not to a contributor's fork. Every change, an ADR amendment included, reaches the epic through a pull request with its own review (a docs-only PR gets one reviewer).

## Contributor PRs (K steps)

- First tick: retarget every K PR still open to `feature/epic-0.10.76` (`gh pr edit N --base feature/epic-0.10.76`).
- Fixes are asked of the contributor on the PR, one comment per round, naming each finding. After two days without a reply an implementer carries the fix on a new branch that keeps the contributor's commits (merge, never rebase), pushed to `origin`, and the original PR is closed with a thank-you and a pointer. The manager never pushes to a contributor's fork.
- #3080, #3090, #3093, #3095: one comment each asks the contributor to drop the "sync deployed onboarding workflow" commit (a stale copy of `onboard-openneuro.yml`) and merge the epic in; review starts after that. After two silent days the same carry runs (an implementer reverts the commit and merges the epic in on the carry branch), and the review runs on the carry PR.
- Timeboxes: the board's Timebox column is authoritative for every step. A K step's 3 d includes the two-day contributor wait, so "past twice the timebox" does not fire while the contributor is still within it.
- K1 (#3087): ask the contributor to add "Fixes #3102" to the body, or close #3102 by hand on merge.
- K3: review #3106 with #3077. The ADR 0153 amendment #3106 needs is the lead's text in `cards/K3.md`: the manager opens it as a small docs PR into the epic on the first tick, one reviewer, and merges it before the contributor's last merge of the epic into #3106.
- K9 (#3090): its migration takes the next free number when it merges; the lead edits the ADR 0026 amendment wording in review; merges after H1 (it adds `min_requirements_head` to H1's withheld column list) and before K10 and N1.
- K11 (#3082): the ADR 0139 amendment (owner Q3 of 2026-12-14) is the lead's text in `k11-adr-0139-amendment.md`: the manager opens it as a small docs PR into the epic first, one reviewer, merges it, and only then asks the contributor, who merges the epic in, bumps the resolver to `license-lineage/9` and updates the pinned tests.
- K12 and K13: post the closing comments the lead drafts (`cards/K12.md`, `cards/K13.md`), then close the PRs. #3091 points to N1; #3083-#3086 point to the records.json enrichment, Neurobagel and MeSH paths.

## Step specifics

- B4 is an outline until the lead rewrites it after B1 and the owner's coverage read (ask the lead; never dispatch it). B4 is not in GATE's Depends: if the lead has not rewritten it when GATE starts, B4 moves to 0.10.79 (`mb set ... State=dropped` with the reason, and #3104's milestone to 0.10.79 with one comment).
- C3: merge its `.github` PR, then the nemar-cli PR, in the same tick; then tell the lead.
- R1: merge only the nemar-cli PR into the epic. Its nemarDatasets/.github PR is reviewed and approved during the epic (the same merge gate) and is ready to merge at GATE, but stays open: it merges at REL, in the release sitting (owner, 2026-12-14: #3151 is in effect with 0.10.76; REL order below).
- P1: nemar-cli only (owner Q10: the engine move, no nemar-process change). Dispatch only after owner step O9 (a released nemar-process image, its `nemar-recipe version` output on #3146). P1 is in GATE's Depends: if O9 is not done when GATE starts, P1 moves to 0.10.79 (`State=dropped` with the reason, #3146's milestone to 0.10.79 with one comment), and the manager removes P1 from GATE's Depends with `mb set` (the helper counts only `done` as met), and GATE goes on.
- P2: dispatch it now; its merge waits for the owner's row-parity read (OS) on the board. Its migration takes the next free number at merge.
- E1: do not merge until the lead has posted the read-only tree-size measurement on the PR (`cards/E1.md`, "Lead step before merge").
- G1 and G4 (soaks under a load generator): dispatch one only when no other implementer is running gates on this host, and hold every other dispatch until its soaks end; the cards cap the load generator at half the cores.
- Cards that share a file without a Depends link (the review's list: `src/commands/admin.ts` R1 with B3, C2 and K6; `src/lib/api/admin.ts` B3, C2, R1; `src/commands/dataset.ts` N1 with K1, K3, K5, K6, R1; `src/lib/api/publish.ts` K3, H1, N1; `src/lib/import-openneuro.ts` B3, F1; `src/lib/upload/transfer.ts` B2, F1; `backend/src/services/github.ts` C1, E1; `backend/src/services/archive-retry.ts` K8, H6; `.github/workflows/test.yml` Z2, P1; `.context/flake-quarantine.md` G1, G4): never run two of a pair at once; the later one merges the epic in before review.
- CLOSE (first tick): post the lead's drafted closing comments (`cards/CLOSE.md`) and close or move the issues it names; the moves (#2666, #1316, the new #1533 (c) issue) go to 0.10.79 in the same tick as the closes, #1316 included (it does not wait for H7).
- OS, O2 to O7 and O9 wait on the owner; list them in one notification per day, never more.

## Events

- Report: verify by observation (skill), then start the review while CI runs.
- Review: every finding fixed, rejected with a reason on the PR, or filed; security, data integrity, concurrency or authorization findings go to the advisor before the fix.
- Check failing from the diff: two fix rounds, then the advisor. Without the diff: one rerun, then file an issue and continue. The known flakes (#2332, #3128, #3056, #2377, #3044) count as "without the diff" until G1, G4 or H3 merges.
- Merge conflict: the worker merges the base into the branch; never rebase or force-push.
- `test/unit-pure-timings.json` conflicts at its end: resolve by keeping both rows.
- Migration numbers collide: the later PR renumbers to the next free number; `test/adr-index.unit.test.ts` likewise for ADRs. A renumbered ADR also updates every line that names it in other ADRs' headers (`**Superseded in part by:**`, `**Amended by:**`) and in the index.
- ADR 0111's header gets lines from B3, F1 and C2 in this release: a conflict there is resolved by keeping every line.
- Heartbeat registry counts (`test/heartbeat-registry.unit.test.ts`, touched by C1, K10 and Z1): each card states its counts as the base at merge plus its own jobs; on a conflict the later PR merges the epic in and recounts, never takes another card's numbers.
- Silent worker: 45 min for an implementer, 20 for a reviewer: nudge once, then redispatch with an inventory.
- Past twice the timebox, two failed approaches, or a red gate on the epic: advisor.
- Checkpoint C1 (B1, C1, E1, G1 merged): advisor anticipation pass on the epic head.
- GATE: when every Depends is done, run the seam review (`pr-review-toolkit` lens seam), open the epic PR into `dev`, wait for the full CI, then ask the owner to approve the merge.
- REL: after the owner merges the epic, open the release PR `dev` to `main` with a release review (full `main...dev`), then ask the owner. The release sitting runs in this order (0.10.75's: deploy, npm, .github):
  1. the owner merges the release PR and the production Worker deploy runs;
  2. the lead confirms `https://api.nemar.org/health` shows 0.10.76 and `curl -s -o /dev/null -w '%{http_code}\n' https://api.nemar.org/webhooks/release-on-merge` prints `401` (read-only; never the manager);
  3. the manager merges R1's nemarDatasets/.github PR under the merge authority;
  4. the lead confirms the next Version-bump merge on a never-published fixture is not tagged if one exists, otherwise reads that `run-pr-merge` run's `release-gate` job;
  5. the owner's reconcile of the already-affected private datasets follows right after REL (R1's owner steps 2-5, board O10); #3151 closes when it is done.
- REL notes for the owner (put in the release PR body):
  - B3: the screen runs `scripts/identifier-screen-ci-lib.ts` from `main`, which emits `fif_short_keys` once the release merges; only a 0.10.76 Worker accepts it. The Worker must deploy before anything emits it: a screen that runs between the merge to `main` and the end of the deploy is refused for an unknown scan key and should be re-run after the deploy. A Worker rollback past 0.10.76 must also revert `fifShortKeys: true` in that script on `main` at once, or every identifier screen report is refused.
  - B3c: the re-pull planner moves to version 5 on both sides (CLI `PLANNER_VERSION`, Worker `CURRENT_PLANNER_VERSION`). A Worker rollback past 0.10.76 refuses automatic re-pull creates from the 0.10.76 CLI (`auto-planner-version`) until the CLI matches; a refused create writes nothing.
  - R1: the .github PR merges only after step 2 above; reverting it restores today's tagging.
- POST (lead): close the milestone's issues; read H5's live case in the first `integration-dev` run on `dev` after GATE and record it on #308; the owner's post-release steps (C2's ruleset move, the signed deploy tag for Z1 and Z2, O3 to O7).

## Never

Everything in the skill's "Never" list, and: run anything against production or staging; set or change `CENTRAL_CHECK_DISPATCH` or any owner switch; touch a dataset repository; dispatch a workflow in nemarDatasets/.github; edit `package.json`'s version; post outside the PRs and issues of this plan; run a nemar-floor or other compute image change against production.

## Lead rulings after the pack review (2026-12-14)

- Removing a `dropped` or moved step from GATE's Depends is board bookkeeping, not a gate change: allowed, logged with `mb log`, and named in the seam review.
- The production reads the cards assign to the lead (E1 tree-size measurement, B3 held-mirror measurement, REL's `/health` and 401 checks) are read-only calls through the installed `nemar` CLI or the public GitHub API, run by the lead in this session; never by an implementer.
- The lead and the manager are one agent in this session, at the owner's request (2026-12-14): every judgment call is recorded with `mb decide ... --by lead`.
