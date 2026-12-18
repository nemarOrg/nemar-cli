# F1b: a production tick on its own cron trigger feeds the runners under the owner's switch

Status: ready
Tier: hard
Timebox: M, 1.5 days; stop and report at 2.5 days or two failed approaches
Needs: none
Depends: F1a
Branch: feature/issue-3268-runner-feed-cron
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-f1b
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps F1b

Base: `feature/epic-0.10.79` with F1a merged. Fixes #3268.

## Owner decisions (2026-12-17)
- The runner feeder gets its OWN owner switch beside the compute switches: `COMPUTE_RUNNER_FEED_ENABLED`, on only as the exact string `"1"` and only together with `COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED`. `backend/test/compute-switches-flag.test.ts` is amended to name it and assert it is set in no table of `backend/wrangler-sccn.toml`; the owner sets it later in a reviewed PR. This PR sets it nowhere.
- The cron may dispatch to runners under that switch (ADR amendment).

## Lead rulings (2026-12-18, design review of the pack)
- Cadence: every 30 minutes, on its OWN cron trigger (`"10,40 * * * *"`, a new `RUNNER_FEED_CRON` constant, the shape of `HELD_IMPORT_SWEEP_CRON` at `backend/src/index.ts:1094-1104`), so it gets a fresh invocation and its D1 statements never share the 30-minute tick's allowance, whose stated bounds already sum to 1,101 against 1,000 (`backend/src/lib/invocation-budget.ts:50-63`, #2776). Adding the schedule to `[triggers] crons` of `backend/wrangler-sccn.toml` (`:146`, production) is allowed; the dev table's crons are unchanged.
- The cron guard at `compute-pipeline.ts:1194` (`cron && executor !== "tapis"` refuses `recipe_not_automatic`) becomes: a cron dispatch with `executor === "runner"` is refused `runner_feed_off` unless `computeRunnerFeedEnabled(env)`, so the service boundary re-checks the switch; a cron dispatch to any other non-Tapis executor stays refused as today.

## Goal
In exact production with `COMPUTE_RUNNER_FEED_ENABLED`, `COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED` all `"1"`, a tick on its own cron trigger runs F1a's runner queue for every `autoDispatch` recipe that lists the runner executor, so a promotion's recompute drains onto the runners without a person; with the switch off the tick reads and writes nothing.

## Context
- F1a's merged diff (`dispatchRunnerEligible`, `backend/src/services/compute-pipeline-runner-queue.ts`): read it first.
- The switches: `backend/src/services/compute-switches.ts:42-63` (`isOne`, `computeRunnersEnabled`); `backend/test/compute-switches-flag.test.ts` (`SWITCH_NAMES` 46-51; "the daily dispatcher's switch is set nowhere"); `backend/src/types/bindings.ts:133`.
- The own-invocation pattern: `HELD_IMPORT_SWEEP_CRON` (`backend/src/index.ts:129`, `:1094-1104`), `backend/wrangler-sccn.toml:142-146` (the crons and their comment block). Production-only jobs are absent from `DEV_CRON_ALLOWLIST` (`backend/src/services/cron-safety.ts:54`).
- Heartbeats: `backend/src/services/heartbeat-registry.ts:219-240`; tests `test/heartbeat-registry.unit.test.ts`, `test/scheduled-heartbeat-wiring.unit.test.ts`.
- Budgets: `backend/src/lib/invocation-budget.ts` (`SUBREQUESTS_PER_INVOCATION`, `D1_QUERIES_PER_INVOCATION`); the daily dispatcher's COST docblock (`compute-pipeline-dispatch.ts:1-75`) is the model.

## Decided design
1. **The tick.** `runComputeRunnerFeedCron(env)` in F1a's file: returns null outside exact production (`isExactProduction`) before reading anything; returns `{ outcome: "off" }` touching nothing unless `computeRunnerFeedEnabled(env)` (new in `compute-switches.ts`: `computeRunnersEnabled(env) && isOne(env.COMPUTE_RUNNER_FEED_ENABLED)`); otherwise syncs the stamps once and runs `dispatchRunnerEligible` for each recipe in `RECIPE_TRAITS` with `autoDispatch` and `runner` in `executors`, with `sync: false`, `actor: { kind: "cron" }`, sharing one per-tick bound of `COMPUTE_PIPELINE_RUN_PER_INVOCATION` (10) and skipping a pool once its room is 0. It never throws; failures are fixed words (`policy_unreadable`, `run_failed`).
2. **The trigger.** `export const RUNNER_FEED_CRON = "10,40 * * * *"`; `scheduled()` branches on `event.cron === RUNNER_FEED_CRON` (as for the held-import sweep) to `beat("compute-runner-feed", ...)` with one log line only when it dispatched or failed; the production `crons` list gains the schedule with a comment line beside the others naming it production-only; not in `DEV_CRON_ALLOWLIST`.
3. **The guard.** As the lead ruling says, at `compute-pipeline.ts:1194`; the comment above it is rewritten to say the runner feed dispatches automatic recipes to runners under its own switch.
4. **Cost, both budgets.** A docblock on `runComputeRunnerFeedCron` in the daily dispatcher's COST shape, stating subrequests AND D1 queries separately: the sync (at most 50 open stamps, 5 to 9 statements each), at most 10 dispatches (about 25 subrequests each, their D1 share stated), one serving-index read per candidate, up to 10 extra tries (ADR 0143 GitHub reads), the candidate and room reads. Exported `RUNNER_FEED_TICK_WORST_CASE = { subrequests, d1Queries }` with a test that recomputes both from their terms and asserts `subrequests < SUBREQUESTS_PER_INVOCATION` and `d1Queries < D1_QUERIES_PER_INVOCATION` (the tick has its own invocation).
5. **Heartbeat.** `worker("compute-runner-feed", "30m")` after `compute-runner-queue`; the wiring test's counts stated as the base plus this one.
6. **The switch test.** `SWITCH_NAMES` gains `COMPUTE_RUNNER_FEED_ENABLED`; a new test "the runner feed's switch is set nowhere"; the switch-rule test gains its exact-"1" and environment cases. `bindings.ts` gains `COMPUTE_RUNNER_FEED_ENABLED?: string`; `wrangler-sccn.toml` names it only in a comment beside `COMPUTE_PIPELINES_DISPATCH_ENABLED`'s line.
7. **ADR.** Extend F1a's amendment to the ADR "A job names its executor and its accounting class and a workstation runner pulls its work" with the owner decision, the own trigger and cadence, the switch rule, the guard, and that `COMPUTE_PIPELINES_DISPATCH_ENABLED` still governs only the Tapis queue; one line in the ADR "The compute gateway records every tenant job and keeps the ledger in Expanse service units" pointing to it.

