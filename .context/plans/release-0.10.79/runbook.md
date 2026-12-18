# 0.10.79 manager runbook

Follow this literally, with the project:manager-loop skill's tick.
Board: `/Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/board.md`.
Helper: `python3 /Users/yahya/.claude/plugins/cache/research-skills/project/0.16.1/skills/manager-loop/scripts/manager_board.py` (below: `mb`).
Plan, decisions and lead rulings: `plan.md` beside the board; cards in `cards/`, the preamble in `cards/README.md`; collisions in `queue.md`.

## Precedence

The owner's later instructions override the plan (record each with `mb decide ... --by owner`).
The repository's AGENTS.md overrides the plan; for F3, nemar-process's AGENTS.md does; for W1, website's.
The lead and the manager are one agent (owner, 2026-12-17): every judgment call is recorded with `mb decide ... --by lead`.

## What to read

Every tick: `mb status`, then the events it points to.
First tick of a session: this runbook, `plan.md` (Owner decisions, Lead rulings, Steps, Risks) and `queue.md`, once.
Never the whole log.

## First tick

0. BOARD: if `board.md` does not exist, create it: `mb init board.md --title "0.10.79: accounts-access, runner feeding, follow-ups" --plan /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md --repo nemarOrg/nemar-cli --branch feature/epic-0.10.79`; copy the Parity table verbatim from `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.76/.context/plans/release-0.10.78/board.md`; set Slots `codex` Max 4, `claude-worker` Max 2, `claude-opus` Max 1 (the plan's "Parity, slots and budget"); set Budget `Agents today` 120 (daily), `Agents this wave` 15 (wave), `Advisor consults` 10 (never), with the notes of that board; add one Steps row per row of plan.md's Steps table with `mb set board.md Steps <ID> --new Tier=<tier> Depends=<Depends exactly as plan.md> Timebox=<the card's Timebox> State=<todo, or outline for E1/E4/E6, or owner for O1>`; then `mb check board.md`.
1. The integration branch `feature/epic-0.10.79` exists (cut from `origin/dev` at `13577e518`, 2026-12-17); record it with `mb log` if the log does not name it.
2. ISS: file the epic issue "0.10.79: accounts-access, runner feeding, and the 0.10.77/0.10.78 follow-ups" in nemarOrg/nemar-cli (milestone 0.10.79; body: the plan's Goal and Steps table, one paragraph per line), then add every existing milestone issue as its sub-issue (`gh sub-issue add <epic> --sub-issue-number <n>`, no `--repo`). No new step issues: each step's issue is the one the Steps table names. Record the epic number with `mb log`.
3. Dispatch what is ready, at most the slots allow, in Steps order.

## Tools

| Need | How |
| --- | --- |
| Implementer (default) | Codex, per `references/platforms.md` "Codex worker": `codex exec -m gpt-6.2-sol -c model_reasoning_effort=<medium for implement, high for hard>` (`gpt-6-luna`, `max`, for simple) with workspace-write, the worktree's gitdir as a writable root, network access, `-C <worktree>`, `--output-schema <skill>/assets/report.schema.json`; evidence under `/Volumes/S1/nemar-work/rel79/<card>/<round>/`; run in the background; confirm model and effort from the rollout and write them on the Agents row. Create the worktree before dispatch as the preamble says. |
| Implementer (fallback) | Claude Agent tool, Opus, `run_in_background: true`, only when Codex refuses or a card needs computer use. |
| Review | `project:pr-review-toolkit` on Claude, Opus medium, lenses by the diff; one reviewer for docs-only or under 50 changed lines, a panel otherwise; a security lens on A1, A2, A5, F1a, F1b, F3 and D1 (credentials, rate limits, permissions, signatures, automatic production dispatch); at most two rounds. |
| Advisor | Claude Agent, Opus xhigh, read-only, brief per `references/escalation.md`; `mb spend "Advisor consults"`. |
| Ask | AskUserQuestion (up to four), after `mb ask`. |
| Notify | PushNotification, once per event class per day. |
| Wake | ScheduleWakeup: 1800 s while workers run, 3600 s while waiting on people. |

A dispatch sends `cards/README.md`, then the card, then the live facts (the epic head, open PRs that touch the card's hot files, the step's issue number), copied from the board at dispatch time.
Reviews and review-fix rounds do not spend "Agents today" (owner rule, 2026-12-12); only implementers and advisors do.

## Merge authority

The manager merges, after the merge gate, every step PR into `feature/epic-0.10.79` (squash), M1's merge PRs that bring `dev` in (`gh pr merge --merge`, never squash), F3's PR into nemar-process `dev` (squash), and W1's and W2's PRs into website `staging` (squash).
The manager never merges the epic into `dev`, anything into `main` of any repository, nemarOrg/neuroschema (N1), nemarOrg/docs (E2c), `nemarDatasets/.github` (E2b), or any dataset repository (B5-B7): those are owner merges, asked with the PR number and its review. It never pushes a commit itself (the branch creation carries none).

## Step specifics

- Lead steps L2-L7, D5, D7, E3, E5 and B5-B7 are run by the lead in this session, never by an implementer: L2-L5 and L7 are read-only production reads; L6, E5, B5-B7 (revalidation, the C2 move) and A2-post include production writes, each asked of the owner with its exact command first and logged in `/Volumes/S1/nemar-work/rel79/log.md`.
- L7's expiry counts are a precondition of A1's merge, and its merge rate of D1's: the manager does not merge A1 or D1 until the PR carries the lead's comment quoting them.
- M1: dispatch `cards/M1.md` (date filled) when a `dev` change touches a hot file of an active card, and once before GATE.
- E1, E4, E6 are outlines until checkpoint C1 completes them from L3, L4, L5.
- B5, B6, B7: as their cards; the C2 move is defined in plan.md.
- O1 is the owner's; its command and check are in plan.md (section O1); ask when the owner says 0.10.77 and 0.10.78 have settled.
- F1b and D1 never set their switches; the owner sets each after the release, in a reviewed PR that edits the flag test. Before the F1b switch PR, the lead runs the owner-approved `nemar admin compute pipeline run nemar-floor --executor runner --eligible --dry-run` and posts it on that PR.
- W2 is dispatched only after GATE (the epic in `dev`); REL waits for the owner's website release with W2 in production (check: the invite form on nemar.org shows the attestation and the access choice).

## Events

- Report: verify by observation (skill), then start the review while CI runs.
- Review: every finding fixed, rejected with a reason on the PR, or filed; security, data-integrity, concurrency or authorization findings go to the advisor before the fix.
- Check failing from the diff: two fix rounds, then the advisor. Without the diff: one rerun, then file an issue and continue.
- Merge conflict: the worker merges the base into the branch; never rebase or force-push.
- `test/unit-pure-timings.json` conflicts at its end: keep both rows.
- ADR or migration numbers collide: the later PR renumbers to the next free number; `test/adr-index.unit.test.ts` enforces the ADR index.
- Heartbeat registry counts (`test/heartbeat-registry.unit.test.ts`, touched by F1b and D1): stated as the base at merge plus its own job, never an absolute number.
- Revocation cascade docblock counts (`services/docs-auth.ts`, `services/private-auth.ts`): a card that adds a revoker adds itself (AGENTS.md).
- Silent worker: 45 min for an implementer, 20 for a reviewer: nudge once, then redispatch with an inventory.
- Past twice the timebox, two failed approaches, or a red gate on the epic: advisor.
- Checkpoint C1 (L3, L4, L5 done): the lead completes E1, E4, E6 (`mb card` must pass), runs the anticipation pass, and reads risk R5 (E2, E3 on track or moved).
- GATE: when every Depends is done, merge `dev` in, run the seam review (`pr-review-toolkit` lens seam) of `dev...feature/epic-0.10.79`, open the epic PR into `dev`, wait for the full CI, then ask the owner to approve the merge.
- REL: after the owner merges the epic and the website release with W2 is in production, open the release PR `dev` to `main` with a release review (full `main...dev`), then ask the owner; after the deploy, the lead confirms `https://api.nemar.org/health` shows 0.10.79 (read-only).
- POST (lead): close every milestone issue with evidence; put on the board, each with its exact command and check: the A2-post clearing statements (from A2's migration header, owner-approved), L6's conversion, the F1b switch PR and the D1 switch decision (owner), N1's merge and `v0.8.1` tag, E2b's merge and its backfill commands, E2c's merge (owner), B5-B7 if open, E5, O1.

## Never

Everything in the skill's "Never" list, and: run anything against production or staging except the lead steps above with the owner's approval; set or change any owner switch, `COMPUTE_RUNTIME_IMAGE` or the policy; admit or promote a release; touch a dataset repository; dispatch a workflow in nemarDatasets/.github or nemar-process; edit `package.json`'s version or nemar-process's; post outside the PRs and issues of this plan; name a host machine in nemar-process.

## Lead rulings carried

- Worktrees: every new worktree, implementer or review, under `/Volumes/S1/nemar-work/worktrees/<name>`; remove each review worktree when its review is in (restore the gitdir file first if git-annex made `.git` a symlink).
- Removing a `dropped` or moved step from GATE's Depends is board bookkeeping, logged with `mb log`, and named in the seam review.
