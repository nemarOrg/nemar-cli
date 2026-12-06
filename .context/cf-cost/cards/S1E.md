# Card S1E: Record every 5xx and every handler failure unsampled

Status: ready
Tier: worker-hard
Timebox: L, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: S1
Issues: #2634 (part of #2633)
Base: dev
Branch: fix/issue-2634-error-record
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s1e
Plan: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md, section 2.1

## Goal

Every response at or above 500 on every host, and every failure of the queue, email and scheduled handlers, writes one Analytics Engine data point that sampling cannot drop, carrying its ray id and a bounded reason, under a per-isolate cap that counts what it suppresses, so that sampled logs (20% in production since 2026-12-02) lose no failure count.

## Context

Read first:

- #2634: `gh issue view 2634 -R nemarOrg/nemar-cli --json body -q .body`; plan section 2.1.
- `backend/src/index.ts`: the `app` host fork (api, data, zarr, mcp), `api.onError`, and the default export's `queue`, `email` and `scheduled` handlers.
- `backend/src/routes/data.ts`, the `delivery.kind === "missing"` and `"unavailable"` branches of `fileOrIndexHandler`; `backend/src/services/chunked-delivery.ts` (`AnnexDelivery`, every `unavailable` return); `backend/src/middleware/maintenance.ts` (`respond503`).
- `backend/src/services/access-metrics.ts` and `backend/test/mcp-metrics.test.ts`: how this repository writes and tests an Analytics Engine point (a binding whose `writeDataPoint` appends to an array is the accepted test binding).
- `backend/src/services/host-routing.ts`, `backend/src/services/datasetId.ts`, `backend/src/middleware/access-log.ts` (`redactSecretPaths`).
- `backend/test/data-route-manifest-stream.test.ts`, `backend/test/helpers/d1.ts`, `backend/test/helpers/s3-manifest-standin.ts`; tests that import the entry point: `grep -l 'import worker from "../src/index"' backend/test/*.ts`.

Facts the worker cannot derive:

- Analytics Engine samples writes per index value under load; a low-cardinality index (one host) would be sampled hardest, so the index is the dataset id (decision 3). Readers always weight by `_sample_interval`.
- The nm000254 incident alone (8k 503s an hour) would write about 5.8M points a month; the account includes 10M a month across every dataset, so a cap is part of the design.
- Maintenance mode answers every request with 503 (`respond503`); without the cap it would write one point per request.

## Scope

- `backend/src/middleware/server-errors.ts` (new)
- `backend/src/index.ts`: the `app.use` line for the new middleware, `api.onError` (only to set the reason header), and wrappers around the default export's `queue`, `email` and `scheduled` handlers
- `backend/src/routes/data.ts`: only the `missing` and `unavailable` branches of `fileOrIndexHandler` (only to set the reason header)
- `backend/src/services/chunked-delivery.ts`: only a `code` field added to each `unavailable` return
- `backend/src/middleware/maintenance.ts`: only `respond503` (only to set the reason header)
- `backend/src/types/bindings.ts`: only the new optional binding
- `backend/wrangler-sccn.toml`: only two new `analytics_engine_datasets` tables, one top-level and one under `env.dev`; never the `[observability]` blocks
- `backend/test/server-errors.test.ts` (new), `test/unit-pure-timings.json`
- `backend/test/helpers/s3-manifest-standin.ts`: only an added option that answers a fixed status for one object path, signed or not; existing behavior unchanged
- Widened by the lead's ruling on review round 1 of PR #2668 (2026-12-02), each only as decision 7 says: `backend/test/worker-entry-exports.test.ts` (its export-line expectation), `backend/src/routes/zarr-data.ts` and `backend/src/routes/mcp.ts` (only their `onError` handlers)

Everything else is out of scope, in particular `backend/src/middleware/rateLimit.ts`.

## Decided design

Settled:

1. `recordServerErrors` in `backend/src/middleware/server-errors.ts` is the FIRST middleware on `app` (`app.use("*", recordServerErrors)` before the host-fork middleware). After `await next()`, when `c.res.status >= 500`, it records one point. If `next()` throws, it records one point with status 500 and rethrows. A throw from `writeDataPoint` is caught and ignored.
2. The reason is a bounded enum carried from where the failure is known to the middleware by an internal response header, `x-nemar-error-reason`, which the middleware ALWAYS removes before the response leaves (rebuilding the `Response` when its headers are immutable). Values: `annex-head-403`, `annex-head-status`, `annex-get-status` (decision 7), `annex-fetch-error`, `annex-mismatch`, `annex-chunks`, `annex-missing` (from a `code` field each `unavailable` return in `chunked-delivery.ts` now carries, and from the `missing` branch); `maintenance` (from `respond503`); `exception:` followed by the error's `name` when it matches `^[A-Za-z][A-Za-z0-9]{0,39}$`, else `exception:Error` (from `api.onError` and from the middleware's own catch); `unclassified` when no header is present.
3. Point layout, a contract written in the module's doc comment: `indexes` = [the dataset id when there is one, else host kind and status joined by a colon]; `blobs` = [host kind, method, path, ray, colo, dataset id, reason]; `doubles` = [status, suppressed count]. Host kind is `api`, `data`, `zarr` or `mcp` from `resolveHostRoute` on the request URL's hostname, or `queue`, `email`, `scheduled` for handler failures. Path is `redactSecretPaths(url.pathname)` cut to 512 characters, never the query string; for handlers, the queue name, `email`, or the cron expression. Ray is the `cf-ray` request header or empty. Colo is `request.cf?.colo` or empty. Dataset id: the first path segment on the data host, or the segment after `/data/` or `/datasets/` on the api host (with or without `/nemar`), when `isValidDatasetId` accepts it, else empty. No IP address, query string, other header, or body is ever written.
4. Cap: per isolate, at most 120 points per clock minute across every kind. Past it, the middleware counts instead of writing; the next point written in a later minute carries that count in `doubles[1]` and the counter resets. The doc comment gives the reader's formula, `SUM(_sample_interval * (1 + double2))`, and says it is approximate when Analytics Engine samples.
5. The three handler wrappers await the original handler inside `try`; on a throw they record one point (status 500, reason from the error's name as in decision 2) and rethrow. The doc comment states the residual: a job a handler hands to `waitUntil` with its own `.catch` is not recorded.
6. Binding `ANALYTICS_ERRORS`, optional like `ANALYTICS`: dataset `nemar_api_errors` at the top level and `nemar_api_errors_dev` under `env.dev`, each table with a comment (what it holds, that it is written unsampled under the cap, that nemar-observability does not read it yet).

7. Lead ruling on review round 1 of PR #2668 (2026-12-02):
   - A: `worker-entry-exports.test.ts` expects exactly one line matching `^export default ` in `index.ts` and no other `export` line (the wrapper may change the line's text).
   - B: the zarr and mcp sub-apps' own `onError` handlers (`zarr-data.ts`, `mcp.ts`) set the reason with the same helper as `api.onError` (`exception:` and the error's name), so their 500s are not `unclassified`. Nothing else in those files changes.
   - C: a seventh code, `annex-get-status`, for a plain-object GET that answers neither 200 nor a size the manifest names (the streamed path), so a 403 on the GET is told apart from a thrown fetch; one union member, one table entry, one doc line, one test.
   - D: the doc comment's RESIDUALS names what the wrappers cannot see: a queue message the handler retries, gives up on, or logs and acknowledges without throwing (`email-outbox.ts`), and invocations killed for CPU or memory (errors 1101 and 1102), which only Workers Metrics counts. Recording inside the queue handler is filed as an issue (code this PR does not touch); the manager files it.
   - E: caps per kind instead of one shared cap: request responses 120 points a minute per isolate, `maintenance` 5, and the handler kinds (`queue`, `email`, `scheduled`) their own 20, so a flood cannot starve handler failures. Suppressed counts are kept per kind as in decision 4. The doc comment states the fleet bound (isolates times the per-isolate caps) against the account's 10M points a month.
   - F: the doc comment says the dataset holds private dataset ids (the index, blob 6) and private paths, so nemar-observability may show only aggregate counts from it, never a dataset id or a path, on a public page. Ray is cut to 64 characters and method to 16.
   - Tests: case (f) covers each kind's cap; one test per new rule above.

The implementer may choose: helper names, how the test drives the clock for the cap, how it builds its recording binding and its stand-in failure.

## Acceptance

`bun test backend/test/server-errors.test.ts backend/test/access-log.test.ts` passes, and `server-errors.test.ts` drives the real entry point (`import worker from "../src/index"`) with a real D1 and the local S3 stand-in:

- (a) a data-host GET (`https://data.nemar.org/...`, with a `cf-ray` header) for a published annexed file whose plain object answers the signed HEAD with 403: status 503 and the body it has today, no `x-nemar-error-reason` header on the response, and exactly one point: index the dataset id, host `data`, reason `annex-head-403`, that ray, status 503;
- (b) the same request with the object present: a 302 and no point;
- (c) a request whose handler throws: one point with a reason starting `exception:` (if no route the entry point mounts can be made to throw from a test, build a Hono app that mounts `recordServerErrors` and `api` exactly as `index.ts` does, and say so);
- (d) the 503 request with no `ANALYTICS_ERRORS` binding: the same response and nothing thrown;
- (e) maintenance mode `full`: a 503 recorded with reason `maintenance`;
- (f) 130 failing requests inside one minute of the test's clock: 120 points; the first failure in the next minute writes a point whose `doubles[1]` is 10;
- (g) a `scheduled`, `queue` or `email` invocation whose work throws: one point with that host kind, and the error still propagates (if none can be made to throw through the entry point, test the wrapper the entry point uses and pin by reading `index.ts` that all three handlers go through it).

Also:

- `bun test backend/test/data-route-manifest-stream.test.ts backend/test/git-file-broker.test.ts backend/test/manifest-json-cache.test.ts backend/test/compute-buckets-config.test.ts` passes with no edits to those files.
- `bun test backend/test/worker-entry-exports.test.ts backend/test/zarr-data-cache.test.ts backend/test/zarr-data-path-decode.test.ts backend/test/mcp-route.test.ts` passes.
- Revert checks, one at a time, restoring after each: delete the `app.use` line (case a fails); change `>= 500` to `> 503` (case a fails); stop removing the reason header (case a fails); remove the cap (case f fails).

## Gates

From the worktree root:

- `bun run typecheck`
- `bun run lint`
- `cd "$(git rev-parse --show-toplevel)" && git diff --name-only --diff-filter=d origin/dev...HEAD | grep -E '\.(ts|json)$' | xargs -r bunx biome check --no-errors-on-unmatched` (git prints paths from the repository root, so run it there: from `backend/` Biome reports `Checked 0 files` and passes vacuously); when the diff holds a `.ts` or `.json` file, its output must report `Checked` with at least 1 file
- `bun test test/ci-tier-routing.unit.test.ts`
- Not run: the full suite, because it is the integration gate.

## Stop conditions

- The middleware cannot see zarr or mcp responses without changing their sub-apps.
- Any change would alter a response's status, body, or a header other than removing the internal reason header.
- The 503 in case (a) cannot be produced without production changes beyond Scope.
- A gate fails twice for a reason that is not mechanical.

## Report

Your final message is the report, at most 25 lines: pull request (PR) number and head commit hash; gates run with their quoted last lines; a revert check per rule; deviations from this card; questions for the lead; a patch note for nemar-observability with the dataset's layout.