The implementer may choose: helper names; the log line's word order.

## Scope
`backend/src/services/compute-pipeline-runner-queue.ts` (the tick), `backend/src/services/compute-pipeline.ts` (the guard at ~1194 and its comment only), `backend/src/services/compute-switches.ts`, `backend/src/types/bindings.ts`, `backend/src/index.ts` (the constant import and the cron branch only), `backend/src/services/heartbeat-registry.ts`, `backend/wrangler-sccn.toml` (the production `crons` line and comment lines only), the two ADRs, tests: new `backend/test/compute-runner-feed.test.ts`, additions to `backend/test/compute-switches-flag.test.ts`, `test/heartbeat-registry.unit.test.ts`, `test/scheduled-heartbeat-wiring.unit.test.ts`.
Not: any `[vars]` value or secret, the dev crons, F1a's queue logic, `dispatchEligible`, the policy schema, any migration.

## Acceptance
Each item fails with its change reverted. `backend/test/compute-runner-feed.test.ts`, F1a's fixture (promoted R, one live cpu runner, `maxLiveJobs.cpu = 3`, sized datasets A to E):
- `runComputeRunnerFeedCron`: in `development` returns null and touches no table (`PRAGMA data_version` or a statement counter before and after); in production with `COMPUTE_RUNNER_FEED_ENABLED` absent, `"true"` or `" 1"` returns `outcome: "off"` and touches no table; with the three switches `"1"` it dispatches A, B, C and its result names each recipe's count and stop word.
- a cron `dispatchPipelineJob` with `executor: "runner"` and the feed switch off is refused `runner_feed_off`; with it on, it dispatches; a cron dispatch with any other non-Tapis executor stays `recipe_not_automatic`.
- `RUNNER_FEED_TICK_WORST_CASE` equals the sum of its stated terms for both budgets, each under its per-invocation limit.
- `scheduled()` with `event.cron === RUNNER_FEED_CRON` in production runs the feed and nothing of the 30-minute block (the wiring test); the production crons list holds the schedule.
- `backend/test/compute-switches-flag.test.ts`: `COMPUTE_RUNNER_FEED_ENABLED` appears in no table; `computeRunnerFeedEnabled` is true only for exactly `"1"` with `COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED` `"1"`.
- `test/heartbeat-registry.unit.test.ts` and `test/scheduled-heartbeat-wiring.unit.test.ts` pass with `compute-runner-feed` registered and wired.

## Revert checks
Each alone, one line, confirm it applied, quote the failing test names, restore:
(a) `computeRunnerFeedEnabled` returns `computeRunnersEnabled(env)` alone; (b) the `isExactProduction` guard removed; (c) the guard at ~1194 restored to refuse every non-Tapis cron (the feed dispatches nothing with the switch on); (d) the guard made to allow runners without the switch; (e) the switch added to `[vars]` (the flag test fails); (f) the heartbeat entry removed.

## Gates
- `bun run typecheck`
- `bun run lint`
- `bun test test/heartbeat-registry.unit.test.ts test/scheduled-heartbeat-wiring.unit.test.ts test/adr-index.unit.test.ts test/ci-tier-routing.unit.test.ts`
- `(cd backend && bun test test/compute-runner-feed.test.ts test/compute-runner-queue.test.ts test/compute-switches-flag.test.ts test/compute-pipeline-dispatch.test.ts test/compute-pipeline.test.ts test/invocation-budget.test.ts)`

## Stop conditions
- Either worst case does not fit its per-invocation limit: stop and report the terms.
- A test or document in the repository states a cron-trigger count limit that a fifth production schedule would exceed: stop and report (the owner decides which schedule to share).
- Any change would set the switch in a file or an environment: stop.
- The diff outside tests passes about 350 lines: stop and report.

## Timebox
M, 1.5 days; stop and report at 2.5 days. Tier: hard.

## Report
Per the preamble, with the computed worst-case terms. The PR body carries a "Changelog notes" line: "A production tick every 30 minutes, on its own trigger, fills the runners from the eligible queue under the owner's new `COMPUTE_RUNNER_FEED_ENABLED` switch, which this release leaves unset." The PR body also tells the owner: the default `runners.maxLiveJobs.cpu` is 64 (`shared/contract/compute.ts:1291`) unless the policy sets it; production's policy sets cpu 12, gpu 4 today.
