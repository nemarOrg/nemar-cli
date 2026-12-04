# S4 findings: the bulk data.nemar.org client and the nm000254 503s (#2636)

**Run stopped at a stop condition.** 63 of 101 nm000254 probes (measured) answered 503 `plain object HEAD returned HTTP 403`, and the production sample shows the same 503 on four more datasets (on003825, on004587, on006923, on005810). Every one of the 63 objects answers an anonymous S3 HEAD 200 with the manifest's exact size (measured). This is a live, multi-dataset delivery fault on objects that exist, so the run ended before recommending a client decision, as the card requires. Sampled 2026-12-02 between 23:31 and 23:42 UTC.

## The client

Sample: one `wrangler tail` of nemar-api, 297 s of events (measured), 3,170 fetch invocations (measured), 10.66 a second (measured). That is about 921k a day (computed), close to the 995k baseline, so the tail kept most traffic. The tail can itself sample under load: the shares below hold, but counts are only a sample. data.nemar.org carried 88.1% of sampled invocations (measured), api.nemar.org 11.5%, zarr.nemar.org 0.4%.

**The issue's client was not active in this window.** ORD (Chicago) carried 0 of 3,169 sampled invocations (measured); no Edge user agent and no ASN 63150 appeared. That client is intermittent, or it has stopped. Only the owner's 24-hour query below can size it.

