# ADR 0150: A data-file path is looked up in an ETag-keyed index, and the manifest scan becomes the fallback

**Status:** proposed
**Date:** 2026-12-02
**Owner:** Seyed Yahya Shirazi

## Context

A file request on data.nemar.org (`/<id>/<version>/<path>`) runs `fileOrIndexHandler`, which asks `queryManifest` for `ResolvePathQuery(rawPath)`.
That query streams the whole version manifest through the tokenizer to answer one path, because the verdict must be `JSON.parse`'s (ADR 0072).
The edge copy's 60-second trust window removes the S3 read but not the scan.
The per-isolate answer memo removes the scan only for the same path on the same isolate, so a client that walks every file, or splits each file into `Range` requests across connections and isolates, pays a full scan nearly every time (#2635, part of #2633).

What the scan costs depends on the manifest, and the measurements below settle where it matters.
For the traffic that dominates today, it is a small part of a request's CPU.
In S4's 5-minute production sample, 46% of data requests came from one client reading nm000229, whose manifest has 1,470 entries; one scan of it takes 1.1 to 2.0 ms in local workerd, against a measured mean of 17.3 ms CPU for that client's requests.
For large manifests the scan is the request: 27.5 to 32.6 ms for on003825 (26,527 entries), 127 to 363 ms for on006110 (79,510 entries) and 188 to 226 ms for the 149,979-entry test manifest.
Production's data-file 302 CPU is 23 to 28 ms at the median, 164 ms at P90 and 578 ms at P99.
So an index removes tail CPU and the billed mean on days a walker reads large datasets; it does not by itself reach the 5 ms median #2635 asked for.
The roughly 15 ms per request outside the scan is not this ADR's; step S2A of the plan attributes it, and the owner decides #2635's acceptance (question Q3').

S4 also measured how the requests repeat: 3.93 requests per distinct path, at most 130 on one path, and 73.9% of data-file requests repeat a dataset, version and path asked for in the previous 60 seconds (72.3% in the same data center).

Constraints: the visibility gate runs before any manifest data is read (ADR 0066, ADR 0072); manifests are rewritten in place, so nothing may outlive the S3 ETag it was built from (ADR 0072); a request never holds a whole manifest (#1502); the annex delivery rules of ADR 0095 are unchanged; no WebAssembly (ADR 0050); and no new binding, database or bucket, which would be an owner action.

## Decision

**After the gate and the edge copy's ETag, a file request is answered by the first of four layers that can answer it, and the two new layers key every entry by the manifest's S3 ETag.**
The order is: the per-isolate answer memo (unchanged), the path index, the per-path answer cache, and the scan (unchanged).

1. **The gate runs and the version is resolved first (unchanged).**
   `loadPublishedDataset` and `resolveVersion` run on every request; `latest` becomes a version tag before anything is keyed.
2. **The ETag is the edge copy's, vouched for as today.**
   `readManifest` reads the copy's ETag and trusts it only inside the 60-second window or after a 304; a 304 restamps the copy whichever layer then answers.
3. **The memo answers what this isolate already answered (unchanged).**
   An answer from the index or the per-path cache is memoized under `resolve:<rawPath>` like a scan's.
4. **The path index answers a path that is a key.**
   The index lives in the Workers Cache API of each data center (no new binding), under `<origin>/__nemar-internal/manifest-index/v1/<dataset>/<version tag>/<ETag>/header.json` and `.../shard-<n>.json`, every component `encodeURIComponent`-escaped, stored with the edge copy's seven-day lifetime.
   - *Shard shape.* The manifest's entries, in document order, cut into contiguous shards of at most 512 entries or 256 KiB of JSON, whichever comes first.
     Each shard is a JSON array of `[path, entry]` pairs, the entry exactly as the scan built it.
   - *Header.* Stored last: format `v1`, the ETag, the entry count, the manifest header fields the scan returned (`dataset_id`, `version`, `doi`, `concept_doi`, `created`) and the first path of each shard.
     A build refused by a rule stores a refusal header instead (`refused` and the reason), which answers nothing and only stops further builds for that ETag.
   - *Lookup.* `normalizeBidsPath(rawPath)`; a null or empty path skips the index.
     The header (memoized per isolate under the ETag), a binary search of the first paths in JavaScript string order, one shard, and a binary search of its pairs by string equality.
     A match is a `file` answer `{ header, entry }` and reaches the same code a scan's `file` answer reaches.
     No match, no header, a refusal header, or a shard that is missing or does not parse falls through to the next layer.
   - *Memo use.* The header goes in the answer memo; shards do not (see Alternatives).
   - *Build.* When a request falls through to the scan having found no usable index (no header, or a header whose shard was missing or broken), and no fresh build marker exists, it stores `building.json` (stored `max-age=60`) and hands the build to `waitUntil` after it has answered.
     The build reads the edge copy again, stops unless the copy's ETag is the one the request vouched for, scans it with the builder alone, stores each shard as it fills (at most two puts in flight, with backpressure on the scan), and stores the header only after the scan returned `ok` and every put succeeded.
     The scanner reports the `files` container's kind to the builder, because an array of at most ten elements has keys `"0"` to `"9"`, which ascend.
     The builder refuses on a second `files` member, an array `files`, a key not strictly greater than the one before (UTF-16 code-unit order), an entry that is not a JSON object, or more than 600 shards.
     A refusal stores the refusal header; a transient failure (no copy, another ETag, a failed or stalled put, a malformed copy, a `waitUntil` cut short) stores nothing, and the next scan after the marker expires tries again.
5. **The per-path answer cache (step S2C) answers a repeated file path the index could not.**
   S4 measured 73.9% of sampled data-file requests repeating a path within 60 seconds, so by the pre-registered rule (at least 30%) the per-path answer cache is kept and ships first, standalone into `dev`.
   One Cache API entry per file path, under `<origin>/__nemar-internal/manifest-answer/v1/<dataset>/<version tag>/<ETag>/<normalized path>`, escaped the same way, holding only `{ header, entry }` for a `file` answer.
   It is written only for a `file` answer the scan produced, and read only when the index did not answer.
   Before the index ships it is the only layer between the memo and the scan.
6. **The scan answers everything else (unchanged).**
   Directories, absent and invalid paths, the tombstone walk, `metadata.json` and `manifest.json` keep today's scan.

The index proceeds as well as the per-path cache, because the per-path cache alone cannot bring the computed mean CPU per request under 15 ms: removing the whole scan from ASN 45102's requests leaves at least 15.3 ms of their measured 17.3 ms mean (computed), and the per-path cache does nothing for a client that reads each path once.

## Invariants

- **I1.** The gate and version resolution run before the memo, the index or the per-path cache is read, in the same order as before the manifest is read: the layers live inside `readManifest`, which `fileOrIndexHandler` calls only after `loadPublishedDataset` and `resolveVersion`.
- **I2.** Every index and per-path key holds the dataset, the version tag and the manifest object's S3 ETag, never a content hash, under `__nemar-internal`, which fails the dataset-id check on every public route.
- **I3.** The index and the per-path cache are read only with the ETag `readManifest` has just vouched for (inside the trust window or after a 304), the same point at which the memo is consulted today; a rewritten manifest has a new ETag, so the old entries are unreachable.
- **I4.** A header is stored only after the builder's scan of the copy returned `ok` and every shard was stored; a malformed, truncated or `files`-less manifest gets no header, and a refusal header answers nothing.
- **I5.** The index and the per-path cache answer only `file` answers for a path that is an exact key; every other question, and a path not found in its shard, goes to the scan, so neither ever returns a 404 of its own.
- **I6.** The builder refuses duplicate keys, a second `files` member, an array `files` (reported by the scanner), a non-object entry, and keys not in strictly ascending UTF-16 order; a refused manifest is never indexed and every request scans, with the per-path cache still answering repeats from the scan's own answers.
- **I7.** Lookup compares strings in an array of pairs and never reads a property, so `__proto__` and other special names are ordinary keys, as `JSON.parse` builds them.
- **I8.** The build streams the edge copy and holds at most the shard being filled and two in flight (at most 768 KiB of shard JSON), never the manifest.
- **I9.** Every answer from any layer goes on to the same delivery: an exact-size plain-object HEAD before a 302, chunks only after a definitive 404, fail closed otherwise (ADR 0095); a `git:` entry goes to the broker (ADR 0066).
- **I10.** A layer's answer is the entry and header a scan of the same bytes returns, so status, headers and body are identical; only `Server-Timing` differs (the `manifest` stage's `desc` and the `index` stage).
- **I11.** A missing, evicted or unparseable shard or header falls through to the per-path cache and the scan, never to a 404, and makes the next scan rebuild.
- **I12.** The lookup key is `normalizeBidsPath(rawPath)`, the function `ResolvePathQuery` uses.
- **I13.** Keys use the resolved, immutable version tag (`toVersionTag` of `resolveVersion`'s answer), never `latest`.
- **I14.** Shards and per-path entries hold manifest entries and header fields only: no presigned URL, no HEAD outcome, nothing that depends on the request or on S3's state (the intermittent signed-HEAD 403s S4 found are re-asked on every request).
- **I15.** The dataset, version tag, ETag (quotes included) and path are each `encodeURIComponent`-escaped in every key.
- **I16.** No edge cache holds the visibility gate's answer: the gate reads D1 on every request, and the layers hold manifest data only, so a dataset turned private is refused before any of them is read.

## Consequences

- **Expected effect, on the tail.**
  A file request on a large manifest loses its scan: on003825 27.5 to 32.6 ms, on006110 127 to 363 ms, the 150,000-entry manifest 188 to 226 ms (measured, local workerd), against a header and one shard of about 0.1 ms under Bun, roughly 0.3 ms in workerd at the measured ratio of 2.4 to 3.3 (computed), plus one or two Cache API reads.
  On S4's sample the scan is 1.66 ms per request under Bun if every request scanned, 4.0 to 5.5 ms in workerd (computed), so the index removes at most that much from the mean of today's dominant traffic.
  P90, P99 and the billed mean on days a walker reads large datasets fall; the median does not reach 5 ms while about 15 ms per request lies outside the scan (S2A).
- **What operators see in `Server-Timing`.**
  The `manifest` stage's `desc` gains `"index"` (the index answered) and `"answer"` (the per-path cache answered) beside `"memo"`, `"fresh"`, `"revalidated"` and `"rewrite"`.
  An `index` stage appears whenever a lookup ran, with its duration and `desc` naming the outcome and the Cache API reads it took (`hit reads=1`, `absent reads=2`, `none reads=1`, `refused reads=1`, `broken reads=2`), and `build;desc="scheduled"` when the request handed a build to `waitUntil`.
- **A manifest out of order costs one build attempt per data center and ETag,** an extra scan in `waitUntil` and the shards stored before the breaking key, then a refusal header; afterward every request reads that header (one Cache API read) and scans as today, with the per-path cache answering repeats.
  None of the 30 manifests S4's traffic reads is out of order.
- **A rewrite becomes visible as it does today:** within the 60-second trust window, the old ETag's entries keep answering; at the next revalidation S3's 200 brings a new ETag, whose keys hold nothing until a build finishes in that data center, so requests scan (and the per-path cache fills) until then.
- **The build costs** one extra scan plus the builder's work, measured at 1.42 to 1.77 times a plain scan, once per data center and ETag, after the answer; up to about the manifest's size again in Cache API storage per data center (at most 57 MB of shards for the 63 MB test manifest, computed), which is free and evictable.
- **Each answer spends Cache API calls from the documented quota:** an index hit one or two beyond the edge copy's, a fall-through to the per-path cache one more, a request that schedules a build two (the marker's match and put), and the build itself up to 600 shards plus its header and copy read, inside one invocation.
- **Directories, 404s with their tombstone walk, `metadata.json` and `manifest.json` keep their scans** (I5), so their share of the tail is unchanged; answering a directory from contiguous shards is possible later and is not decided here.
- **S5 and S7 carry this order:** a repeat of an indexed path answers `desc="index"`, not `"answer"`, because the index sits in front of the per-path cache.

## Alternatives considered

- **Build in the same pass as the request's scan (plan section 2.2, step 1).** Lost to a documented Cache API rule: a `put()` whose body is chunked "blocks subsequent `.put()` calls until the current one completes".
  The edge copy's write on an S3 read or a 304 restamp is such a put and completes only after the scan, so shard puts in the same pass would stall the scan or be held in memory (I8).
  The `waitUntil` build also keeps building out of every answer (I10).
- **The per-path answer cache in front of the index.** Saves a shard parse (0.078 to 0.093 ms at p50 under Bun) on a repeat, but writes one entry per distinct path per data center even where an index exists, and S7 could not tell index answers from per-path ones.
  Behind the index it stays the relief for refused manifests and for the minutes before a build.
- **The per-path answer cache alone.** Does nothing for a client that reads each path once, the walk #2635 describes, and leaves the large-manifest tail; the computed mean stays above 15 ms (Decision).
- **Memoizing recent shards per isolate (plan section 2.2, step 4).** A lookup in a 512-entry shard costs 0.078 to 0.093 ms at p50 (measured), while the memo charges a 195 KB shard about 390 KB of its 4 MiB cap (it counts two bytes per character, computed), evicting several hundred small answers; the answer itself is memoized after an index hit, which covers same-isolate repeats.
- **Smaller or larger shards.** 256 entries doubles the shard count (586 for the 150,000-entry manifest) against the 1,000-call quota for a p50 lookup of 0.043 to 0.049 ms; 1,024 cuts it only to 218, because the 256 KiB cap binds, for 0.105 to 0.122 ms.
- **Hash-sharded shards.** A path's shard by hash needs every entry in memory to build, or shards in several parts and several reads per lookup; contiguous shards need neither, given ascending keys, which all 30 traffic-weighted manifests have.
- **A D1 table in a separate database, built by a queue consumer.** Global and eviction-proof, but a new database is an owner action, every request adds a D1 round trip, and storage grows with every indexed version; never `nemar-db`, whose hourly export locks reads.
- **Workers KV or R2.** Charged per read past the included 10 million: about $33 a month for KV and $24 for R2 at November's 76 million requests (computed in plan section 2.2), where Cache API reads are free.
- **A sidecar index written at publication.** Every in-place manifest writer, in this and other repositories, would have to rewrite it too, and it would still need I3's ETag check, which the lazy build gets from its key.
- **A whole-manifest memo per isolate.** Holds the manifest, breaking I8 for the large manifests that cost the most.
- **Caching the plain-object HEAD per annex key for a short window.** Saves a subrequest, not CPU (SigV4 for the HEAD measured at 0.044 ms under Bun), would cache an S3 state that S4 found intermittently wrong, and would amend ADR 0095; not taken here (I14).

## Receipts

Commands run from the worktree root on 2026-12-02 on a shared machine with a load average of 44 to 58; a range is the spread over the runs, a single figure is the quietest run.
"Bench" is `bun run backend/scripts/bench-manifest-index.ts`; sections 3 and 5 need downloaded manifests (`--manifests=<dir> --weights=<file>`, then `--workerd --workerd-manifests=<names>`).

- **Scan under Bun (measured, bench section 1):** nm000132 fixture, 341,263 bytes, 1,462 entries: 0.71 ms (0.67 to 0.84); generated manifest, 63,123,023 bytes, 149,979 entries: 64.5 ms (64.5 to 364).
- **Scan under local workerd (measured, bench section 5 and one run of an equivalent script):** nm000229 1.07 to 1.99 ms, on004118 2.10 to 2.24, nm000254 8.94 to 9.67, on003825 27.5 to 32.6, on006110 127 to 363, generated manifest 188 to 226; Bun to workerd ratio 2.4 to 3.3 (computed from the first run of each, the second ran under heavier load).
- **Shards at 512 entries or 256 KiB (measured, bench section 2):** 293 shards for the generated manifest, largest 194,611 bytes, header 24,442 bytes; header parse 0.009 ms; one lookup (shard parse and search) p50 0.078 ms (0.078 to 0.093), p99 0.22 ms (3.3 and 8.4 under the heaviest load); build 1.77 times a plain scan (1.42 to 1.77); all 2,000 sampled lookups equal `JSON.parse`'s entry.
  At 128, 256 and 1,024 entries: 1,172, 586 and 218 shards.
- **The floor under Bun (measured, bench section 4):** a 302 on an answer-memo hit through `dataRoutes` (bun:sqlite with the production schema standing in for D1, the S3 stand-in in a child process, no app middleware): 0.43 ms CPU per request (0.43 to 1.23), 0.35 ms for `latest` (0.35 to 1.06); the same request with a scan of the fixture 0.88 ms (0.88 to 2.08); SigV4 signing of the HEAD alone 0.044 ms (0.044 to 0.88); the presign alone 0.099 ms (0.099 to 1.63).
- **Real manifests (measured, bench section 3):** the latest-version manifests of S4's top 30 datasets, 76,461,935 bytes in all, read anonymously from S3 with User-Agent `nemar-cf-cost-s2 (read-only)` and deleted after measuring: all 30 have strictly ascending keys and object entries, 100.0% of 2,314 sampled requests; request-weighted scan 1.66 ms under Bun; most shards for one manifest 156 (on006110); nm000229 v1.0.2 is 526,581 bytes (v1.0.1 486,672, by HEAD).
- **Documented limits (Cloudflare, developers.cloudflare.com/workers/platform/limits/, read 2026-12-02):** Workers Paid allows 1,000 Cache API `put()`, `match()` or `delete()` calls per request, which "shares the same quota as subrequests" (10,000 per invocation by default); a chunked `put()` blocks subsequent `put()` calls until it completes; `waitUntil()` extends execution up to 30 seconds.
  Cap (computed): 600 shards plus header, marker, copy read and the request's other calls (rate-limit counter, per-path entry) stays near 610 of 1,000, and covers 307,200 entries at 512 per shard, three times nm000281's 102,532.
- **S4 (measured, `.context/cf-cost/evidence/S4-findings.md` on the plan branch):** 73.9% repeats within 60 seconds (72.3% same data center), 3.93 requests per path, 3.5% retries after a 503, ASN 45102 mean CPU 17.3 ms over 98.3% nm000229 requests.
- **Production (measured by the lead and the owner, 2026-12-02):** nm000254 `manifest;dur=20.0;desc="fresh"`; data-file 302 CPU median 23 to 28 ms, P90 164, P99 578; November about 103 ms per request (computed from 7.87B CPU ms over about 77M requests).
- Issue #2635, epic #2633; ADR 0066, ADR 0072 and its 2026-09-28 amendment, ADR 0095, ADR 0050; `backend/src/services/manifest-scan.ts`, `manifest-queries.ts`, `manifest-source.ts`, `manifest-answer-memo.ts`, `backend/src/routes/data.ts`.
