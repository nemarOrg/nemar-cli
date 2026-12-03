# Card F5b: A pipeline job with nothing to process is terminal, not a failure

Status: ready
Tier: worker-hard
Timebox: L, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: D10
Branch: fix/qw-f5b-nothing-to-process-is-terminal
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-f5b
Plan: ../plan.md, lane F; owner decision QF5 of 2026-12-02 (store the exit code; exits 3 and 7 terminal, exit 4 stays a failure)

## Goal

A pipeline job whose recipe exits 3 (no recordings) or 7 (no compatible recording) ends its stamp with a terminal word that is neither retried nor counted toward the cooldown and cap, while exit 4 (no recording succeeded) stays a counted failure; the Worker stores the entry's exit code it already receives (#2065).

## Context

Read first: `gh issue view 2065 --json title,body,comments --jq "{title,body,comments:[.comments[].body]}"`, the trace `../evidence/F5.md` (sections Today and Option 1, with file and line references), ADR 0118 (decision 7, the trust rule for `result.json`), and `.context/compute-program/README.md`.
The launcher already writes `entry_exit_code` into `result.json` and the shared schema requires it (`shared/contract/compute-launch.schema.json` ~403); the Worker parses it in `resolveFailure` (`backend/src/services/compute-lifecycle.ts` ~856-905) and `resolveRunnerFailure` (`backend/src/services/compute-runner-queue.ts` ~538-580) and drops it.
The stamp sync (`syncPipelineStamps`, `backend/src/services/compute-pipeline.ts` ~1454), `COUNTS_AS_FAILURE_SQL` (~215), `NON_DATASET_FAILURE_WORDS` (~193-207) and `candidatesSql` (~1639-1668) decide retries; F5's trace explains why adding the word to `NON_DATASET_FAILURE_WORDS` would NOT work (immediate daily re-dispatch and the `charged_milli > 0` arm).
Hard rules: the compute switches (`COMPUTE_ENABLED`, `COMPUTE_PIPELINES_DISPATCH_ENABLED`, `COMPUTE_RUNNERS_ENABLED`) are the owner's; never add, set or move one, and leave `backend/test/compute-switches-flag.test.ts` untouched. Compute crons are production-only.
Step one: reproduce on origin/dev with a test that an exit-3 job's stamp counts as a failure and becomes a candidate again after the cooldown.

## Scope

- `backend/src/db/migrations/NNNN_compute_jobs_entry_exit_code.sql` (new; NNNN is the next free number after D10's 0173 and any other open PR's migration: check origin/dev and open PRs right before the push)
- `backend/src/services/compute-lifecycle.ts`, `backend/src/services/compute-runner-queue.ts`, `backend/src/services/compute-jobs.ts`
- `backend/src/services/compute-pipeline.ts`
- `shared/compute-recipes.ts`
- the stamp-word displays that enumerate words (`compute-pipeline-grid.ts`, `compute-pipeline-progress.ts`, admin quality views), only if they enumerate
- `test/compute-recipes-process-drift.unit.test.ts`
- ADR 0118: one dated amendment note
- tests for the above, and the timings tables

Everything else is out of scope: put it in the report as a patch note. nemar-process is not changed.

## Decided design

Settled:
1. A nullable integer column `compute_jobs.entry_exit_code` with CHECK -255..255, written by both terminal paths only when `result.json` is trusted under ADR 0118 decision 7 (job id, exit number and digest checks already in place); never from `tapisjob.out` or any job output.
2. Each recipe in `shared/compute-recipes.ts` declares its terminal entry exits; `nemar-floor` and `nemar-ica` (sharing `recipes/nemar_process/cli.py`) declare `[3, 7]`. Exit 4 is not terminal.
3. The stamp sync ends a stamp with the new terminal word `nothing_to_process` (state stays `failed`, so no stamp-table migration) only when the job's code is `runtime_error`, its detail `entry_failed`, and `entry_exit_code` is in that recipe's terminal set. `candidatesSql` treats a `nothing_to_process` stamp like a succeeded one for that (dataset, recipe, version) tuple (a NOT EXISTS term), and `COUNTS_AS_FAILURE_SQL` excludes it. A recipe-version bump reopens it, as for succeeded stamps.
4. The charge of the attempt that ran is unchanged; only the retries go. Tenant jobs (no stamp) are unaffected.
5. The drift test pins `EXIT_NO_RECORDINGS = 3` and `EXIT_NO_COMPATIBLE = 7` from nemar-process `recipes/nemar_process/cli.py` (read from the sibling checkout as the existing drift tests do) against the registry's terminal set.
6. ADR 0118 gets a dated "Amendment, 2026-12-02 (#2065)" note: the entry exit code from a trusted `result.json` may end a pipeline stamp as `nothing_to_process` for the recipe's declared terminal exits; the trust basis is NEMAR's digest-pinned recipe image; decision 7's rules are unchanged otherwise.
The implementer may choose: helper names, test file names, and the exact SQL shape (say them in the report).

## Acceptance

- `git diff --name-only origin/dev...HEAD` lists only files inside Scope.
- Tests through the real services against local D1 (bun:sqlite with the migrations applied) show: an exit-3 and an exit-7 job end their stamp as `nothing_to_process`, are never candidates again for that version, and do not count toward cooldown or cap; an exit-4 job stays a counted failure and is retried after the cooldown; an untrusted `result.json` stores no exit code and stays a counted `runtime_error`; a recipe-version bump makes the tuple a candidate again; a tenant job is unaffected.
- The migration passes `bun run migrations:d1-check` (quote its last line).
- Revert check: with the source files restored from origin/dev, the exit-3 and exit-7 tests fail; mutating the terminal set to include 4 fails the exit-4 test (mutant confirmed applied).
- `test/adr-index.unit.test.ts` passes; the PR body says `Fixes #2065`.

## Gates

`cd /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-f5b && bun install && (cd backend && bun install) && bun run typecheck && bun run lint && (git diff --name-only --diff-filter=d origin/dev...HEAD -- '*.ts' '*.json' | xargs -r bunx biome check --no-errors-on-unmatched)` exits 0, with each exit code quoted directly (not through a pipe), plus `bun test test/ci-tier-routing.unit.test.ts`.
Targeted tests only; the full `bun test` is not run (report it as "not run, would check: full suite because it is the integration gate").
Never run a command against production or staging; no Tapis, runner or cluster command; no compute switch is touched.

## Stop conditions

- The design needs a nemar-process change, a stamp-table migration, or touching a compute switch.
- Trusting `entry_exit_code` would require reading any job output beyond the already-trusted `result.json`.
- A gate fails twice for a reason that is not mechanical.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; the migration number chosen and why; a revert check per fix; deviations from this card; questions for the lead; patch notes for other owners.
