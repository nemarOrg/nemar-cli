# Card E2a: records.json is served with an ETag, answers a conditional GET, and is held at the edge

Status: ready
Tier: implement
Timebox: M, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: none
Branch: feature/issue-3155-records-etag
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-e2a
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps (E2), Owner decisions

## Goal

`GET data.nemar.org/<id>/<version>/records.json` answers with a strong `ETag` derived from the stored bytes, answers `304 Not Modified` to a matching `If-None-Match`, and is served from the Workers Cache API on a hit (the public gate still runs first on every request), so EEGDash can poll every public dataset's records cheaply.

## Context

- Issue #3155 (owner decision 2026-12-14, EEGDash option a): no new API; NEMAR completes and enriches `records.json`; it "has no ETag and no edge cache". This card is the serving half; E2b is the emitter and backfill in `nemarDatasets/.github`; E2c is the docs.nemar.org page.
- The route: `backend/src/routes/data.ts`, `recordsJsonHandler` at about line 2019 and its registration at about 2072 (line numbers at epic head `13577e518`; re-find on yours). It runs `loadPublicGate` (ADR 0173: the cached public gate, purged when a dataset stops being public), then `resolveVersion` (D1), then `loadRecords` (`backend/src/services/s3.ts` about 1046, through `loadVersionJson` about 962, which returns only the text). Today it sends `Cache-Control: public, max-age=300, s-maxage=86400, stale-while-revalidate=86400` but a Worker response is not held by the CDN unless the Worker puts it in the Cache API.
- The edge cache pattern to copy: `edgeCache()` (`data.ts` about 160, `caches.default` or null under `bun test`) and `deferOf(c)` (about 175, `waitUntil` for the put). ADR 0173 ("The data plane's public gate answer is cached, and purged when a dataset stops being public") keeps the gate first on every request, before any response cache is read: a dataset made private is refused by the gate even if its records are in the cache.
- records.json is regenerated in place for a version (E2b's fleet regeneration overwrites the same S3 key `<id>/version/v<X.Y.Z>-records.json`), so the version is NOT an immutable cache key for these bytes.
- Tests to copy: `backend/test/data-route-d1-counts.test.ts` and `backend/test/data-route-path-answer-cache.test.ts` (real migrated D1, a `Bun.serve` S3 stand-in reached through `S3_ENDPOINT_URL` / `testS3EndpointOverride`, a test-installed `globalThis.caches`). `test/data-records-route.test.ts` pins registration and the static-passthrough rule.

## Scope

`backend/src/routes/data.ts` (`recordsJsonHandler` only, plus one small exported helper if needed), `backend/src/services/s3.ts` (a `loadRecords` variant that also returns the S3 response `ETag` header, or the bytes' hash; `loadSummary` unchanged), new `backend/test/data-records-etag.test.ts` (one row in `test/unit-pure-timings.json` if its `CI TIER:` line is pure), `test/data-records-route.test.ts` (only if a pinned assumption changes, and say which).
Not: the summary or manifest handlers, `loadPublicGate`, ADR 0173's purge path, the records-ready callback, any migration, `nemarDatasets/.github`.

## Decided design

Settled:
1. **ETag.** Strong, `"sha256:<64 hex>"` of the exact bytes served (computed with `crypto.subtle.digest` on the text's UTF-8 bytes), the same form the data plane uses for files (`ETag: "${file.checksum}"`, `data.ts` about 1453). Not S3's ETag (multipart ETags are not content hashes, and the form would differ from the file answers).
2. **Conditional GET.** `If-None-Match` matching the ETag (exact, or `*`, or one of a comma list; a `W/` prefix on the request's value is compared by its opaque part) answers `304` with no body, the same `ETag` and `Cache-Control`. The gate and `resolveVersion` still run first; a 304 is never sent for a dataset the gate refuses.
3. **Edge cache.** After the gate and the version resolve, look up the Cache API with key `https://data.nemar.org/__edge/records/v1/<dataset_id>/<resolved version tag>` (one constant prefix, exported for the test); on a hit, answer from it (with the conditional rule above). On a miss, read S3, and `waitUntil` a put of a 200 copy with `Cache-Control: public, max-age=3600` (one hour: a regenerated records.json is visible within an hour; no purge is added). The client-facing `Cache-Control` becomes `public, max-age=300, s-maxage=3600, stale-while-revalidate=86400` (s-maxage down from 86400 for the same reason). A 404 and every error stay `no-store` and are never cached.
4. **Header on a hit.** Add `X-Nemar-Cache: hit|miss` (records only), so the post-deploy check can tell them apart from outside.
The implementer may choose: the helper's name and whether the hash is computed once at put time and stored as a header on the cached copy (preferred) or on every hit.

## Acceptance

Each item fails with its change reverted. New `backend/test/data-records-etag.test.ts` (real migrated D1 with one public dataset and one published version, an S3 stand-in serving a records body, a test-installed cache):
- a first GET answers 200, `ETag` equal to `"sha256:" + sha256(body)` computed in the test, `X-Nemar-Cache: miss`; a second GET answers `X-Nemar-Cache: hit` and makes no S3 request (the stand-in's request count is unchanged);
- a GET with `If-None-Match` equal to that ETag answers 304 with an empty body; with a different value answers 200;
- after the dataset is set private in D1 (and the gate cache purged as the test suites already do), the GET answers 404 although the records copy is still in the cache;
- an S3 404 answers 404 `no-store` and leaves nothing in the cache; an S3 503 answers 503 and leaves nothing in the cache;
- `latest` resolves to the newest version and its cache key names that version's tag.
- `bun test test/data-records-route.test.ts` passes.

## Revert checks

One line each, confirm the mutant applied, quote the failing test names, restore: (a) the ETag computed over an empty string; (b) the 304 branch removed; (c) the cache lookup moved before `loadPublicGate`; (d) a 404 put in the cache.

## Gates

- `bun run typecheck`
- `bun run lint`
- `bun test test/data-records-route.test.ts test/ci-tier-routing.unit.test.ts`
- `(cd backend && bun test test/data-records-etag.test.ts test/data-route-d1-counts.test.ts test/data-route-path-answer-cache.test.ts)`

## Stop conditions

- The gate cannot run before the cache lookup without a second D1 read per hit: stop and report the count.
- The cache key would need the dataset's visibility or a purge to stay correct: stop (ADR 0173's purge is out of scope).
- The diff outside tests passes about 200 lines: stop and report.

## Report

Per the preamble. The PR body carries a "Changelog notes" line: "`data.nemar.org/<id>/<version>/records.json` now carries a content ETag, answers conditional requests with 304, and is held at the edge for an hour."
