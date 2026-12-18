# F1a: an administrator fills the runners from the eligible queue in one command

Status: ready
Tier: hard
Timebox: M, 1.5 days; stop and report at 2.5 days or two failed approaches
Needs: none
Depends: none
Branch: feature/issue-3268-runner-eligible-queue
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-f1a
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps F1a

Base: `feature/epic-0.10.79` (cut from `dev` at `13577e518` on 2026-12-17). Issue #3268 (the PR says "Refs #3268"; F1b closes it).

## Owner decisions (2026-12-17)
- The runner feeder gets its OWN owner switch (card F1b); this card adds no switch and no cron: it is the administrator's path the cron will reuse.
- Carried: the compute switches are the owner's (AGENTS.md); `COMPUTE_PIPELINES_DISPATCH_ENABLED` keeps meaning the Tapis queue only.

## Goal
`nemar admin compute pipeline run nemar-floor --executor runner --eligible [--limit n] [--dry-run]` dispatches (or, dry, lists with each dataset's memory) up to the runners' live room of the promoted tuple's eligible datasets over the Zarr input, skipping a dataset its serving index cannot size before any claim, so one command drains a promotion's recompute onto the runners.

## Context
Line numbers at the epic head `13577e518`; re-find on yours.
- Why: after the b7 promotion (2026-12-17T20:37Z, `--recompute all`) 853 of 854 eligible datasets were uncovered and the runner queue sat empty, because only an administrator dispatches a runner job, one named dataset at a time.
- The Tapis queue: `dispatchEligible` (`backend/src/services/compute-pipeline.ts:2752-2875`) hard-codes `defaultInput("tapis")` (2811) and `executor: "tapis"` (2842); it reads `pipelineRoom` (2582, SU-accounted: `dailyJobCap`, `pipelines.maxLiveJobs`, the tenant ceiling).
- The runner room: `runnerRoom` (2610-2618), `runners.maxLiveJobs[pool]` minus `RUNNER_LIVE_JOBS_SQL` (`backend/src/services/compute-jobs.ts:623`); the same count guards a runner job's INSERT, so two dispatchers racing for the last slot cannot both win (`compute-jobs.ts:626-631`). `PIPELINE_JOBS_TODAY_SQL` (2541) counts only `accounting = 'su'` jobs: a runner job is not counted by the daily cap, and `runnerRoom`'s docblock says neither the daily cap nor the tenant ceiling is read for runners.
- The single-dataset runner path: `dispatchPipelineJob` (1154; the cron guard at 1194 refuses any cron dispatch whose executor is not `tapis` with `recipe_not_automatic`) with `executor: "runner"`, `input: "zarr"`; memory is sized from the serving index (`readRecipeMemory` 718-727, `needs_runner_memory` 1316, `index_unsized` 1326-1330), and the tuple hold `tupleHeld` (901) is checked on every path (1225, 2405, 2816).
- `pipelineCandidates` (2061-2075; its docblock 2048-2057 says a queue over the Zarr input reads each index and skips the unsized ones first) throws for a signal recipe over the Zarr input (nemar-floor has `signals: true`, `shared/compute-recipes.ts:331-358`), because a dataset the index does not size is refused `index_unsized` only after its stamp is claimed, and the candidate terms (`candidateTermsSql` 1909-1932) do not exclude a `refused` stamp, so it would be claimed again on every run.
- The candidate statements are pinned byte for byte (`PIPELINE_CANDIDATES_SQL`, `_NONPROD`, 1944-1950); the recompute scope (`CandidateScope`, `NO_TERMINAL_RUN_SQL` 1890-1896) is honored by `dispatchEligible` (2804-2805).
- The route refuses a runner run without a dataset (`backend/src/routes/admin/compute-pipeline.ts:521-522`); `pipelineDryRun` refuses it too (`compute-pipeline.ts:2332`); the CLI refuses `--eligible` with `--executor runner` (`src/commands/admin-compute-pipeline.ts:354`, help 244-251).
- The daily dispatcher `runComputePipelineDispatchCron` (`backend/src/services/compute-pipeline-dispatch.ts:157-260`): its COST docblock (1-75) is the model for this card's; `ENDS_THE_RUN` (100-118).
- The switches: `backend/src/services/compute-switches.ts:42-63` (`isOne`, `computeRunnersEnabled`); `backend/test/compute-switches-flag.test.ts` (`SWITCH_NAMES` 46-51; "the daily dispatcher's switch is set nowhere"); `backend/src/types/bindings.ts:133`.
- The 30-minute tick: `backend/src/index.ts` production-only block, `compute-runner-queue` at ~1423-1438 (production-only, not in `DEV_CRON_ALLOWLIST` of `backend/src/services/cron-safety.ts:54`). Heartbeats: `backend/src/services/heartbeat-registry.ts:219-240` (`worker("compute-runner-queue", "30m")`); tests `test/heartbeat-registry.unit.test.ts`, `test/scheduled-heartbeat-wiring.unit.test.ts`.


## Decided design
1. **One runner queue function.** `dispatchRunnerEligible(env, { recipe, limit, actor, sync?, dryRun? }, release?)` in a new `backend/src/services/compute-pipeline-runner-queue.ts`. It resolves the release exactly as `dispatchEligible` does (`dispatchReleaseWithPolicy`, `recompute` scope, `none` stops with `recompute_none`, `effectiveRecipe`, `recipe_not_in_release`), refuses a recipe whose executors do not list `runner` (`invalid_spec`), uses input `zarr` (`defaultInput("runner")`), refuses `runners_disabled` when `computeRunnersEnabled` is false, checks `tupleHeld` for the Zarr input and stops with `registry_drift`, reads `runnerRoom(db, policy, poolOfRecipe(recipe))`, skips a pool with no registered live runner (`largestLiveRunnerMemoryMb` null: stop word `no_runner`, nothing dispatched, so jobs never queue for a pool nobody serves), and dispatches each candidate through `dispatchPipelineJob(..., { executor: "runner", input: "zarr", actor })`, so memory sizing, the claim and the INSERT guard are exactly the single-dataset path's. `dispatchEligible` and its Tapis behavior do not change.
2. **Its candidates, sized before any claim.** A runner statement built at module load from the same `candidateTermsSql(eligible)` and scope terms (no extra refusal term); a new exported `runnerCandidates(env, recipe, limit, after, scope, revoked)` reads it; `pipelineCandidates` keeps its throw and its texts (`PIPELINE_CANDIDATES_SQL` and `_NONPROD` byte for byte; pinned in the test). Before dispatching a candidate, the queue reads its serving index through the same sizing function the single-dataset path uses (`readRecipeMemory`/`signalSizing`); a dataset the index does not size is SKIPPED (counted `unsized`, no stamp written, no claim), as the docblock at `compute-pipeline.ts:2048-2057` prescribes. A `needs_runner_memory` refusal is NOT remembered across runs: the runner set changes without a tuple change.
3. **Its room.** `attempts = min(limit, COMPUTE_PIPELINE_RUN_PER_INVOCATION, runnerRoom.live_left)`; candidates asked = `attempts + PIPELINE_RUN_EXTRA_TRIES` (unsized skips count against the extra tries). The daily cap and the tenant ceiling are NOT read (a runner job spends no allocation and is not counted by `PIPELINE_JOBS_TODAY_SQL`). The INSERT guard stays the only admission, so two runs racing cannot exceed `runners.maxLiveJobs`; a refusal at the guard ends the run with that word, not an error.
4. **Its stop words.** The same `STOPS_A_RUN` handling as `dispatchEligible`, plus `runners_disabled` and `no_runner`; a run ends `live_cap` when the room is filled; per-dataset refusals (`needs_runner_memory`, `source_commit_deferred`, `serving_index_deferred`) pass over that dataset.
5. **The admin path.** The route accepts `executor: "runner"` without a dataset when `eligible` is asked (replace the refusal at 521-522 by a branch to `dispatchRunnerEligible`; `limit` as for Tapis); `pipelineDryRun` answers the runner queue's dry run with the same shape as the Tapis queue's (`would_dispatch` with each dataset's `memory_mb` and `memory_basis`, `unsized` count, `room` with `live_left` and `live_cap`, `recompute`), reading the indexes but claiming nothing. The CLI drops the `--eligible` refusal for runners (354) and its help says: "With --executor runner, --eligible dispatches up to the runners' free live slots (policy runners.maxLiveJobs) of the promoted release's eligible datasets over the Zarr input; the daily cap is not read for runner jobs." Sentences for `live_cap`, `runners_disabled`, `no_runner` and `recompute_none` (existing ones reused).
6. **ADR.** Append `## Amendment (the runner queue, 2026-12)` to the ADR "A job names its executor and its accounting class and a workstation runner pulls its work": an administrator's `--eligible` may dispatch runner jobs from the eligible queue; the runners' live cap is the only cap; an unsized dataset is skipped before any claim. (F1b adds the cron to the same amendment.)

The implementer may choose: helper names; whether `dispatchRunnerEligible` and `dispatchEligible` share a private loop helper, provided `dispatchEligible`'s behavior and texts do not change.

## Scope
New `backend/src/services/compute-pipeline-runner-queue.ts`; `backend/src/services/compute-pipeline.ts` (the runner candidate statement and `runnerCandidates`, the runner branch of `pipelineDryRun`, `STOPS_A_RUN` if a word is added); `backend/src/routes/admin/compute-pipeline.ts`; `shared/contract/compute-admin.ts` (answer shapes); `src/commands/admin-compute-pipeline.ts`; `src/lib/api/compute.ts` if the client needs the new shape; the ADR above; tests: new `backend/test/compute-runner-queue.test.ts` (timings row per its `CI TIER:` line), additions to `backend/test/compute-pipeline-routes.test.ts` and `test/admin-compute-pipeline-cli.test.ts`.
Not: the cron guard at `compute-pipeline.ts:1194`, any switch, `backend/src/index.ts`, the heartbeat registry, `dispatchEligible`'s Tapis path, `compute-jobs.ts`, the policy schema, any migration.

## Acceptance
Each item fails with its change reverted. `backend/test/compute-runner-queue.test.ts`, a real migrated D1 with a promoted release R (Zarr input listed for nemar-floor), one registered live cpu runner, `runners.maxLiveJobs.cpu = 3`, five eligible datasets A to E whose serving indexes size them, and F whose index does not:
- `dispatchRunnerEligible` with limit 10 dispatches exactly 3 runner jobs (A, B, C, in id order), each `executor = 'runner'`, `accounting = 'none'`, input `zarr`, `memory_mb` equal to what a named run of the same dataset gets; it ends `live_cap`; a second call dispatches 0; after one job is set finished, a third call dispatches D.
- F is skipped `unsized` on every call, and NO stamp row exists for F afterwards.
- with no registered live runner in the pool, it stops `no_runner` and writes nothing.
- under `recompute: "none"` it dispatches nothing and stops `recompute_none`; under `new`, a dataset with a succeeded Zarr stamp under an earlier tuple is not a candidate; under `all` it is.
- a held tuple stops the run with `registry_drift` and dispatches nothing.
- two calls started together with `maxLiveJobs.cpu = 3` and six candidates create at most 3 live runner jobs in all, and neither throws.
- `PIPELINE_CANDIDATES_SQL` and `PIPELINE_CANDIDATES_SQL_NONPROD` equal their text at this card's base (pinned).
- `backend/test/compute-pipeline-routes.test.ts` also: `executor: "runner"`, `eligible: true`, `dry_run: true` answers the would-dispatch list with `memory_mb`, the `unsized` count and the room, writing nothing; without `dry_run` dispatches; with runners off answers `runners_disabled`.
- `test/admin-compute-pipeline-cli.test.ts` also: `run nemar-floor --executor runner --eligible --limit 2 --dry-run` prints the datasets and `live_left`; the old refusal sentence is gone.
- `(cd backend && bun test test/compute-pipeline-dispatch.test.ts test/compute-pipeline-queue.test.ts test/compute-pipeline.test.ts)` pass unchanged.

## Revert checks
Each alone, one line, confirm it applied, quote the failing test names, restore:
(a) the unsized skip removed (F is claimed and a refused stamp appears); (b) `runnerRoom` replaced by `pipelineRoom`; (c) the scope ignored (`none` dispatches); (d) `tupleHeld` check removed; (e) the no-runner stop removed.

## Gates
- `bun run typecheck`
- `bun run lint`
- `bun test test/admin-compute-pipeline-cli.test.ts test/adr-index.unit.test.ts test/ci-tier-routing.unit.test.ts`
- `(cd backend && bun test test/compute-runner-queue.test.ts test/compute-pipeline-routes.test.ts test/compute-pipeline-dispatch.test.ts test/compute-pipeline-queue.test.ts test/compute-pipeline.test.ts test/compute-pipeline-input.test.ts)`

## Stop conditions
- The runner queue seems to need the INSERT guard, the policy schema, a migration or an index changed: stop and report. Quote `EXPLAIN QUERY PLAN` of the runner statement; a full scan of `compute_pipeline_stamps` per dataset row is a stop.
- Sizing a candidate needs anything other than the single-dataset path's sizing function: stop.
- Any change to `dispatchEligible`'s Tapis behavior or texts: stop.
- The diff outside tests passes about 450 lines: stop and report.

## Timebox
M, 1.5 days; stop and report at 2.5 days. Tier: hard.

## Report
Per the preamble, with the quoted query plan. The PR body carries a "Changelog notes" line: "`nemar admin compute pipeline run <recipe> --executor runner --eligible` dispatches up to the runners' free live slots of the promoted release's eligible datasets (the dry run lists each with its memory); datasets their serving index cannot size are skipped."
