# Card S2C: Per-path answer cache for data-file requests (ADR 0150, manifests of at least 256 KiB)

Status: ready
Tier: worker-hard
Timebox: L, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: S2 merged (#2664)
Issues: #2635 (part of #2633)
Base: dev
Branch: feature/issue-2635-path-answer-cache
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s2c
Plan: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md, section 2.2; ADR 0150 (`.context/decisions/0150-a-data-file-path-is-looked-up-in-an-etag-keyed-index-and-the-scan-becomes-the-fallback.md`), Decision items 1, 2, 3, 5 and 6 and the 256 KiB floor of item 4, Invariants I1 to I16

## Goal

A file request whose dataset, resolved version tag, vouched manifest ETag and normalized path a scan in the same data center has already answered as a file is answered from a per-path Cache API entry instead of a scan, only for manifests of at least 256 KiB, with every response identical to today's except the `Server-Timing` manifest stage, which reads `desc="answer"`.

## Context

Read first: ADR 0150 on `origin/dev` (this card was fitted to #2664's head `2f55dee84cc8e8ff6db67ac6a49382398ce95096`), its Decision items 1 to 6, Invariants I1 to I16, and the Consequences entries "What operators see in `Server-Timing`", "HEAD requests and the directory listing's prior-version comparison" and "Each request spends Cache API calls"; plan section 2.2; `backend/src/services/manifest-source.ts` (`readManifest`, the edge copy, `manifestCacheKey`, `MANIFEST_TRUST_WINDOW_MS`, `MANIFEST_CACHE_TTL_SECONDS`, `CACHE_STALL_MS`, `matchEdgeCopy`, `pipeToSink`, `ManifestReadSource`, `ManifestRead`, the answer memo and `manifestAnswerKey`), `backend/src/services/manifest-queries.ts` (`ResolvePathQuery`), `backend/src/services/data-router.ts` (`normalizeBidsPath`), `backend/src/routes/data.ts` (`queryManifest`, `fileOrIndexHandler`, `serverTimingHeader`), `backend/src/services/manifest-json-cache.ts` (an ETag-keyed response cache precedent); `backend/test/data-route-manifest-stream.test.ts` (the real D1, the S3 stand-in, `withClockAdvanced`, nm000132's `v1.1.1` fixture and the `v1.0.0` derived from it) and `backend/test/helpers/cache.ts` (`DrainingCache`, its `matches` and `puts` counters).

Facts:

- S4's 297-second production sample (measured, 2026-12-02): 73.9% of 2,422 data-file requests repeated a dataset, version and path requested in the previous 60 seconds (72.3% in the same data center), at 3.93 requests per distinct path. Isolates do not share the per-isolate memo; this cache is shared by every isolate in a data center.
- The path index (cards S3 and S5) waits on the owner's D1 gate (O7) and is not in this card. Until it ships, this cache is the only layer between the memo and the scan; when it ships, it sits in front of this cache (ADR 0150, item 5).
- nm000132's `v1.1.1` manifest is 341,263 bytes (ADR 0150 receipts, measured), above the floor.
- The edge copy is stored with a chunked body and no `Content-Length`, so the floor is decided by the bytes the scan reads, not by a header.

## Scope

- `backend/src/services/manifest-source.ts`
- `backend/src/services/manifest-queries.ts`: only `ResolvePathQuery`, to expose the path it normalized (ADR 0150, item 2)
- `backend/src/routes/data.ts`: only `queryManifest`, `fileOrIndexHandler`, `FileTiming` and `serverTimingHeader`
- `backend/test/data-route-path-answer-cache.test.ts` (new), `backend/test/manifest-source-path-answer.test.ts` (new, only if needed), `test/unit-pure-timings.json`
- Only when Decided design item 11 applies: ADR 0150's `Status` line, a new `**Accepted:**` line and the gate's reading in that ADR, and its two entries in `.context/decisions/README.md`

No existing test file is edited. Out of scope: every other route and caller of `readManifest`, `backend/src/services/manifest-scan.ts`, `backend/src/services/manifest-answer-memo.ts`, `backend/src/services/data-router.ts`, `backend/src/services/manifest.ts`, the path index, and every other part of ADR 0150.

## Decided design

Settled by ADR 0150 and the owner's D2 answer of 2026-12-02. Where ADR 0150 on `origin/dev` says otherwise, the ADR wins (see Stop conditions).

1. Order (ADR items 1 to 3, I1, I16): `fileOrIndexHandler` runs `loadPublishedDataset`, then `resolveVersion`, then the manifest read. Inside `readManifest` the layers are, in order: the edge copy's ETag, vouched for as today; the per-isolate answer memo (unchanged); the per-path answer cache; the scan (unchanged). Nothing is read from the per-path cache before the gate.
2. Lookup key (ADR item 2, I12): `ResolvePathQuery` exposes the path `normalizeBidsPath` returned for it, and `fileOrIndexHandler` hands that value to `readManifest` through `queryManifest`; the route never normalizes a second time. A null path (invalid) or an empty one (the root) skips the per-path cache. Only the two `ResolvePathQuery` reads in `fileOrIndexHandler` pass a lookup key: the file-or-directory read and the directory listing's prior-version comparison (which asks for a directory, misses and scans as today). The tombstone walk, `metadata.json`, `manifest.json` and every other caller pass none, and a read without a lookup key behaves exactly as today.
3. Freshness (ADR item 2, I3): the per-path cache is read only with the ETag `readManifest` has just vouched for, at the two points the memo is consulted today: inside `MANIFEST_TRUST_WINDOW_MS`, or after S3 answered 304. After a 304 the copy is restamped whichever layer answers, as a memo hit restamps it today (`pipeToSink`, no scan). A read that takes its body from S3 (`rewrite`) does not read the per-path cache. A rewritten manifest has a new ETag, so its old entries are unreachable.
4. Key (ADR item 5, I2, I13, I15): `<origin>/__nemar-internal/manifest-answer/v1/<dataset>/<version tag>/<ETag>/<normalized path>`, where the origin is the request's (as `manifestCacheKey` uses it), the version tag is `toVersionTag` of `resolveVersion`'s answer (never `latest`), the ETag is the vouched S3 ETag with its quotes, and the path is item 2's lookup key; each of the four components is `encodeURIComponent`-escaped. No hash of the path and no `.json` suffix.
5. What is stored (ADR item 5, I5, I10, I14): only a `ResolvePathQuery` answer of kind `file`, as `{ header, entry }` (the manifest header fields the scan returned, and the entry exactly as the scan built it); never a directory, an absent or invalid path, a presigned URL, a HEAD outcome, or anything that depends on the request or on S3's state. A hit is rebuilt into exactly the `{ kind: "file", path, file }` answer, with the same `created`, that the scan would have produced, and reaches the same code a scan's `file` answer reaches (I9). An entry or header that `JSON.stringify` would not write back as itself (a non-finite number such as `1e999`, or negative zero) is not stored.
6. When it is written (ADR item 5): by a put handed to `waitUntil` after `finish()` produced the answer, only for a `file` answer that a scan on this request produced (source `fresh`, `revalidated` or `rewrite`) under a non-null ETag; never for an answer from the memo or from the per-path cache. It is stored with `Cache-Control: max-age` of `MANIFEST_CACHE_TTL_SECONDS` (seven days, the edge copy's lifetime). A put that fails or stalls never delays the answer past `CACHE_STALL_MS` and never changes it.
7. The floor (owner's D2 answer; ADR item 4, "The 256 KiB floor", and item 5): the scan counts the bytes it reads, in `manifest-source.ts` from the chunks it feeds `scanManifestStream`. A per-path entry is written only when this request's scan read at least 262,144 bytes (256 KiB). An isolate whose scan read a manifest of fewer bytes records that in the answer memo under that dataset, version and ETag, and from then on skips the per-path cache for it (no `match`).
8. Misses (ADR I5, I11): a `match` that throws, no entry, or an entry that does not parse or lacks `header` or `entry` is a miss and falls through to the scan, never to a 404; the scan's `file` answer then replaces the entry. The per-path cache never answers a 404 of its own.
9. The memo (ADR item 3): an answer from the per-path cache is memoized under `resolve:` plus the raw path, like a scan's, so the next request for it on the same isolate answers `desc="memo"`.
10. `Server-Timing` (ADR Consequences): `ManifestReadSource` gains `"answer"`, so a per-path hit reads `manifest;dur=...;desc="answer"`. No stage is added: the `index` stage and `build;desc="scheduled"` belong to the index.
11. ADR 0150's acceptance (its `Accepted when` line): only if the manager's live facts say O7's reading failed the D1 gate before this pull request merges, this pull request also sets the ADR's `Status` to `accepted`, adds the `**Accepted:**` line under `Date` per `.context/decisions/README.md`, records the gate's reading and that no index is built, and updates the ADR's two entries in `.context/decisions/README.md`. Otherwise nothing under `.context/decisions/` changes and the ADR stays `proposed`.

The implementer may choose: function names and signatures; how the lookup key and the byte count reach `readManifest` and `queryManifest`; the memo descriptor of the under-floor record (one no caller uses); how the put runs without an execution context, within item 6's bound.

## Acceptance

- `git diff --diff-filter=M --name-only origin/dev...HEAD -- backend/test test` prints nothing, or only `test/unit-pure-timings.json`.
- `bun test backend/test/data-route-manifest-stream.test.ts backend/test/manifest-source.test.ts backend/test/manifest-answer-memo.test.ts backend/test/manifest-json-cache.test.ts backend/test/manifest-queries.test.ts backend/test/git-file-broker.test.ts backend/test/git-file-cache.test.ts backend/test/data-qa-unpresignable-key.test.ts` passes.
- `bun test backend/test/data-route-path-answer-cache.test.ts` passes, with a real D1, the S3 stand-in and a `DrainingCache` installed as `globalThis.caches`, and covers:
  (a) every path of the nm000132 `v1.1.1` fixture plus 20 absent paths and 10 directories, as GET, HEAD and GET with `Range: bytes=0-99`, each sent twice with the per-isolate memo reset between the two sends: the second answer for a file carries `desc="answer"`, a directory or absent path never does, and every answer equals the same request's answer with no cache installed in status, body bytes and every header except `Server-Timing`;
  (b) the manifest rewritten at the stand-in (a new ETag) and the clock moved past the trust window: the next answer reflects the new manifest and is never answered from the old entry;
  (c) the dataset flipped private with a warm entry: 404 "Dataset not found", and the cache's `matches` count does not move;
  (d) a request for `latest` uses the resolved version tag's entry (an entry warmed by a `v1.1.1` request answers it with `desc="answer"`), and no stored key holds `latest`;
  (e) an entry made unparseable in the cache: the answer comes from the scan, identical to the uncached one, and the next memo-reset send answers `desc="answer"` again;
  (f) the floor: a manifest cut from the fixture and padded with trailing whitespace to exactly 262,143 bytes is never stored under a `manifest-answer` key and never answers `desc="answer"`, and after the isolate's first scan of it a HEAD for a different file adds exactly one `match` (the edge copy's; a HEAD never reads the git-file cache); the same at exactly 262,144 bytes answers the second, memo-reset send with `desc="answer"`;
  (g) after a 304: the clock past the window with the manifest unchanged and the memo reset, a file with a warm entry answers `desc="answer"`, the stand-in's log shows one conditional GET answered 304, and a next request inside the window makes no S3 request;
  (h) a third send of a per-path-answered request, without a memo reset, answers `desc="memo"`;
  (i) the root and an invalid path (an empty or `__proto__` segment, which `normalizeBidsPath` refuses) never `match` or store a `manifest-answer` key, and the HTML listing of a directory whose prior version is compared (`v1.1.1` against `v1.0.0`, footer included) is identical on both sends, with no entry stored for a directory under either version;
  (j) a file entry carrying a `1e999` or `-0` value is never stored, and both sends equal the uncached answer.
- Revert checks, one at a time: read the per-path cache before `loadPublishedDataset` (case c fails); trust the copy's ETag outside the window (case b fails); store directory answers (case a fails); apply the floor with `>` instead of `>=` (case f fails); skip memoizing a per-path answer (case h fails).

## Gates

From the worktree root:

- `bun run typecheck`
- `cd "$(git rev-parse --show-toplevel)" && git diff --name-only --diff-filter=d origin/dev...HEAD | grep -E '\.(ts|json)$' | xargs -r bunx biome check --no-errors-on-unmatched` (git prints paths from the repository root, so run it there: from `backend/` Biome reports `Checked 0 files` and passes vacuously); when the diff holds a `.ts` or `.json` file, its output must report `Checked` with at least 1 file
- `bun test test/ci-tier-routing.unit.test.ts`
- Only when Decided design item 11 applies: `bun test test/adr-index.unit.test.ts`
- Not run: the full suite, because it is the integration gate.

## Stop conditions

- Any answer in case (a), (e), (i) or (j) differs from the uncached one: stop and report both; the manager consults the advisor.
- ADR 0150 on `origin/dev` differs from this card in a decided item (`git diff 2f55dee84cc8e8ff6db67ac6a49382398ce95096 origin/dev -- .context/decisions/0150-a-data-file-path-is-looked-up-in-an-etag-keyed-index-and-the-scan-becomes-the-fallback.md` shows the change): stop and report the difference; the manager refits the card.
- A decided item needs a file or symbol outside Scope (for example, counting the scan's bytes needs `manifest-scan.ts`).
- A test in the existing suites fails and passing it would need an edit to that test.
- A gate fails twice for a reason that is not mechanical.

## Report

Your final message is the report, at most 25 lines: pull request (PR) number and head commit hash; the ADR 0150 commit on `origin/dev` you read; gates with quoted last lines; requests compared in cases (a), (i) and (j); a revert check per rule; whether item 11 applied; deviations from this card and the ADR; questions for the lead.
