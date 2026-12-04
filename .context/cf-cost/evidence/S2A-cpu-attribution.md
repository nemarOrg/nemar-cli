# S2A: where a data-file 302's CPU goes outside the manifest scan (#2635)

Local measurement, 2026-12-02, of the production bundle of `origin/dev` 1d693157 (and of cbdd8e28, S1's parent, for the logger) in workerd under Miniflare, for nm000229's real v1.0.2 manifest.
Every number is labeled measured or computed.
"Profile" numbers are the V8 inspector's CPU profile of the nemar-api isolate (measured); its sample weights are wall time on a heavily loaded machine, so the CPU per group is computed from them with a per-window calibration (Method).
"Main-thread CPU" is the kernel's CPU time of the workerd thread (measured); it also carries Miniflare's own local D1, cache and dispatch isolates, which production does not run in the Worker.

## Breakdown

Per request, nemar-api isolate only.
(b) and (c): median of 3 runs per row, each run in a fresh workerd; the Sum row is the median of per-run sums, with the range.
(a): a fresh isolate; module evaluation is its own window, and the other rows are the first request; profile is the pooled mean of 3 profiled runs, and the first request's CPU is its pooled profile share times 24.96 ms (computed from 5 unprofiled runs, see Start-up).

| Group | (a) profile ms (measured) | (a) CPU ms (computed) | (b) profile ms (measured) | (b) CPU ms (computed) | (c) profile ms (measured) | (c) CPU ms (computed) |
| --- | --- | --- | --- | --- | --- | --- |
| Module evaluation and start-up (its own window, before the first request) | 106.8 | 71.7 (measured, main thread, unprofiled) | 0 | 0 | 0 | 0 |
| Hono routing and middleware (secureHeaders, cors, host fork and re-entry, maintenance) | 13.77 | 12.75 | 1.13 | 0.52 | 0.94 | 0.34 |
| Rate limiter (its frames, Cache API calls included) | 1.12 | 1.05 | 0.86 | 0.41 | 1.17 | 0.43 |
| D1 visibility gate (`loadPublishedDataset`) | 1.28 | 1.17 | 0.62 | 0.21 | 0.61 | 0.31 |
| Version resolution (`resolveVersion`, explicit tag) | 0.04 | 0.05 | 0.01 | 0.00 | 0.00 | 0.00 |
| Version-picker rows (`loadVersionRows`, unused by a file 302) | 0.83 | 0.77 | 0.48 | 0.21 | 0.23 | 0.07 |
| D1 client code, caller not on the stack | 0.17 | 0.15 | 0.19 | 0.08 | 0.37 | 0.09 |
| Manifest read (edge copy, answer memo) | 1.45 | 1.35 | 0.21 | 0.11 | 0.44 | 0.10 |
| Manifest scan | 4.94 | 4.57 | 2.35 | 1.19 | 0 (memo hit) | 0 |
| Annex HEAD (`resolveAnnexDelivery`, signed `fetchS3Object`) | 1.03 | 0.95 | 0.41 | 0.16 | 0.44 | 0.14 |
| S3 signing, HEAD or presign (aws4fetch, caller not on the stack) | 0.53 | 0.50 | 0.37 | 0.18 | 0.45 | 0.14 |
| Presign (`buildRedirectUrl`) | 0.31 | 0.27 | 0.36 | 0.14 | 0.42 | 0.13 |
| Building the response (`fileOrIndexHandler`, header helpers) | 0.52 | 0.47 | 0.24 | 0.10 | 0.34 | 0.11 |
| Garbage collection | 0 | 0 | 0.31 | 0.16 | 0.02 | 0.01 |
| Other: runtime native in the isolate | 0.94 | 0.87 | 1.04 | 0.53 | 1.03 | 0.33 |
| Other: unattributed JS | 0 | 0 | 0.00 | 0.00 | 0.01 | 0.00 |
| **Sum, first request only** | 26.93 | 24.96 | 8.48 (7.50-24.41) | 4.21 (3.38-4.59) | 6.49 (3.38-15.81) | 2.10 (2.08-2.83) |
| **Sum against the 17.3 ms production mean** | | 144% alone, 559% with start-up (96.7 ms) | | 24.3% | | 12.1% |

The production mean is S4's 17.3 ms for ASN 45102, 98.3% of it nm000229 (measured in production by S4).
Percentages are computed.

Measured totals behind the computed column, main-thread CPU per request net of the calibration spin and the dispatch (includes Miniflare's local D1 and cache):
(b) 5.01 ms (4.52-5.49, 2 runs) in the first batch and 7.78 ms (7.52-7.81, 3 runs) in a second, later batch; (c) 2.72 ms (2.28-3.16) and 4.07 ms (3.87-4.45) (measured).
The same configuration differed by up to 1.6 times between batches (computed), and the calibration spin's own cost moved between 3.3 and 4.8 ns per iteration (measured): this machine's CPU time per request is itself load-dependent.
Miniflare's own work in the first batch was about 0.8 ms per (b) request (computed: 5.01 measured minus 4.21 computed).

Run (d), the rate limiter (computed CPU from profiles, then measured main-thread differences):

- Counter present (one client address, as above): limiter frames 0.41 ms (b) and 0.43 ms (c) (computed).
- Counter absent (a new address each request): limiter frames 0.36 ms (b) (computed), nemar-api sum 3.63 ms (3.51-3.75, 2 runs) (computed).
- Limiter bypassed (`ENVIRONMENT=development`): nemar-api sum 2.95 ms (b) and 1.04 ms (c) (computed, 2 runs each).
- Interleaved unprofiled batch, main-thread per request: limiter on 7.78 (b) and 4.07 (c); bypassed 5.65 (b) and 2.46 (c); counter absent 6.90 (b) and 4.07 (c) (measured, 3 runs each).
  The limiter therefore costs 2.1 ms (b) and 1.6 ms (c) of main-thread CPU (computed), part of it Miniflare's JavaScript Cache API serving the counter's `match` and `put`, which production's native cache does not run in the Worker; its own frames are 0.4 ms (computed).
  An absent counter is not costlier than a present one (computed).

The logger lines (S1), on cbdd8e28: logger frames 0.37 ms (b) and 0.29 ms (c) per request (computed, 3 runs); nemar-api sums 3.98 ms (b) and 2.51 ms (c) against 4.21 and 2.10 after S1 (computed).
Unprofiled, interleaved: pre-S1 7.71 (b) and 4.46 (c) against 7.78 and 4.07 after S1 (measured), a difference of at most 0.4 ms (computed), inside this machine's run-to-run spread.

## Start-up

The bundle `wrangler deploy --dry-run` builds from `wrangler-sccn.toml` is one unminified `worker.js` of 8,536,403 bytes (measured), plus seven license texts.

- **Module evaluation, fresh isolate, no profiler:** 71.7 ms main-thread CPU (69.1-76.2, 5 isolates) (measured), 122.1 ms on all workerd threads (121.7-124.6) (measured), 107 ms wall (measured).
  The other 50 ms (computed) is V8's background compile and GC helper threads, off the request thread.
  The profiler itself adds about 14 ms to it (85.6 ms profiled, computed), so absolute start-up numbers come from unprofiled runs only.
- **What module evaluation is (pooled share of 3 profiled runs, measured):** JavaScript evaluation 66.8%, garbage collection 24.4%, runtime native 8.9%.
  By package: zod in four copies 29.1% (the copy under `@modelcontextprotocol/server` 8.7%, `zod` 7.7%, the copy under `@modelcontextprotocol/core` 7.4%, `zod4` 5.3%), the bundle's own top-level statements 17.9%, bundler helpers and unmapped frames 9.9%, `shared` 2.6%, `@modelcontextprotocol/core-internal` 2.4%, hono 1.2%, the app's `src` 1.1% (measured shares).
- **First request to that isolate** (the edge copy already fresh in the cache, as in a busy colo; Miniflare's own isolates warmed): 26.25 ms main-thread (19.63-28.19, 5 runs) (measured), 24.96 ms for nemar-api after the dispatch (0.49 ms, measured) and Miniflare's work (0.8 ms, computed) (computed).
  Half of it (51.1%, measured share) is Hono building its route matchers on the first match (RegExpRouter and TrieRouter frames; a data-host request passes through both `app` and the re-entered `api`); the scan is 18.3% (measured share).
- **Warm-up, main-thread CPU per request in that isolate (median of 5, measured):** request 1: 26.2 ms; 2: 8.6; 3: 6.8; 4: 6.6; 5: 6.7; 10: 6.3; 20: 5.9; 50: 5.7; requests 21-50 pooled: 6.2.
  For nemar-api alone (computed): request 1: 25.0 ms; request 2: 7.3; requests 3-10: 5.8; requests 21-50: 5.3; after 250 requests (run b): 4.2.
- **Mean CPU per request for an isolate that serves n requests and is then replaced** (computed from the curve, nemar-api only; past request 50 the 21-50 mean is used):

| n | start-up billed to the first request | start-up not billed |
| --- | --- | --- |
| 1 | 96.7 ms | 25.0 ms |
| 2 | 52.3 | 16.4 |
| 5 | 24.7 | 10.4 |
| 8 | 17.3 | 8.3 |
| 10 | 14.9 | 7.7 |
| 20 | 10.0 | 6.4 |
| 50 | 7.1 | 5.7 |
| 100 | 6.2 | 5.5 |

Whether Cloudflare bills global-scope evaluation to the first request's CPU time is not determined by this local run.

## Unexplained remainder

Against S4's production mean of 17.3 ms (measured in production), the local warm request leaves 13.1 ms per request unexplained for a memo miss (b) and 15.2 ms for a memo hit (c) (computed).
No warm group carries it: the largest outside the scan are routing (0.52 ms), runtime native (0.53 ms) and the rate limiter (0.41 ms in frames, up to 2.1 ms with its local Cache API work) (computed).

What the local numbers can explain: fresh isolates.
If start-up is billed to the first request, isolates that average about 8 requests before being replaced reproduce 17.3 ms (computed, table above); if it is not billed, about 2 requests (computed), nearly every other request on a new isolate.

What a local run cannot settle:

- whether start-up is billed, and how long production isolates live on this traffic (colo SIN; `wrangler-sccn.toml` sets `[placement] mode = "smart"`);
- how fast a production core is against this machine's, whose own CPU time per request moved by 1.6 times between batches (measured, Breakdown);
- garbage collection in a long-lived production isolate shared by concurrent requests (memory median 62 MB, owner's reading) against 0.16 ms per request here (computed);
- the native cost of production's Cache API and D1 binding calls, which Miniflare implements in JavaScript outside the measured isolate.

How to tell the two apart: the owner query below gives nm000229's median and average.
A median near the local warm cost (about 2 to 6 ms, computed, Breakdown and Start-up) with an average near 17 ms means a tail, which fits fresh isolates.
A median near 17 ms means a per-request floor that none of the groups above reproduces locally; note the owner's whole-Worker median of 23 to 28 ms (nemar-api Metrics, 2026-12-02, measured in production) leans this way.

Leads outside this card's scope, for their owners:

- Start-up: zod in four copies is 29% of module evaluation and garbage collection 24% (measured shares); one zod, or the MCP routes' schemas built on first use, would cut it.
- First request: Hono builds route matchers for every API route on the first match, about 12.75 ms of 25 (computed).
- `fileOrIndexHandler` runs `loadVersionRows`, a D1 query, before it knows the answer is a file; a file 302 never uses it (0.07 to 0.21 ms per request, computed, plus a D1 round trip).
- Production isolate churn is the deciding unknown: a per-isolate request counter in `Server-Timing` on data responses would measure it.

## Owner query

Where: Workers & Pages > nemar-api > Observability > Query builder, time range Last 24 hours.
The builder groups only by a whole field: the query API's `groupBys` entry takes a field name and nothing else, while filters can match a prefix (the Cloudflare SDK 5.2.0 `TelemetryQueryParams` types; wrangler bundles that SDK).
So "grouped by the first path segment" is one total plus one query per dataset, identical except for one filter value:

1. Filter: `$workers.event.request.url` starts with `https://data.nemar.org/`.
   This alone is the total query.
2. For a dataset, add a second filter: `$workers.event.request.url` starts with `https://data.nemar.org/nm000229/`.
   Repeat with `on004122`, `on004118`, `on003825`, `nm001033`, `nm000750` and `on006110` (S4's top datasets plus the largest-manifest tail, 89.8% of S4's sampled data-file requests, computed).
3. Visualizations: Count; Average of `$workers.cpuTimeMs`; Median of `$workers.cpuTimeMs`; P90 of `$workers.cpuTimeMs`; Sum of `$workers.cpuTimeMs`.
   If the builder names the CPU field differently, use the CPU time field it lists under `$workers`.
4. No group by.

Reading it: a dataset's share of billed CPU is its Sum divided by the total's Sum (the sampling cancels).
Logs are sampled at 20% since about 15:00 PST on 2026-12-02, so for a window after that, requests are Count times 5 and CPU milliseconds are Sum times 5; Average, Median and P90 stand as they are.
Then compare nm000229's Median with its Average, as in the previous section.

## Method

- **Bundle and runtime.** `wrangler deploy --dry-run -c wrangler-sccn.toml --outdir` (wrangler 4.85.0) of 1d693157 and of cbdd8e28, run in workerd (Miniflare 4.20260424.0, darwin-arm64) with the production compatibility date and flags.
  A small wrapper module imports the bundle on demand, so module evaluation runs inside a profiled request; it rebuilds each request at its `https://data.nemar.org/...` URL, calls the bundle's `fetch`, and holds the calibration spin.
  Its frames are excluded (0.1 ms profile per request, measured).
- **D1.** Miniflare's D1 with every migration applied by `backend/test/helpers/miniflare-d1.ts`; seeded with one user, nm000229 public and active, and versions 1.0.0, 1.0.1 and 1.0.2.
- **S3.** `backend/test/helpers/s3-manifest-standin.ts` serves nm000229's v1.0.2 manifest, read once anonymously from `nemar.s3.us-east-2.amazonaws.com` with User-Agent `nemar-cf-cost-s2a (read-only)`: 526,581 bytes, 1,470 entries, 196 `.con` files (measured); deleted after the runs.
  A local responder answers each annex HEAD with the manifest's size.
  Bindings are `wrangler-sccn.toml`'s `[vars]`, with `S3_ENDPOINT_URL` pointed at the stand-in and a placeholder key pair, so signing runs and no credential exists.
- **Requests.** Sequential GETs of `https://data.nemar.org/nm000229/v1.0.2/<path>` with `Range: bytes=0-1048575`, `User-Agent: curl/8.5.0` and a `CF-Connecting-IP`, the shape S4 saw from ASN 45102.
  Every measured request answered 302 (measured): `desc="fresh"` in (b) and on the first requests of (a), `desc="memo"` in (c).
- **Runs.** (b): the 196 `.con` paths plus 4 other annexed paths, after 50 warm-up requests to other paths; (c): then 200 requests to `sub-01/ses-0/meg/sub-01_ses-0_task-0_meg.con` after 20 warm-ups; 3 profiled runs and 2 unprofiled, each in a fresh workerd.
  (a): a fresh workerd whose persisted cache, filled by a priming process seconds earlier, already holds a fresh edge copy, with Miniflare's own isolates warmed first; module evaluation, then requests 1 to 50 on distinct `.con` paths, each its own window; 5 unprofiled runs and 3 profiled.
  (d): (b) and (c) with a new `CF-Connecting-IP` per request, and with `ENVIRONMENT=development` (the limiter's own bypass), 2 profiled runs each; then one interleaved unprofiled batch of limiter on, bypassed, new addresses, and the pre-S1 bundle, 3 runs each.
- **CPU.** The V8 inspector's `Profiler` domain on the nemar-api isolate, interval set to 100 µs; under this load the sampler achieved about one sample per 0.3 ms (measured: about 5,000 non-idle samples per 200 requests in b).
  A sample is weighted by the time to the next sample.
  The workerd main thread's CPU time is read per window from the kernel (`proc_pidinfo`, microsecond resolution).
- **Calibration.** The machine ran at a one-minute load average of 38.6 to 51.2 on 14 cores during the kept runs (measured), and a profile charges a function for the time its thread waits preempted.
  Each profiled window therefore runs, after every request, a fixed spin (200,000 iterations; 2,000,000 in single-request windows) whose true CPU is known from long spin windows on the main thread in the same run.
  k = profiled spin time divided by true spin CPU: 2.50 (1.78-5.32) in (b), 3.12 (1.61-5.58) in (c), 1.4 to 1.5 in (d) (measured); a group's CPU is its profile time divided by k (computed).
  For (a), one spin per window is a single calibration point and the profiler adds its own cost to a fresh isolate, so (a) is allocated by pooled profile shares of its unprofiled CPU instead; the three profiled first requests gave k of 0.99 to 1.00 and 26.9 ms of profile (measured), consistent with the 24.96 ms allocated.
- **Groups.** A sample goes to the first frame, from the leaf toward the root, that a rule claims by source file and function through the bundle's source map: `rateLimit.ts` to the limiter; `index.ts`, `maintenance.ts`, `host-routing.ts` and the route closure to routing; `loadPublishedDataset`, `resolveVersion` and `loadVersionRows` to the gate; `manifest-source.ts` and the memo to the read; `manifest-scan.ts` and `manifest-queries.ts` to the scan; `chunked-delivery.ts` and `fetchS3Object` to the annex HEAD; `buildRedirectUrl` and `generatePresignedGetUrl` to the presign; the handler and its header helpers to the response; `access-log.ts` and hono's logger to the logger.
  Hono and aws4fetch claim a sample only when no application frame is on its stack; native frames pass to their caller; `(program)` and native frames with no JavaScript caller are "runtime native"; module evaluation's window is all start-up.
- **Not run.** Nothing reached production, staging or any NEMAR host; the full test suite was not run (not run, would check: the full suite, because it is the integration gate; this card changes no code).
  Every temporary file, the manifest included, lived under the worktree's `.tmp-cfcost/` and was deleted.

## Owner query result (read by the manager in the dashboard, 2026-12-02 ~16:40 PST, at the owner's request)

nemar-api Observability, Query builder, Last 24 hours, invocation events filtered by `$workers.event.request.url` prefix; `$workers.cpuTimeMs`.
Logs were sampled at 100% until about 15:00 PST and 20% after, so counts and sums mix both rates; averages, medians and P90 stand, and the shares below are ratios of sums over the same window (all values measured unless marked computed).

| Prefix | Count | Avg ms | Median ms | P90 ms | Sum ms | Share of data.nemar.org CPU (computed) |
|---|---|---|---|---|---|---|
| `https://data.nemar.org/` | 949,550 | 76.87 | 24 | 212 | 72,989,796 | 100% |
| `https://data.nemar.org/nm00` | 725,063 | 64.85 | 21 | 186 | 47,018,787 | 64.4% |
| `https://data.nemar.org/on00` | 215,666 | 120 | 44 | 341 | 25,952,773 | 35.6% |
| `https://data.nemar.org/nm000229/` | 44,551 | 16.52 | 6 | 46 | 736,092 | 1.0% |

Reading: the mean is about 3.2 times the median on data.nemar.org (computed), so billed CPU is carried by the tail, spread across many datasets, not by nm000229 or ASN 45102 (1% of CPU). nm000229's own median (6 ms) is close to S2A's local warm figure, so isolate start-up is not the main cost there.
