# Card B2c: complete Miniflare recovery coverage

Status: ready after B2b
Tier: worker
Timebox: 4 hours
Needs: none
Depends: B2b is settled and any B2b PR is merged into the epic (both can change the helper and its callers).
Branch: feature/issue-2813-b2c-miniflare-callers
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b2c
Plan: G1b epic #2813, Part of #2332 and #1885
Problem class: P9 (a test's abandoned state can affect later tests)

## Goal

Every in-scope suite that keeps Miniflare across tests has time to recover a dead instance. Recovery applies migrations and per-instance seeds again, and callers use bindings from the new instance.

## Context

Read the merged #2821 helper at 0760aa3d and the B2b result first.
The #2821 review left F1, callers whose hooks can time out before the lifecycle helper finishes, and exposed a `setup` option for seeds such as those in `backend/test/compute-jobs.test.ts`.
`startEngines` is an indirect user of `miniflareD1`. Inventory direct and transitive callers before editing.
The handoff's estimates of roughly 17 Miniflare D1 users and 70 harness callers are planning estimates. Report the actual inventory, including which callers keep an instance across tests and which already isolate it.

## Scope

- `backend/test/helpers/{miniflare-lifecycle,compute-ledger,compute-engines,compute-harness,compute-lifecycle-fixture}.ts` as required for the existing lifecycle API and fixtures.
- Test callers in `backend/test/` and `test/` identified by the inventory, limited to per-file setup, recovery hook registration, fresh binding access, and teardown. Existing per-test isolated instances can keep their lifecycle.
- Extend `backend/test/miniflare-lifecycle.test.ts` or add a focused process-tier guard if the existing guard cannot cover the caller regression. No product code, workflow edits, or dependency changes.
- `backend/tsconfig.test.json`, to register the existing lifecycle guard.

## Decided design

- Reuse `keepMiniflareForFile`, `miniflareD1ForFile`, and the compute harness's `setup` contract. Share the existing recovery budget with each hook that can replace an instance, allowing the existing in-hook cleanup to complete within its measured budget.
- Seed data that belongs to an instance during its start, after migrations, on both initial start and replacement. Keep per-test seed and cleanup ownership intact. Callers read the current binding after the recovery hook.
- Preserve the Bun SQLite coverage of the dual-engine suites and the real workerd D1 coverage. Do not replace either engine with a mock.

## Acceptance

- Provide an inventory with each caller's hook budget, seed ownership and disposition. Account for wrappers such as `startEngines` and any B2b migrations.
- A real Miniflare recovery test demonstrates that the next test gets a live binding with its expected seed after replacement. Revert checks separately remove the setup migration and the adequate recovery hook budget. Quote each failing assertion and the restored result.
- Run targeted tests for each changed caller group and the lifecycle guard, in passing sized batches that preserve per-file process isolation requirements where applicable. Report file and test counts and any intentional baseline skips.
- Register `backend/test/miniflare-lifecycle.test.ts` in `backend/tsconfig.test.json` with zero new diagnostics. Run `bun run typecheck` after registration.

## Gates

`bun test backend/test/miniflare-lifecycle.test.ts`; `bun test` by changed test path; `bun test test/ci-tier-routing.unit.test.ts`; `bun run typecheck`; `bun run lint`; `bun run migrations:d1-check`; `bunx biome check` on touched TypeScript files.

## Stop conditions

- B2b leaves uncertainty about the helper API or the reproduction.
- A caller needs a change to production code, a dependency, the workflow, a live service, or materially different seed semantics.
- Either engine would lose existing coverage or a replacement would silently discard data required by a later test.

## Report

Open one PR into `feature/issue-2813-epic-g1b-test-isolation`. Report its head, inventory, quoted gates and revert checks, deviations, and evidence paths. Reference #2813, #2332 and #1885.
