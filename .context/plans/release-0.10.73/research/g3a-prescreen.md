# G3a data-plane prescreen (milestone 0.10.73)

Checked 2026-12-07 on worktree `plan-0.10.73` at `911a8b170` (origin/dev, 0.10.73-dev6).
Nothing was run against production or staging.
I read the website source through the GitHub API, which touches no nemar.org host.

Evidence labels: **measured** means I ran it or read the code; **inferred** means reasoning only.

Probe test (throwaway; it drives the real `worker.fetch` on the `data.nemar.org` host fork against the loopback S3 stand-in):
`/private/tmp/claude-501/s/492625668480/scratchpad/prescreen-a/g3a-probe.test.ts`.
Fence simulation preload (it swaps in a fenced `s3OptionsFromEnv` through `mock.module` and changes no tracked file):
`/private/tmp/claude-501/s/492625668480/scratchpad/prescreen-a/fence/preload.ts`.

---

## #1785: the 413 `listing_url` carries `/data/` and returns 404

**Verdict: STILL-OPEN** (measured).

- Cause (measured): `backend/src/routes/data.ts:484` resolves `../<version>/?format=json` against `request.url`.
  The data-host fork (`backend/src/index.ts:440`) rewrites the path to `/data/<rest>` and re-enters `api.fetch`, so `request.url` carries `/data`.
- Probe (measured): `GET https://data.nemar.org/nm000281/v1.0.3/manifest.json` (a 40,105-entry stand-in) returned 413 with `listing_url = https://data.nemar.org/data/nm000281/v1.0.3/?format=json`.
  Following that link returned `404 {"error":"Dataset not found"}`.
- Why CI is green (measured): `backend/test/data-route-manifest-stream.test.ts:405-424` mounts `dataRoutes` at `/` directly and skips the host fork.
  That test asserts the correct URL and "the listing it names does work", but it never goes through `index.ts`.
- Smallest fix: build the link from the public base.
  On the data-host route (`resolveHostRoute(hostname, env) === "data"`), use `origin + /<id>/<v>/?format=json`.
  Otherwise keep the mount prefix, which `data-route-manifest-stream.test.ts:449-465` pins for `api.nemar.org/data`.
  The alternative is to always use `resolveDataBaseOrigin(env)`, as `bytes_url` already does; that changes the pinned api-mount test.
- Files: `backend/src/routes/data.ts` (`manifestJsonTooLarge`) and a test through `worker.fetch` on the data host that follows `listing_url` and expects 200.
- Test that fails without the fix: the probe's 413-then-follow case, turned into a real test.
- Risk: the field's value changes (the public contract gets a working URL).
  The 413 carries `public, max-age=60` and is never put in the Cache API (it returns before `scheduleManifestJsonCacheWrite`, measured), so a broken body lives at most 60 s downstream.
  No anonymity impact.
- Size: 1 to 2 h.
- Side finding (measured, out of scope): `data.ts:1429` builds the tombstone `last_seen_url` as `${protocol}//${host}/<id>/...` with no mount.
  That is correct on the data host and wrong on `api.nemar.org/data`, the opposite of this bug.
  Fix it in the same PR with the same helper, or file it.

## #1507: an S3 or credentials failure answers 404 "Version not published"

**Verdict: STILL-OPEN** (measured).

- Probe (measured; data host, stand-in fixed status on the manifest object):

  | S3 answer | manifest.json | file GET | dir `?format=json` | HEAD file | metadata.json |
  |---|---|---|---|---|---|
  | 500 | 404, no Cache-Control | 404 | 404 | 404 | 200 `public, max-age=60`, digest missing |
  | 503 | 404 | 404 | 404 | n/a | 200 `public, max-age=60` |
  | 403 (signed too) | 404 | 404 | 404 | n/a | 200 `public, max-age=60` |
  | object absent (control) | n/a | 404 `Version not published` | n/a | n/a | n/a |

  No `Retry-After` header appears on any of them.
- Cause (measured):
  - `backend/src/services/s3.ts:732-735`: `ManifestObjectFetch` has no unavailable outcome.
  - `s3.ts:779-785`: a signed fallback that throws returns `absent`.
  - `s3.ts:790-799`: a 403 after the fallback returns `absent`.
  - `s3.ts:800-802`: other statuses throw.
  - `backend/src/routes/data.ts:273-281`: `queryManifest` catches every throw and returns `null`, and absent (`:282`) is also `null`.
  - The callers then answer `notFound("Version not published")` at `data.ts:617` and `:640` (manifest.json) and at `:1354` (file, dir and HEAD).
  - `loadManifestDigest` (`:341`) feeds metadata.json, which answers 200 with `public, max-age=60` and a degraded `bids_index`.