Shares of the 2,792 sampled data.nemar.org requests (measured; the denominator includes this run's 70 probe requests), with the daily figure as a share of 995k invocations (computed):

- **ASN 45102 Alibaba Cloud LLC, colo SIN, country SG: 46.0%** of data requests, 40.5% of all invocations (about 403k a day, computed). It comes from 44 distinct client addresses (measured), the busiest carrying 5.8% of that ASN's requests. 98.3% of its requests send a `curl` user agent, 91.1% send `Range`, none send `Referer`, and none send `accept-language`. 98.3% are for one dataset, nm000229 (`.con` files), and 93.9% answer 302. The busiest address peaked at 25 requests in a 60 s window (measured). Mean CPU was 17.3 ms (measured).
- **ASN 4538 China Education and Research Network, colo HKG: 16.9%** (about 148k a day, computed). It comes from one client address (measured), sends `python-requests` (51%) or an unparsed user agent, and sends `Range` on 100% of requests. It walks on004122 and on004118 (`.set`) and peaked at 133 requests in a 60 s window (measured), the highest of any address. 100% answer 302.
- **ASN 36352 ColoCrossing, colos ATL and EWR: 9.6%.** These are crawler user agents from 185 addresses (measured), none over 1 request a minute, with no `Range`, mostly nm001033 and nm000750.
- **Everything else: 27.5%** (measured), with browsers at 1% or less each. The whole sample touched 118 datasets (measured).
- **Over all data requests:** `Range` present 58.9%; status 302 70.1%, 200 24.7%, 503 4.7%, 404 0.5%, 502 one request (measured). Requests Cloudflare flags as verified bots, all categories: 13.5% (measured).

Inputs for S2. These count data-file requests only (2,422, measured), excluding this run's own probe:

- **Requests per distinct path:** 617 distinct dataset/version/path keys, 3.93 requests per path on average (measured), and at most 130 on one path (measured). `Range` splitting drives this.
- **Repeat share:** 73.9% repeat a path requested in the previous 60 s by any client (measured), and 72.3% in the same colo (measured).
- **Retry share:** 3.5% follow a 503 for the same path (measured).
- **Top 30 datasets by sampled requests (measured):** nm000229 1263, on004122 243, on004118 230, on003825 218, nm001033 166, nm000750 44, nm000577 17, on004587 17, nm000254 14, on006110 12, nm000764 9, nm001006 7, on000117 7, nm000158 7, on006370 7, on003766 5, on007823 5, on006104 5, nm001032 4, nm000169 4, nm001001 4, nm000132 4, on004388 3, nm000266 3, nm000335 3, nm000349 3, on007788 3, nm000228 3, on004602 2, nm000751 2.

None of the sampled clients identifies as a NEMAR service or a known partner. The 58 requests from Cloudflare's own ASN 13335 carry no user agent and answer 200. They are a Worker or Cloudflare-side fetcher; who runs it is not determined.

## Decision recommended

**Withheld (stop condition).** The 503 fault comes first. These numbers are for the lead (L2), not a recommendation. The current largest client, ASN 45102 at its sampled rate, is about 12.1M requests a month (computed). That costs about $3.63 a month in requests at $0.30 per million, plus $1.21 a month in CPU at the 5 ms target, or $4.18 at its measured 17.3 ms mean (computed, $0.02 per million CPU ms). Any per-IP rule would need a threshold above 133 requests a minute: that is the CERNET single-address downloader, which answers 302 normally. No ASN-wide block is supported: ASN 45102 also sent 22 sampled requests from browser user agents.

## nm000254 503s

**Verdict: the Worker's own signed request is refused on objects that exist; this is not nm000254 data loss.**

Probe results (measured): GETs without following redirects of the issue's example path and of 100 annexed paths drawn with seed 2636 from the public v1.0.0 manifest. 38 answered 302 to the S3 host, with `Server-Timing` `gate` and `manifest;desc="fresh"`. 63 answered 503 with no `Server-Timing`. Anonymous S3 HEAD of every one of the 101 plain objects answered 200 with `Content-Length` equal to the manifest size. Under the card's rule, a 503 with an anonymous 200 of the right size points at the Worker's signed request: its credential, its signature, or a policy for that principal.

Supporting facts:

- **No chunking.** nm000254's `remote.log` on the `git-annex` branch has no `chunk=`, so there are no chunk-only files and the 403-versus-404 chunk fallback is not involved.
- **All objects are present.** The landing JSON reports `data_complete` 1 and `bytes_present` 274,783,850,623, which equals the manifest's unique annex bytes (274,783,850,587) to within 36 bytes (measured).
- **No carve-out applies.** nm000254 is not under a private carve-out now: anonymous reads answer 200. A carve-out (`NotResource` on the anonymous Allow, ADR 0145) also cannot deny the Worker's signed reads (`bucket-policy.ts` docblock).

Pattern:

- **By file type in nm000254 (measured):** 63 of 66 `.gz` files answered 503 (`.tsv.gz` and `.nii.gz`), and 0 of 35 `.set` and `.vhdr` files did. Size does not separate them.
- **On other datasets it is intermittent per path:** in the tail, 79 on003825 paths answered both 503 and 302 within the 5 minutes (measured), and on003825 `.jpg` files answered 85 times 503 and 114 times 302.
- **It is not tied to one deployment or colo:** one script version served every sampled event (measured), and 503s came from 25 colos, including this probe's LAX (measured).
- The issue's example path answered 302 to the lead and again here, which fits an intermittent fault.

History checked:

- **Commits since 2026-11-20** to `bucket-policy.ts`, `chunked-delivery.ts` and `s3.ts`: 4bbe91d5 (2026-11-27, compact carve-outs), 39e2ee3f (2026-11-25, serving-index staging), 0b6d9f3a and 0319bf5b (2026-12-02, key validation and a shared `s3OptionsFromEnv` that honors `S3_ENDPOINT_URL`).
- Whether production carries the 2026-12-02 two was not checked.
- None changes how the HEAD is signed (`fetchS3Object`, aws4fetch, static key, no session token).

For the lead (L2): the cause is not identified, because a HEAD carries no S3 error body. The next read is the S3 error code for one failing key, read with the Worker's own principal. A signed GET of a key that just answered 403 returns XML that names `AccessDenied`, `SignatureDoesNotMatch` or `RequestTimeTooSkewed`. CloudTrail S3 data events, or S3 server access logs, show the same for the HEAD. Either needs the backend's AWS credential, so it is an owner or lead step. A code-side aid would be to log the S3 request id of the refused HEAD next to the existing reason. Until it is fixed, every refused HEAD is a failed download: 89 of the 2,722 sampled data requests that were not this probe's, 3.3% (measured). It also costs a client retry: 3.5% of data-file requests are retries (measured). S1's `nemar_api_errors` is not in production yet. Once it is, grouping its 503 points by dataset and reason counts the next ones by dataset and ray.

## Owner steps

No Cloudflare rule is recommended. To confirm the client shares on 24 hours of data, which this 5-minute sample cannot do, use Workers & Pages > nemar-api > Observability > Query builder. Set the time range to Last 24 hours, add the filter `$workers.event.request.url` contains `://data.nemar.org/`, set the visualization to Count, and run three queries (field names as the builder lists them; if one is named differently, pick the matching `request.cf` or request header field):

1. Group by `$workers.event.request.cf.asn` and `$workers.event.request.cf.asOrganization`.
2. Group by `$workers.event.request.cf.colo`.
3. Group by `$workers.event.request.headers.user-agent`.

The dashboard has sampled at 20% since about 15:00 PST on 2026-12-02, so multiply counts after that time by 5. Shares need no correction.

For the 503s, use the same builder with the filter `$workers.event.response.status` equals 503, grouped by `$workers.event.request.cf.colo`. With the extra filter "message contains `plain object HEAD returned HTTP 403`", it lists the affected URLs and their datasets. The `[data]` line goes away when S1, PR 2640, merges; after that, use S1E's error points.

## Method and budget

- **Public requests:** 205, measured from the request log. That is 1 `gh api` read of nm000254's `remote.log`, 1 anonymous GET of `api.nemar.org/datasets/nm000254`, 1 GET of the v1.0.0 manifest on S3, 101 data.nemar.org GETs without following redirects, and 101 anonymous S3 HEADs. All used User-Agent `nemar-cf-cost-s4 (read-only)`, at most 2 a second, out of the 300 allowed.
- **Tail:** one `wrangler tail nemar-api --format json` session, 302 s wall clock (measured, 23:31:50 to 23:36:52 UTC). It ended on its own after 5 minutes (cfman printed `Command failed`), was not restarted, and stayed under the 10-minute limit.
- **Aggregation:** with the Python standard library. The 70 sampled probe requests are excluded from the S2 inputs, and client addresses were only counted, never written. The raw sample and the probe files were deleted after aggregation.
- **Not done, because of the stop condition:** the client decision, and any probe beyond the 205.
