# Card P5a: observability section for time to publish and availability

Status: ready
Tier: implement
Timebox: M, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: P4
Branch: feature/issue-2718-openneuro-publish-section
Worktree: /Users/yahya/Documents/git/nemar/nemar-observability-worktrees/openneuro-publish-section
Plan: .context/plans/openneuro-24h/plan.md (in nemarOrg/nemar-cli), step P5a

## Goal

dashboard.nemar.org/observability shows an "OpenNeuro mirror" section with time to publish (bucket counts, median and p90 hours, 30-day trend) and availability (complete, under 90 percent, unknown), public aggregates only, with unknown shown as unknown.

## Context

Repository: nemarOrg/nemar-observability, local checkout `/Users/yahya/Documents/git/nemar/nemar-observability` (integration branch `main`; merging deploys production, so only the owner merges). Read its `README.md`, `AGENTS.md` or `CLAUDE.md`, `src/lib/metrics.ts` (the OpenNeuro auto-import block near :475), `src/lib/drilldown.ts`, `src/routes/dashboard/`. It binds nemar-cli's D1 read-only; P4 adds the tables `openneuro_snapshot_times` and `dataset_availability` (read P4's merged migration 0179 on the nemar-cli epic branch for the exact columns). The schema reaches production D1 only at the nemar-cli release, so the section must render "not yet available" when the column or table is missing, never an error and never zero.

## Scope

`src/lib/metrics.ts` (or a new `src/lib/openneuro-publish.ts`), `src/routes/dashboard/` (one section), `src/lib/metric-snapshot.schema.json` if the snapshot gains fields, tests under the repository's test directory. Nothing else.

## Decided design

Settled: computed in the hourly cron from D1 like the other sections; public aggregates only, no dataset ids on the public page (the admin drill-down may list the open misses with cause, behind the existing admin auth); a missing column or table gives the state "not yet available"; the trend stores one point per day in the snapshot history.
The implementer may choose: chart form within the dashboard's existing chart helpers, labels.

## Acceptance

- `bun test` in the worktree passes, including a new test that a D1 without the new tables renders "not yet available" and a seeded D1 gives the expected buckets, median and p90.
- `bun run typecheck` and `bun run lint` exit 0.
- Revert check: rendering a missing table as 0 fails the new test.

## Gates

`bun run typecheck && bun run lint && bun test` exit 0 in `/Users/yahya/Documents/git/nemar/nemar-observability-worktrees/openneuro-publish-section`.

## Repository (overrides the preamble's worktree, base, install and merge lines)

Create the worktree with `git -C /Users/yahya/Documents/git/nemar/nemar-observability worktree add /Users/yahya/Documents/git/nemar/nemar-observability-worktrees/openneuro-publish-section -b feature/issue-2718-openneuro-publish-section origin/main`, run `bun install` at its root, PR base `main`, do not deploy; the owner merges (main deploys production).

## Stop conditions

The read-only D1 binding cannot see the new table; the section needs a dataset id on the public page; the change needs a file outside Scope.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; evidence paths; a revert check per fix; deviations from this card; questions for the lead; patch notes for other owners.