- Smallest fix:
  1. Add `{ kind: "unavailable"; reason }` to `ManifestObjectFetch` for the 403 after fallback and the fallback that throws.
     Keep the throw for 5xx and network errors, and keep `absent` only for 404.
     `getManifest` maps `unavailable` to a throw.
  2. `queryManifest` returns a three-way result (`absent` | `unavailable` | ok).
     The tombstone walk (`:1415`) and the "removed since" footer (`:1602`) keep their silent degrade.
  3. The three primary sites and HEAD answer 503 with `Retry-After` (30, by ADR 0153's convention), `Cache-Control: no-store` and a JSON `error`, plus `withErrorReason(…, "s3-manifest-unavailable")` so `recordServerErrors` counts it.
     The `noStoreServerErrors` middleware already stamps `no-store` on any 5xx (measured, `middleware/no-store-errors.ts:54`).
  4. metadata.json keeps its 200 (ADR 0005: partial data still serves) but sends `no-store` when the digest was unavailable, so a degraded `bids_index` is not cached for 60 s.
- `getManifest` ripple (inferred, read): making the post-fallback 403 throw instead of returning null reaches six callers:
  - `manifest-sweep.ts:128`, which already catches a throw as "check failed, do not heal". Today a credentials 403 counts as missing and queues a re-dispatch.
  - `doctor/checks/missing-manifest.ts:63/119`, where a throw fails the check loudly.
  - `availability-report.ts:307`, `import-integrity.ts:299`, `routes/datasets/manifests.ts:95` and `admin/datasets-lifecycle.ts:1202`.
  Each needs a one-line review.
  `headManifestObject` (`s3.ts:820-850`, the neurobagel fingerprint) has the same conflation; fix it in the same PR or file it.
- Files: `backend/src/services/s3.ts`, `backend/src/services/manifest-source.ts` (only if `unavailable` is threaded as a kind rather than a throw; `fromS3` at `:1116` maps every non-found to absent), `backend/src/routes/data.ts`, and a new route test.
- Test that fails without the fix: `worker.fetch` on the data host with `s3.setFixedStatus(MANIFEST_PATH, 500)` and again with 403.
  It asserts 503, `Retry-After` and `no-store` for manifest.json, the file GET, the dir JSON and HEAD, plus the control case (object removed, still 404).
  The probe shows today's 404.
- Risk: a **public-contract change** from 404 to 503 for the website, EEGDash, nemar-py and nemar-citations.
  It ships with the "Public contract" changelog block and the notice the plan requires for R4.
  The CLI's `getDocument` (`src/lib/http-download.ts:112-113`) already turns a non-404 into a sentence that does not claim the manifest is missing, so its "file list is missing" text stops firing on outages (an improvement).
  The edge copy is unaffected: inside the 60 s window it still answers without asking S3 (ADR 0072).
  No anonymity impact.
- Size: 5 to 8 h.

## #1506: CLI `--http` cannot download versions over the manifest bound

**Verdict: STILL-OPEN** (measured).

- Cause (measured):
  - `src/lib/http-download.ts:200-225`: `fetchManifest` reads only `manifest.json`.
  - `:156-164`: a 413 becomes an error that tells the user to install git-annex.
  - `MAX_MANIFEST_JSON_ENTRIES = 38_000` (`data.ts:470`).
  - Directory JSON children are `{kind:"file", name, size}` or `{kind:"dir", name}` (`backend/src/services/data-router.ts:55-56`), with no checksum or `checksum_algorithm`, and `isMetadataEntry` needs that field.
- Note (measured): the CLI addresses the data plane through `<api>/data` (`http-download.ts:72-74`).
  It is therefore unaffected by #1785 and should walk with its own base, never by trusting `listing_url`.
- Options (from the issue, re-costed; inferred):
  1. Add `checksum_algorithm` (or `checksum`) to file children in the directory JSON, then walk one directory per request.
     That is additive to a response the website tree reads.
     Each directory request is a full-manifest scan (the per-path cache holds files only, ADR 0150), and nm000281 has roughly 1,100 or more directories (root, 374 subjects and their session and modality dirs), so about 1,100 scans of 43 MB.
  2. `manifest.json?prefix=<top-level-dir>/` reuses `EntriesQuery` with a prefix filter and the same 38,000 bound.
     That is about 375 scans for nm000281 (one per subject plus root), and it fits the CLI's subject filters, which then cost one request per selected subject.
     It needs a prefix-aware response-cache key (`manifestJsonCacheKey` plus the prefix) and recursion if one prefix still exceeds the bound.
  3. A paged cursor: the most code, and nothing needs it yet.
- Smallest fix (recommended, option 2):
  - Backend: an optional, validated `prefix` query parameter on `manifestJsonHandler`, a prefix filter in `EntryCountQuery` and `EntriesQuery`, and the prefix in the cache key.
  - CLI: on 413, list the root (`?format=json`), take the metadata entries from `manifest.json?prefix=` per root file group, page by top-level directory, and filter subjects before requesting.
- Files: `backend/src/routes/data.ts` (manifestJsonHandler), `backend/src/services/manifest-queries.ts`, `backend/src/services/manifest-json-cache.ts`, `src/lib/http-download.ts`, `shared/contract/data-plane.ts`, and docs.
- Tests that fail without the fix:
  - A route test showing `manifest.json?prefix=sub-001/` on the 150k-entry fixture answers 200 with only that subject's entries, and that two prefixes do not share a cache entry.
  - A CLI test against a `Bun.serve` stand-in that answers 413 for the whole manifest and 200 per prefix; it asserts that `--http` with a subject filter downloads the subject plus every metadata entry, and that `--no-data` works.
- Risk: an additive public-contract change (a new query parameter).
  The cache key must include the prefix, or a prefix answer could be served for the full manifest (ADR 0066 and 0072: the cache is keyed by URL and never by blob SHA).
  CPU: each prefix request scans the whole manifest (ADR 0150's cost; inferred, not measured).
  No anonymity impact.
- Size: about 1.5 days (backend 0.5 to 1 day, CLI 0.5 day).

## #2401: the file handler's exposed headers are overwritten by the global cors()

**Verdict: STILL-OPEN** (measured), and slightly wider than filed.

- Cause (measured):
  - `backend/src/index.ts:173-216`: the global `cors()` sets `Access-Control-Expose-Headers` before `next()`.
  - Hono 4.11.4 `Context.set res` (`backend/node_modules/hono/dist/context.js:118-137`) copies the earlier headers over the handler's response.
  - The handler's own expose list (`data.ts:1525-1528`) is lost.
- Probe (measured), streamed annex answers, multi-range 200 and unsatisfiable 416, for no Origin, `https://nemar.org` and `https://notebook.example.org`:
  - `ACEH` is always the global list (`X-Request-Id,…,X-Nemar-Log-Copy-Cut`), with no `Accept-Ranges`, `Content-Range` or `ETag`.
  - The 416's `Content-Range: bytes */10` is unreadable cross-origin.
- Extra (measured): a HEAD of a file from a third-party origin returns **no `Access-Control-Allow-Origin` at all**.
  The HEAD branch (`data.ts:1366-1375`) sets none, and cors() gives none to a non-nemar origin, so a cross-origin HEAD fails outright.
- Scope note (measured): a single satisfiable range on a plain object is a 302 to S3 (`chunked-delivery.ts:130`).
  The common range-reader path therefore depends on the **S3 bucket CORS** configuration, not this header.
  The Worker's expose list matters only for chunk-only files, multi-range or If-Range fallbacks, and 416s.
- Smallest fix: an after-handler middleware on the version-path route, the `exposeQualityEtag` pattern at `data.ts:2172-2187`.
  For file answers (200, 206, 416, and HEAD 200), it appends `Accept-Ranges, Content-Range, ETag` to whatever is listed (`Content-Length` is CORS-safelisted).
  It also sets `ACAO: *` on HEAD when absent.
  Then delete the dead `set` at `:1525-1528`.
- Files: `backend/src/routes/data.ts` and one test through `worker.fetch`.
- Test that fails without the fix: the probe cases, asserting that ACEH contains `Content-Range` and `ETag` and that a HEAD carries ACAO.
- Risk: additive headers only.
  No cache effect, because the after-handler runs on every response and the streamed annex answers are not stored in the Cache API (inferred).
  No anonymity impact.
- Size: 2 to 3 h.

## #1987: fence the data plane's `S3_ENDPOINT_URL` read

**Verdict: STILL-OPEN** (measured); the scope has grown.

- Cause (measured):
  - `backend/src/services/s3.ts:47-55`: `s3OptionsFromEnv` forwards `env.S3_ENDPOINT_URL` unfenced.
    It now serves `routes/data.ts`, `services/page-bundle.ts:521` and `services/manifest-coverage.ts:146`, not just the data plane.
  - `backend/src/services/neurobagel-writer.ts:312-320`: a private `s3Options` reads it raw (the issue said line 315; it is now 318).
  - The fence `testS3EndpointOverride` exists at `services/environment.ts:29-33`.
- The docblock at `s3.ts:43-45` claims the fence "would break" the production-shaped neurobagel tests.
  **Measured false** for `s3OptionsFromEnv`: with the fence simulated by preload, `backend/test/neurobagel-writer.test.ts` passed 138 of 138, `page-bundle-mirror-flag` 2 of 2 and `anonymity-identifier-withheld` 10 of 10.
- What does break (measured with the fence simulated):
  - `backend/test/s3-options-from-env.test.ts` fails 1 test, "forwards the override in every environment"; it is the pin that must invert.
  - `test/manifest-coverage.unit.test.ts` fails 7, because its env (`:422`) sets no `ENVIRONMENT`, which counts as production and fails closed.
- Not measured: fencing neurobagel's private `s3Options`.
  Its production-shaped cases (`neurobagel-writer.test.ts:1660` uses `skipS3`; `:1708` runs the reconcile cron under production) may need the fetch-boundary rerouting that `test/helpers/repull-pr-world.ts` uses, as the issue says.
- Smallest fix:
  - `endpointUrl: testS3EndpointOverride(env)` in `s3OptionsFromEnv`, and replace neurobagel's private `s3Options` with `s3OptionsFromEnv`.
  - Invert the pin.
  - Set `ENVIRONMENT: "test"` in `manifest-coverage.unit.test.ts`.
  - Reroute or adjust the neurobagel production-shaped cases if they fail.
  - Correct the `s3.ts:39-46` docblock.
- Files: `backend/src/services/s3.ts`, `backend/src/services/neurobagel-writer.ts`, `backend/test/s3-options-from-env.test.ts`, `test/manifest-coverage.unit.test.ts`, and possibly `backend/test/neurobagel-writer.test.ts`.
- Test that fails without the fix: the inverted `s3-options-from-env` case (production with the override set gives `endpointUrl` undefined), plus a data-route case under `ENVIRONMENT: "production"` asserting the stand-in is NOT reached.
- Risk: behavior changes in production only if an `S3_ENDPOINT_URL` Worker secret exists there, which only the owner can see.
  No public-contract or cache change.
- Size: 2 to 4 h.

## #583: unsigned-first / signed-fallback for file redirects

**Verdict: NEEDS-OWNER** (the issue is STILL-OPEN in code, but its premise is superseded).

- Code today (measured):
  - `buildRedirectUrl` (`backend/src/services/data-router.ts:308-335`) always presigns.
  - Before any redirect, `resolveAnnexDelivery` makes a **signed** plain-object HEAD through `fetchS3Object` (`s3.ts:642-660`, `chunked-delivery.ts:85`), and a failed HEAD is a 503.
  - Probe: `GET` without Range gave a 302 to a presigned `nemar.s3.us-east-2.amazonaws.com` URL.
- Why the premise moved (measured):
  - ADR 0095 (accepted 2026-10-09) decided: "the data-plane route still issues a fresh signed S3 redirect for a verified plain object", after a size-checking HEAD.
  - ADR 0074 (public-direct URLs) is superseded.
  - With dead credentials, the signed HEAD fails first, so an unsigned redirect alone would not meet #583's acceptance ("revoked credentials do NOT break public downloads").
- What a narrowed fix would be (inferred):
  1. An unsigned-first HEAD with signed fallback, mirroring `fetchManifestObject`, through `fetchSignedNoStore`-style no-store.
  2. Redirect unsigned **only** when the unsigned HEAD itself returned 200 with the right size.
     The object is then provably anonymous-readable already, so an unsigned URL exposes nothing new; that answers the ADR 0065 worry, because the bucket's `NotResource` carve-out decides and not the D1 row.
  3. Amend ADR 0095.
- Size if pursued: 1 to 2 days with an ADR amendment and an owner canary on a real public object.
- Collisions: the same file handler as #1507 and #2401 (`data.ts:1459-1514`), plus `chunked-delivery.ts`, `data-router.ts` and `s3.ts`.

## #520: a slim metadata-summary endpoint

**Verdict: NEEDS-OWNER** (still open; the fix is a choice, and probably a website change).

- Measured:
  - There is no `metadata-summary.json` and no `?fields=` handling in `backend/src/routes/data.ts`.
  - `page-bundle.json` exists (`data.ts:1936-1993`) and carries landing, metadata, summary and catalog row.
  - The website's `src/pages/dataset/[id].astro:69-71` still calls `getMetadataOutcome(id)` at SSR, and `src/lib/data-api.ts:216` builds `/<id>/metadata.json` (read through the GitHub API).
- Inferred: the 896 ms figure dates from before the manifest streaming and edge-copy work (ADR 0072); it needs a fresh production timing, which only the owner or the website session can take.
- Options:
  - (a) The website moves its SSR read to `page-bundle.json`, with no nemar-cli change.
  - (b) A `?fields=` projection on metadata.json, with a URL-keyed cache that is safe per projection.
  - (c) A new `metadata-summary.json`.
- Collision if done here: `metadataJsonHandler` is the same function #1507 touches for the digest's `no-store`.
- It is not in `milestones.json`'s G3a list (six issues); the board moved it in on 2026-12-06.

---

## Collision map

| Area | #1785 | #1507 | #1506 | #2401 | #1987 | #583 | #520 |
|---|---|---|---|---|---|---|---|
| `data.ts` `manifestJsonTooLarge` / `manifestJsonHandler` (470-660) | X | X | X | | | | |
| `data.ts` file/dir handler (1320-1541) incl. HEAD | | X | | X | | X | |
| `data.ts` `metadataJsonHandler` / digest (325-354, ~1860) | | X | | | | | (X) |
| `data.ts` middleware block near 2172 | | | | X | | | |
| `s3.ts` `s3OptionsFromEnv` (47-55) | | | | | X | | |
| `s3.ts` `fetchManifestObject` / `headManifestObject` (729-850) | | X | | | | | |
| `s3.ts` presign / `fetchS3Object` (162, 642) | | | | | | X | |
| `manifest-queries.ts`, `manifest-json-cache.ts` | | | X | | | | |
| `src/lib/http-download.ts`, `shared/contract/data-plane.ts` | | (msg) | X | | | | |
| `neurobagel-writer.ts`, test envs | | | | | X | | |
| `chunked-delivery.ts`, `data-router.ts` | | | | | | X | |

Suggested order, one branch, sequential (the shared hunks make parallel worktrees conflict):
#1987 → #1785 → #1507 → #2401 → #1506.
#583 and #520 stay out pending the owner.
#1507 and #1506 both edit `manifestJsonHandler`; do #1507 first so the prefix variant inherits the 503.
#1987 goes first because later route tests should not depend on the unfenced override.

Public-contract changes needing the notice: #1507 (404 to 503), #1785 (listing_url value), #1506 (new `prefix` parameter), #2401 (additive headers).

## Owner questions (no safe default)

1. **#583: close, narrow or hold?**
   - Options: (a) close as superseded by ADR 0095; (b) narrow to an unsigned-first HEAD plus an unsigned redirect only when the unsigned HEAD proved public-read, with an ADR 0095 amendment and a real-object canary, in a later milestone; (c) hold as-is.
   - Recommend (a) for 0.10.73, filing (b) as a new issue in the cost or resilience track.
     As filed, #583 cannot meet its acceptance without also changing the signed HEAD.
2. **#1506: how does the CLI enumerate an over-bound version?**
   - Options: (1) add `checksum_algorithm` to directory JSON children and walk; (2) `manifest.json?prefix=`; (3) a paged cursor.
   - Recommend (2): it is additive, it reuses the #1505 scanner and the bound, and it costs about a third of the full-manifest scans of (1) for nm000281 (inferred).
   - The plan's goal wording ("the CLI walks it") reads like (1); confirm that (2) satisfies it.
3. **#1987: is there an `S3_ENDPOINT_URL` Worker secret in production or staging?**
   - Owner read: `bunx cfman wrangler --account sccn secret list` (and `--env dev`).
   - The fix is right either way; the answer only says whether production behavior changes on deploy.
4. **#520: which side fixes it?**
   - Options: (a) the website reads `page-bundle.json` at SSR, with no backend change (recommended); (b) a `?fields=` projection; (c) a `metadata-summary.json`.
   - Also needed: a fresh production TTFB for metadata.json against page-bundle.json before anything is built.
   - Recommend taking #520 out of G3a and moving it to the website.
5. **#2401, optional:** does the `nemar` bucket's S3 CORS rule expose `Content-Range`, `Accept-Ranges` and `ETag` on GET?
   The 302 path for single ranges lands there, so the Worker fix alone does not give range readers those headers for plain objects.
   This is an owner `aws s3api get-bucket-cors` read.
