# Card B2d: type-check the Miniflare lifecycle guard

Status: ready after B2c merges
Tier: worker
Timebox: 4 hours
Needs: none
Depends: B2c merged into the G1b epic
Branch: feature/issue-2813-b2d-guard-typecheck
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b2d
Plan: G1b epic #2813, lead ruling on QB2C-TS, 2026-12-04

## Goal

The backend test TypeScript project checks the Miniflare lifecycle guard and its imported modules alongside the existing runtime coverage.

## Context

B2b explicitly registered the lifecycle helper. A single guard registration at B2c's parent exposed 61 diagnostics.
The lead traced the main group to competing Cloudflare Workers and Bun declarations for `Response.json()`.
Use B2c's `typecheck-registration.log` and `typecheck-dependency-paths.txt` as the starting inventory.
Reproduce the single-entry probe on the merged B2c parent.

## Scope

- Add one small typed JSON reader in `backend/src/lib/` and use it at the affected generic response reads reached by the guard.
  Authorized product files are `backend/src/services/github/{contents,bids-tree,repos,issues,workflows,transport}.ts` and, only for remaining reported type-boundary errors, `backend/src/lib/constant-time.ts`, `backend/src/middleware/rateLimit.ts`, `backend/src/routes/zarr-data.ts`, and `backend/src/services/s3.ts`.
- Align the two affected stand-in types in `backend/test/helpers/{compute-s3-standin,s3-manifest-standin}.ts`.
- Register `backend/test/miniflare-lifecycle.test.ts` in `backend/tsconfig.test.json` and raise its backend test-typecheck ratchet floor by one in `test/test-typecheck-ratchet.unit.test.ts`.

## Decided design

- The small reader accepts a real `Response`, awaits its existing `json()` parser once, and expresses its expected result as `T`. Preserve requests, parse errors and downstream behavior.
- Preserve the Cloudflare and Bun type lists, compiler diagnostics, runtime coverage, and test routing. Keep the other changes to type-boundary alignment.

## Acceptance

- `bunx --no-install tsc --noEmit -p backend/tsconfig.json` and `bun run typecheck` each exit 0 after registration.
- `bun test test/test-typecheck-ratchet.unit.test.ts` passes with the backend floor raised by one. Verify explicit guard membership in the test project, and observe the test TypeScript project fail when the original generic parse call is restored in an affected module.
- Run targeted GitHub, manifest, Zarr route and lifecycle suites in local isolation. Quote their counts, show request and parsing behavior is unchanged, and preserve the guard's process tier.

## Gates

`bun run typecheck`; `bunx --no-install tsc --noEmit -p backend/tsconfig.json`; `bun run lint`; `bun run migrations:d1-check`; `bun test test/test-typecheck-ratchet.unit.test.ts test/ci-tier-routing.unit.test.ts`; targeted suites by path; `bunx biome check` on changed TypeScript files.

## Stop conditions

- A fix needs any other product or test file, a change to the configured type lists, a suppression of diagnostics, or a behavior change. Report the exact remaining diagnostics and dependency path.
- A test or probe needs a live service, owner switch, or secret.

## Report

Open one PR into `feature/issue-2813-epic-g1b-test-isolation`, referencing #2813. Report the exact head, the before and after diagnostic counts, scoped changes, gate receipts, revert receipts, and any deviation.
