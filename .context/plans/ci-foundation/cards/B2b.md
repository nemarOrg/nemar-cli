# Card B2b: Miniflare's synchronous proxy losing step (diagnosis, then the class fix)

Status: ready
Tier: worker-hard
Timebox: L, 8 hours; escalate at 12 hours or two failed approaches
Needs: none
Depends: B2 (#2821) merged into the epic (the lifecycle helper is the place a fix lands)
Branch: feature/issue-2813-b2b-sync-proxy
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b2b (create after B2 merges: `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin && git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b2b -b feature/issue-2813-b2b-sync-proxy origin/feature/issue-2813-epic-g1b-test-isolation`)
Plan: G1b proposal P1, accepted by the manager (2026-12-03); epic #2813
Problem class: P2 (shared process state; a test-infrastructure channel that one test can break for the rest of its file)

## Goal

Find why Miniflare's synchronous proxy channel loses step under load (`AssertionError: false == true` at `message?.id === id`, after which every later synchronous proxy read in the file fails), and make one such loss fail one test instead of the rest of the file.

## Context

- Seen by the B2 implementer on the unchanged base: `bun test backend/test/compute-derivatives.test.ts` under load (two heavy backend files beside it) failed 41 of 137 in 1 of 2 runs; the first failure is the assertion above in Miniflare's synchronous proxy client, and every later `prepare` (a synchronous proxy call) fails.
- The MeSH epic's PR #2819 saw the same assertion in `mesh-store-d1` (read its failing run from the PR's checks).
- B2's helper (`backend/test/helpers/miniflare-lifecycle.ts`) probes with `SELECT 1` before each test; a D1 probe goes through `prepare`, so it should see a lost-step channel and replace the instance. Whether it does is the first measurement.
- Miniflare source is in `node_modules/miniflare` (backend); read the synchronous proxy client there (search for `message?.id === id`), and resolve the version through the installed package, not memory.

## Scope

- `backend/test/helpers/` (the lifecycle helper, if the fix belongs there), a scratch reproduction in your scratch folder, and a guard test in `backend/test/` (process tier if it needs a child, as B2's guard does). At most 6 files.
- Nothing in `backend/src/`; no change to `node_modules`, `bunfig.toml` or a dependency version (a dependency change is a separate card; report it).

## Decided design

- Measure first: reproduce the assertion (loaded runs of `compute-derivatives`, five runs, load average recorded); record what precedes it (a timed-out test, an abandoned synchronous call, two synchronous calls interleaved from different tests) and whether B2's probe sees it.
- If the probe sees it and replacing the instance restores the file: the fix is that the probe runs for the files that hit it (they move onto the helper), plus a guard that reproduces the loss and proves the next test passes.
- If the probe does not see it: extend the probe so it does (a bounded synchronous proxy call), with the same guard.
- If the cause is a test abandoning a synchronous call mid-flight, say which tests do it; the fix still lives in the helper, not in each test.
- No skip, no retry of a test body, no assertion changed, no Bun timeout default change.

## Acceptance

- The PR body holds the measurement: what precedes the loss, how often (runs, load), and whether the probe sees it, before and after.
- The guard proves a lost-step channel fails at most the test it happened in; revert check, quoted: the probe change removed, the guard fails the way the loaded run did.
- `bun test backend/test/compute-derivatives.test.ts` passes 5 loaded runs in a row on the branch (quote the pass lines and load average).

## Gates

`bun run typecheck`; `bunx biome check` on every touched file; `bun test test/ci-tier-routing.unit.test.ts`.

## Stop conditions

- The loss does not reproduce in 10 loaded runs: report the runs and stop.
- The fix needs a Miniflare or workerd version change, product code, or more than 6 files: report and stop.

## Report

Per the preamble: PR number (base `feature/issue-2813-epic-g1b-test-isolation`, body "Part of #2332, #1885"), head hash, the measurement, gate lines, the revert check, deviations, "not run, would check" lines.

## Added evidence (lead via G2, 2026-12-03)

- `compute-derivatives` storing-tick test "a 1,500-file product is stored by the tick in 30 passes..." timed out at 24,738 ms on PR #2814 (run 47271458467, job 144835111834). Check whether it precedes the lost-step assertion or is its own load timing.
