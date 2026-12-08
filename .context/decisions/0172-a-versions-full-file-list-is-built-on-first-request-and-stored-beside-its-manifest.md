# ADR 0172: A version's full file list is built on first request and stored beside its manifest

**Status:** accepted
**Date:** 2026-12-07
**Accepted:** 2026-12-07
**Owner:** Seyed Yahya Shirazi
**Decided by:** lead ruling, 2026-12-07, under the owner's direction: least Worker processing and delay

Issue #1506, epic #2977, built by #2989.
The owner's direction of 2026-12-07 was the least Worker processing and delay, and the owner approved the lead's suggestions; the design is the lead's ruling after the advisor consult of the same day (`.context/plans/release-0.10.73/research/d5-advisor-ruling.md` on `chore/plan-0.10.73`).
Amends the ADR "The data plane streams a manifest, answers one question per read, and revalidates its edge copy" (0072) on what the `manifest.json` 413 names.

## Context

`manifest.json` refuses a version with more than 38,000 entries with a 413 (the ADR "Manifest URLs are stable data-plane routes", 0095), so `nemar dataset download --http` could not download such a version: the only other way to enumerate its files was one directory listing per directory, each a scan of the whole manifest.
Redirecting to the raw version manifest does not meet the need: it carries `doi` and `concept_doi` for an anonymous deposit, unrepaired checksums (#2118) and storage keys, and is about ten times the bytes of the public entries.

## Decision

`GET /<id>/<version>/files.json.gz`, behind the same visibility gate as every data-plane route, answers with the version's full file list: a JSON array of exactly the entries `manifest.json` serves, built through the route's own entry builder.

- **Built lazily, by the public route.** The first request for a version builds the list from the version manifest and writes it to the bucket at `<id>/version/<tag>-files.json.gz` (`Content-Type: application/json`, `Content-Encoding: gzip`, metadata `source-etag`, `format` (`v1`) and `data-origin`).
  It is never built at publication or by the manifest sweep.
- **Freshness is keyed to the manifest's ETag.** Each request HEADs the stored list, then GETs the manifest with `If-None-Match` set to the stored `source-etag` when the stored `format` and `data-origin` match; a 304 means the list is current and nothing is scanned, and a 200 is the body the list is rebuilt from.
  A re-pull, a checksum repair or a scrub that rewrites the manifest changes its ETag and needs no step of its own.
- **One pass, refused rather than served partial.** Each entry is serialized into a gzip stream as the manifest streams in, and only the compressed bytes are kept.
  Keys must strictly ascend in code point order, which proves in one pass that no path is listed twice; a manifest whose keys do not ascend, with an unusable entry, that is not valid JSON or that has no usable file list answers 500 `full-list-refused`.
- **One shared build per isolate.** Concurrent requests for the same (dataset, tag, source ETag, data origin) on one isolate join one build, handed to `executionCtx.waitUntil` so it finishes even when the request that started it goes away.
  A request waits at most until 30 seconds after the build started, then answers the data plane's 503 with `Retry-After: 30`; a build older than 30 seconds is never joined, and the next request starts its own.
  Across isolates the builds are identical and the last write wins.
- **The answer is a short-lived redirect.** A 302 to a URL signed for 300 seconds, with `Cache-Control: no-store`, so a link handed out before a visibility change cannot outlive the 300-second bound of the ADR "The data plane brokers git-tracked files, and the manifest is the capability list" (0066), and no cache holds the redirect.
- **The scrub removes it.** The scrub tool's plan accepts the file under `<id>/version/`, and its delete-old stage deletes every current list by id after its prune, so none built from a pre-scrub manifest survives.
- The over-bound `manifest.json` 413 names the route as `full_manifest_url`, on the host the request was made to.

## Consequences

- The Worker does the work once per manifest ETag, and only for versions someone asks for; every later request costs one HEAD and one conditional GET.
  One build of a 149,979-entry fixture peaked at 38 to 50 MB of workerd RSS (measured locally, three runs) and stored 6.2 MB gzipped.
- The first request for a large version waits for the build; a build that cannot finish in 30 seconds answers 503 until one does.
- The bucket holds one derived object per requested version under `<id>/version/`, which the publication pipeline does not write; anything that enumerates `<id>/version/` (the scrub, `listManifests`) has to know the `.gz` name, and `listManifests` ignores it because it is not a `.json` key.
- Four failure reasons are recorded (the amendment of 2026-12-07 to the ADR "Production logs are sampled at 0.2, and every server failure is recorded unsampled in Analytics Engine", 0151).
- A reader that does not decode `Content-Encoding` gets the gzip bytes and must decompress them itself.

## Alternatives considered

- **Build at publication.** The manifest is written by the `nemarDatasets/.github` workflow, which would have to duplicate the route's entry builder and the #2118 checksum repair, and every published version would pay for a list most are never asked for; it is not the least Worker work either, since existing versions would still need a backfill.
- **Build in the manifest sweep.** The sweep runs only in production over a 30-day, 50-row window and would never reach an older over-bound version.
- **Redirect to the raw manifest.** Rejected for the reasons in Context.
- **Raise the `manifest.json` bound.** `manifest.json` serializes every entry into one document, so its memory cannot be bounded by reading less (ADR 0072); the bound is what keeps one response inside a Worker.

## Receipts

- `backend/src/services/full-manifest.ts` (`ensureFullList`, `FULL_LIST_BUILD_DEADLINE_MS`, `FULL_MANIFEST_SIGNED_SECONDS`), `fullManifestHandler` in `backend/src/routes/data.ts`, `scripts/scrub/s3/s3-stages.ts`.
- Tests: `backend/test/data-route-full-manifest.test.ts`, `backend/test/data-route-public-links.test.ts`, `test/http-download-full-list.test.ts`, `test/scrub/s3/plan.test.ts`, `test/scrub/s3/delete.test.ts`.
- PR #2989 (the memory measurement and the local workerd abort check).
