# Cut nemar-api Cloudflare cost (#2633)

Status: DRAFT, awaiting owner approval; pack review done (section 7).
Written: 2026-12-02 by the lead (Opus, xhigh), from epic #2633 and sub-issues #2634, #2635, #2636 and #2638.
Owner decisions already made (2026-12-02): yes to all three original issues; plan with the lead, run through the manager loop; epic-dev structure where it fits; production sampling rate 0.2 (Q1); Workers AI filed as #2638 and added (Q2).
Done by the owner's session on 2026-12-02 (step O0): production nemar-api Logs sampling set to 20% in the dashboard. **The next production deploy without S1R resets it to 100%, so no release of any kind ships before S1R is on `dev`** (risk R0).
Decided by the owner and outside this plan: nobody sets a Cloudflare spend limit (hitting one stops the API).

## 0. How the manager uses this plan

### Start prompt

```text
You are the manager of nemar-cli cf-cost (#2633).
Run one tick of the runbook at /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/runbook.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/board.md.
Your manager id is mba-claude-opus-cfcost, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

Run on Claude Code as `/loop` followed by the start prompt, with no interval.
Pacing: 30 minutes while workers run, 60 while everything waits on people.
The manager id differs from the quick-wins loop's (`mba-claude-opus`) on purpose: the two loops hold separate boards and separate leases.

### The tick

`runbook.md`, which follows the skill's tick and adds this project's rules.

### Precedence

The owner's later instructions override this plan and are logged with `decide`.
The repository's `AGENTS.md` and `.rules/` override this plan; no exceptions are claimed.

### Merge authority

The manager may merge, after the skill's merge gate:

- S1, S1R, S1E and S2C into `dev` (squash);
- S2 into `dev` only after question Q3 is answered "accept", or "accept with the changes I name" once those changes are applied;
- S3 and S5 into the epic branch `feature/issue-2635-epic-path-index` (squash, as `.rules/git.md` says for phase PRs);
- S6, the epic branch into `dev`, with a merge commit, only after question Q4 is answered "approve" and every check of the full CI run is green; never with `--admin`.

The manager never merges: a `dev` to `main` release pull request, the plan's own draft pull request #2637 (the owner merges it at CP4), any pull request in another repository, or anything with a deploy step of its own.
It never deploys, never runs a migration, never changes a Cloudflare dashboard, zone, WAF or rate-limit setting, and never sets a spend limit.

### Outward actions this plan authorizes (the owner's request of 2026-12-02)

- Posting S4's verified findings as one comment on #2636, and S8's as one comment on #2638 (the manager posts each worker's draft verbatim, after verifying it).
- Review findings and their outcomes as comments on this plan's own pull requests; `gh run rerun <id> --failed`, once per failure.
- One closing comment on each of #2634, #2635 and #2636 when its production gate passed, quoting the numbers; the manager closes those three issues. The owner closes #2633 and #2638.
- The phase sub-issues of #2635 and the epic branch, created by the lead at L1 with `project:epic-dev`.
- At most one new issue for a code cause of the nm000254 503s, filed by the lead at L2 from S4's proposed body, when the fix does not become a step of this plan.
- One comment on #2656 with L2's zone-cache hypothesis and the plan's S9 (diagnostics) and S10 (cache bypass), posted by the manager from `notes/CP2.md`.
- One issue per review finding the lead rules "filed" (code the pull request does not touch), filed by the manager with the finding and the ruling.
- The CPU-floor issue the owner's Q3' answer (option A) calls for, filed by the manager under #2633 with S2A's evidence (start-up of about 72 ms per fresh isolate, Hono's route matchers built on the first request, four copies of zod, and the per-isolate request counter S2A proposes to measure isolate churn).

Nothing else outward: every Cloudflare change, every release and every measurement read from billing is an owner step (section 3).

### Questions that may take a default

None.

### Routing

Tiers map to models in the board's Parity table: worker is Sonnet xhigh, worker-hard and lead are Opus xhigh, reviewers are Sonnet xhigh (the owner's rule).
No frontier trigger: Fable only when the owner asks.
The advisor (lead tier) is consulted, before any fix, on a finding that touches the visibility gate, the scoping of a cache key, ETag freshness, or a secret in a logged path; once on S2's ADR before Q3; and whenever S2C's or S5's differential test reports a mismatch.

## 1. Goal and baseline

Bring the account to the included allowances, or as near as possible, without losing the diagnostics NEMAR relies on or slowing downloads.

Baseline, read by the owner on 2026-12-02 from the Cloudflare dashboard (quoted from the issues; the lead could not read billing):

| Item | November cycle (Oct 29 to Nov 28) | Now |
| --- | --- | --- |
| Total | $274.44 | |
| Workers CPU | $156.76, 7.87B CPU ms (about 103 ms per request on average, computed) | data-file 302: median 23 to 28 ms, P90 164 ms, P99 578 ms; memory median 62 MB (nemar-api Metrics, 24 h to 2026-12-02) |
| Observability logs | $81.60, 155.6M events (about $60 of it on the 2026-11-24 spike of 53.5M data requests) | about 1.5 GB a day under volume pricing (50 GB per cycle included, then $0.25 per GB, since 2026-12-01); 20% sampling from 2026-12-02 (O0) |
| Workers requests | $20.10 | 995k invocations in 24 h; 830k (83%) through the Chicago colo |
| Workers AI | $14.14 | #2638, section 2.4 |
| Errors | | about 8k 503s an hour on nm000254 v1.0.0 (`plain object HEAD returned HTTP 403`) |

Checked by the lead against Cloudflare's published prices (computed, not measured): $0.60 per million events past 20M gives 156M events; $0.30 per million requests past 10M gives about 77M requests; $0.02 per million CPU ms past 30M gives 7.87B ms. The three are consistent.

Expected effect, computed: logs fall mostly by sampling (the invocation log, about 4.3 KB per kept request, dominates the bytes; the logger lines S1 removes are a small share); CPU per data-file request falls from a full manifest scan (20 ms wall for nm000254's 3.4 MB manifest, measured by the lead with `Server-Timing` on 2026-12-02; about 140 ms for nm000281's 43 MB under local workerd, ADR 0072) to a cached answer or one shard lookup; request count falls only if S4's decision and the owner's step O3 turn the bulk client away.

## 2. Steps

Each step has one card in `cards/`, dispatched verbatim; the board's Steps table carries order (S1R first), state and dependencies.

| ID | Goal (one sentence) | Gate (summary; the card has the literal commands) | Depends | Tier | Timebox | Base |
| --- | --- | --- | --- | --- | --- | --- |
| S1R | `wrangler-sccn.toml` samples production logs at 0.2 and staging at 1, so the next deploy keeps O0's 20% | TOML test pins both; revert check | none | worker | 1h | dev |
| S1 | No request writes the two logger lines or a reject line | logger-absent pin; reject grep empty; revert check | none | worker | 2h | dev |
| S1E | Every 5xx on every host and every failed queue, email or scheduled run writes one capped, unsampled Analytics Engine point with ray id and reason | entry-point tests (a) to (g), including the cap and the reason header never leaving; four revert checks | S1 | worker-hard | 1d | dev |
| S4 | The bulk client and its share are named, a decision is recommended, the nm000254 503s are explained, S2's inputs are measured, and exact owner steps exist for any rule | findings with five sections, measured counts, no IP or credential | none | worker-hard | 4h | none (read-only) |
| S8 | Workers AI call sites are listed and the owner has exact reads to attribute the spend | findings with four sections | none | worker | 2h | none (read-only) |
| S2 | A proposed ADR decides the layers (per-path cache, index), keeps I1 to I16, and carries measured costs | ADR index test; I1 to I16 present; S2C outcome stated; advisor design review; Q3 | S4 | lead | 1d | dev |
| S2A | A measured breakdown says where a data-file 302's CPU goes outside the scan, start-up included, with the owner's per-dataset CPU query | evidence with five sections, measured per-group CPU | none | worker-hard | 4h | none (local) |
| L1a | Card S2C matches ADR 0150 (D2 floor included), so S2C dispatches when #2664 merges | `card` passes on S2C; a note names the #2664 head read | none | worker-hard | 45m | plan branch (manager commits) |
| L1 | After the D1 gate: the epic exists and S3, S5 and O4 match ADR 0150, or the index steps are dropped | `card` passes on the three; epic branch exists | S2, S2A, O7 | lead | 2h | plan branch |
| S9 | When S3 refuses the signed HEAD, the log line names S3's error code and request id (#2656); responses unchanged | diagnostic test with cap and throwing GET; revert checks | S1E | worker-hard | 3h | dev |
| O7 | Owner: read the D1 index gate for 2026-12-03 | the gate ratio against D1's threshold; medians rise with manifest size | D1 answered | owner | - | - |
| S10 | Signed S3 requests bypass Cloudflare's cache (#2656 fix candidate) | pin on `cache: "no-store"`; signature unchanged; revert check | none | worker-hard | 2h | dev |
| S2C | Repeated file requests for manifests of at least 256 KiB are answered from a per-path Cache API entry, responses identical | no existing test edited; differential route tests; gate, freshness and `latest` tests | S2, L1a | worker-hard | 1d | dev |
| S3 | A module builds, stores and reads the path index, proven equal to `ResolvePathQuery`'s file answers | differential tests; build memory bound; build marker; bench thresholds | L1 | worker-hard | 1d | epic |
| S5 | The file route answers file paths from the index; every response stays identical | no existing test edited; route differential tests; I11 and I13 tests | S3, S2C | worker-hard | 1d | epic |
| S6 | The epic merges into `dev` with full CI green, a seam review and the owner's approval | `gh pr checks` green on the final head; Q4 | S5 | worker | 4h | dev |
| S7 | Staging shows file requests answered from the index | 95% `desc="index"` on pass 2; median reads per index answer at most 2; no 5xx | S6 | worker | 2h | none (read-only) |
| S11 | Conditional: ADR 0150 reads accepted on `dev` with the D1 gate's reading, when the gate failed and S2C already merged | ADR index test; only the ADR and its index entries change | L1 | worker | 30m | dev |
| L2 | O3's card holds S4's exact owner steps, or O3 is dropped | `card` passes on O3, or the note drops it | S4 | worker-hard | 1h | plan branch (manager commits) |
| O0 | Owner: production sampling 20% in the dashboard | done 2026-12-02 | - | owner | - | - |
| O1 | Owner: the next release, which must carry S1R | `wrangler-sccn.toml` on `dev` shows 0.2 before the release; `/health` version | S1R | owner | - | - |
| O2 | Owner: read logs and errors after a release carrying S1 and S1E | ingest per million requests at most one third of baseline; a 5xx findable by ray id; R7 trigger | O1, S1, S1E | owner | - | - |
| O3 | Owner: apply S4's rule, if any | the card's literal checks | L2 | owner | - | - |
| O4 | Owner: release the path index | `/health` version; `desc="index"` on a repeat request | S7 | owner | - | - |
| O5 | Owner: read CPU after O4 | billed CPU per request at most 50% and P99 at most 30% of the post-S1 baseline (Q3' A); median and P90 reported | O4 | owner | - | - |
| O6 | Owner: read the Workers AI numbers S8 names | Q7 answered | S8 | owner | - | - |

Owner steps carry Tier `worker` on the board (the skill has no owner tier) and are never dispatched: they start `blocked` and the manager moves each to `owner` when its dependencies are done.

### 2.1 Logs (#2634): S1R, S1, S1E, O0, O1, O2

- **The rate is 0.2, the owner's choice (Q1), and it is already live from the dashboard (O0).** S1R writes it into `wrangler-sccn.toml` so the next deploy keeps it; until S1R is on `dev`, no release may ship (risk R0), and S1R is first in the dispatch order.
  The lead had recommended 0.1 for headroom; the owner chose 0.2 for twice the sample. Both pass #2634's gate (two thirds less).
- **The headroom question stays open (risk R7).** The two baseline numbers disagree: 1.5 GB a day over about 1M requests is about 1.5 KB per request, while a sampled invocation log's `eventSize` is 4,348 bytes. At 1.5 KB a 53.5M-request day at 0.2 ingests about 16 GB; at 4.3 KB, about 46 GB, nearly the whole cycle's allowance (computed).
  O2 settles it: the manager computes the bytes billed per kept invocation from the owner's paired readings (one day's GB with that day's requests), projects a 53.5M-request day, and above 25 GB asks Q8.
- **Considered, not chosen now: `invocation_logs = false` plus one compact line per request.** The invocation log dominates the bytes, so turning it off and printing a short line of our own (method, host, path, status, CPU, colo, ASN) would cut bytes far more than the logger removal does, at the cost of the platform's own request fields. The owner chose sampling at 0.2; Q8 offers this alternative if the R7 projection is bad.
- **The logger lines go everywhere (S1).** Every data.nemar.org request is rewritten to `/data/...` and re-enters `api.fetch`, so it passes `accessLogger()` (`backend/src/index.ts`) and writes `<--` and `-->` lines beside the platform invocation log. Zarr and MCP hosts bypass `api` and log only the invocation, which would explain why November averaged about 2.0 events per request rather than 3 (computed from the bill; not measured per host). Under volume pricing these lines are a small share of the bytes, so S1 is hygiene, not the main saving. `redactSecretPaths` stays. The three reject lines in `loadPublishedDataset` go too.
- **Failures stay countable without full logs (S1E).** Head sampling keeps or drops a whole invocation (Cloudflare's Workers Logs page: "All logs within the context of the request are collected"), and nothing keeps errors outside the sample.
  So S1E adds one middleware, first on `app`, that writes one Analytics Engine point (dataset `nemar_api_errors`, `nemar_api_errors_dev` on staging) for every response at or above 500 on every host, and wraps the queue, email and scheduled handlers so a failure writes one too.
  Each point carries the ray id and a bounded reason (`annex-head-403`, `maintenance`, `exception:<name>` and a few more), passed by an internal header the middleware always strips.
  The index is the dataset id (else host and status), because Analytics Engine samples per index value and readers always weight by `_sample_interval`.
  A per-isolate cap of 120 points a minute, with the suppressed count carried on the next point, bounds an incident like nm000254's (8k 503s an hour would otherwise be about 5.8M points a month against the account's 10M included) and maintenance mode, which answers every request with 503.
  A separate dataset keeps `nemar_access_metrics`' blob layout, which nemar-observability reads, untouched.
- **Release path.** `main` takes only `dev` to `main` release pull requests, and a hotfix branched from `main` would need a hand version bump, which `AGENTS.md` forbids. S1R, S1 and S1E go into `dev` as standalone pull requests (not through an epic); the owner's next release (O1) must carry S1R; O2 waits for a release that carries S1 and S1E.

### 2.2 The manifest path index (#2635): S2, L1, S2C, S3, S5, S6, S7, O4, O5

**Why each file request rescans.** `fileOrIndexHandler` runs `queryManifest` with `ResolvePathQuery(rawPath)`, which streams the whole version manifest through the tokenizer (`manifest-scan.ts`) to answer one path, because the verdict must be `JSON.parse`'s (a document broken after the wanted entry is still malformed).
The edge copy (ADR 0072) removes the S3 read inside its 60-second trust window but not the scan; the per-isolate answer memo removes the scan only for the same path on the same isolate, keyed `resolve:<path>`.
A client walking every file, or a download manager splitting each file into Range requests across connections and isolates, misses the memo nearly every time: O(manifest) CPU per request.
`manifest-scan.ts` already names the fix: "a per-directory index written at publication is the follow-up that removes it."

**Integrity rules any index must keep** (S2's ADR states each by ID and how it is kept):

- I1. The visibility gate (`loadPublishedDataset`) and version resolution run before the index is read, exactly as before the manifest is read (ADR 0066, ADR 0072).
- I2. The index is keyed by dataset and version and by the manifest object's S3 ETag, never content-addressed across datasets, under a path no public route serves (ADR 0066).
- I3. The index is consulted only with an ETag the manifest's edge copy currently vouches for: inside the 60-second trust window or just confirmed by a 304 (ADR 0072). A rewritten manifest has a new ETag, so an old index is unreachable.
- I4. An index exists only for a manifest the scanner accepted whole; a malformed, truncated or `files`-less manifest never gets a usable index.
- I5. The index answers only what `ResolvePathQuery` would answer as `kind: "file"`; a directory, an absent path, an invalid path, the tombstone walk, `metadata.json` and `manifest.json` keep today's scan.
  An absent key falls back to the scan; the index never returns a 404 of its own.
- I6. Duplicate keys, a second `files` member, an array `files`, a non-object entry, or keys out of strictly ascending UTF-16 order make a manifest non-indexable: no index, and every request scans as today. (With strictly ascending keys no key repeats, so the one entry is `JSON.parse`'s last-wins value.)
- I7. Lookup treats keys as own data, so `__proto__` and other special names behave as `JSON.parse` builds them.
- I8. Building never holds the manifest: memory stays bounded by a shard, not the document (#1502).
- I9. The annex delivery rules are unchanged: an exact-size plain-object HEAD before a 302, chunk fallback only on a definitive 404, fail closed otherwise (ADR 0095); git-tracked files keep the broker path (ADR 0066).
- I10. Every response the index answers is identical in status, headers and body to the scan's, except `Server-Timing` (the manifest stage's `desc`, and an `index` stage counting cache reads).
- I11. A header whose shard is missing, evicted or unparseable falls back to the scan, never to a 404.
- I12. The lookup key comes from `normalizeBidsPath`, the same function `ResolvePathQuery` uses.
- I13. Keys use the resolved, immutable version tag, never `latest`.
- I14. The index stores manifest entries only: never a presigned URL, a HEAD outcome, or anything else that depends on the request or on S3's state.
- I15. The ETag is encoded safely in every key (URL-encoded, quotes included).
- I16. No edge cache holds the visibility gate's answer: the gate runs on every request.

**Recommended design (S2 measures it and either accepts it or overturns it with numbers).**
Lazily built, ETag-keyed, contiguous shards in the Workers Cache API:

1. When a request falls back to the scan, a builder visitor runs beside the query in the same pass.
   It requires strictly ascending keys and object values (I6) and cuts the entries, in document order, into shards of at most 512 entries or 256 KiB of JSON, whichever comes first.
   Each shard is a JSON array of `[path, entry]` pairs, stored with `cache.put` as it fills (at most two in flight, through `waitUntil`).
2. After the scan returns `ok` and every shard is stored, a header is stored last: format `v1`, the ETag, the entry count, the manifest header fields the scan returned, and the first path of each shard.
   A build that breaks a rule, fails a put, or ends in a malformed verdict stores no header, so it is never used (I4).
3. Keys sit beside the edge copy's: `__nemar-internal/manifest-index/v1/<dataset>/<version tag>/<etag>/header.json` and `.../shard-<n>.json`, with the edge copy's seven-day lifetime.
4. Lookup: the edge copy's ETag under ADR 0072's rules (I3), then the header, a binary search of the first paths, one shard, and an exact own-key match (I7).
   The header and recent shards also go in the existing answer memo, inside its 4 MiB cap, so Range-split requests on one isolate do no cache reads.
5. A hit answers `{ header, entry }` to the same code that a scan's `file` answer reaches today; a miss scans (and builds).
   `Server-Timing` reports `desc="index"` and an `index` stage with the cache reads the answer took.
6. A build marker (`building.json`, fresh for 60 seconds) or a `waitUntil` build keeps concurrent misses in one data center from all building (design review item 6).

Why this design: it is free per read (the Cache API, like the edge copy and the `manifest.json` response cache, ADR 0095); it needs no new binding, database or owner action; it holds one shard, not the manifest; and every failure mode is "scan as today".
Costs it accepts: each data center builds its own copy once per ETag (Chicago carries most traffic), concurrent misses may build the same index twice (identical bytes, idempotent), and a manifest out of order never benefits (nm000254's 8,696 keys are strictly ascending, checked by the lead; nm000281's were seen ascending in three sampled ranges, `backend/test/helpers/large-manifest.ts`).
The largest manifest (nm000281, 102,532 entries) makes about 200 shards; the 150,000-entry test manifest about 300; the build refuses past 600 shards, a cap S2 checks against the documented subrequest limit that Cache API calls count against.

**A per-path answer cache first, by a pre-registered rule (step S2C).** A Cache API entry keyed by dataset, resolved version, manifest ETag and path, holding only a `file` answer, removes Range-split repeats across every isolate of a data center in about half a day of work, under the same invariants.
It does not help a client that touches each path once, which the index does.
S2 decides from S4's numbers: S2C ships first, standalone into `dev`, when at least 30% of sampled data-file requests repeat a dataset, version and path requested in the previous 60 seconds; otherwise L1 drops it. The index proceeds unless the ADR shows the per-path cache alone brings the computed mean CPU per request under 15 ms.

Alternatives S2 must weigh in "Alternatives considered":

- Hash-sharded shards (needs every entry in memory, or multi-part shards and several reads per lookup).
- A D1 table in a separate database, built by a queue consumer (global and eviction-proof, but a new database is an owner action, every request adds a D1 round trip, and storage grows with every indexed version; never `nemar-db`, whose hourly export already locks reads).
- KV or R2 (per-read charges past the included 10M reads: about $33 a month for KV and $24 for R2 at November's 76M requests, computed).
- A sidecar index written at publication (every in-place manifest writer, in this and other repositories, must also rewrite it; it still needs I3's ETag check).
- A whole-manifest memo per isolate (breaks I8 for the large manifests that cost the most).
- Caching the plain-object HEAD per annex key for a short window (saves a subrequest, not CPU; an amendment to ADR 0095, so out of this ADR unless S2 argues it in).

**Measured premise (S2, 2026-12-02; lead ruling the same day).** The scan dominates only the tail. For the dominant traffic (ASN 45102, 46% of data requests, 98.3% on nm000229, mean CPU 17.3 ms per S4), nm000229's 1,470-entry manifest scans in 1.07 to 1.99 ms under workerd, and the whole route on a memo hit costs 0.43 ms under Bun; about 15 ms per request is outside the scan and unexplained. Request-weighted over S4's top 30 datasets the scan is about 4.8 ms under workerd (computed). Large manifests remain scan-bound (on003825 27.5 to 32.6 ms, on006110 127 to 363 ms, 150,000 entries 188 to 226 ms), matching production's P90 and P99.
So: S2 resumes with a tail-only expected effect; S2C stays kept (73.9% repeats); step S2A attributes the ~15 ms floor locally (start-up, middleware, rate limiter, gate, GC) and writes the owner's per-dataset CPU query; L1 opens the epic only after S2A and the owner's answer to Q3' (#2635's acceptance), so implementation effort follows the measured share of billed CPU the scan carries.

**Order.** S2 waits for S4, whose sample gives requests per distinct path, the repeat share, the share of retries after a 503, and the traffic-weighted datasets whose manifests S2 checks for order.
**Phases (epic-dev, after L1).** S2C, if kept, goes to `dev` beside the epic; S3 builds the index module without touching a route; S5 wires it into the file route; S6 merges the epic into `dev` after the full CI run and a seam review; S7 measures on staging after the dev deploy; O4 releases; O5 reads production.
The epic branch is `feature/issue-2635-epic-path-index`: `.github/workflows/test.yml` runs pull-request CI only for bases matching `feature/issue-*-epic-*`, so another name would leave phase PRs with no checks.

### 2.3 The bulk client and the nm000254 503s (#2636): S4, L2, O3

What the lead verified on 2026-12-02 (22:12 UTC, read-only, named User-Agent):

- **The steering option in the issue does not bypass the Worker.** Since ADR 0095 (2026-10-09) every `url` in `manifest.json` is the data-plane `bytes_url`; nm000254 v1.0.0's `manifest.json` lists 8,696 entries, all on data.nemar.org. Each file is still one Worker request.
- **nm000254 has no archive**: its landing JSON says "dataset 255.9 GB exceeds 100.0 GB archive limit; use direct download". The archive is the only route that moves a whole dataset in one request; a git-annex or DataLad clone that fetches from S3 directly would be the per-file route that skips the Worker (not verified for nm000254).
- **The issue's example 503 did not reproduce**: `sub-15/ses-01/eeg/sub-15_ses-01_task-dme_run-02_recording-respiratory_physio.tsv.gz` answered 302 (`Server-Timing: gate;dur=34.0, manifest;dur=20.0;desc="fresh"`, colo LAX), and its plain object answers an anonymous HEAD 200 with the manifest's size (213,516 bytes).
- Anonymous S3 answers 403 both for a missing key and for a listing; the Worker signs its HEAD (`fetchS3Object`), and only a definitive 404 lets the route try chunks (ADR 0095).

S4 is read-only: it sizes the client from a bounded `wrangler tail` and the owner's dashboard queries, probes nm000254 within a request budget, reads the code and the bucket-policy history, and recommends one of: leave it (after S5 each request costs one lookup), a per-IP rate-limit rule on data.nemar.org, or another step the owner chooses.
Any WAF or rate-limit rule is an owner step (O3) with the exact expression, action, period and threshold; no worker touches Cloudflare.

### 2.4 Workers AI (#2638): S8, O6, CP4

The Worker calls Workers AI for search embeddings (`@cf/baai/bge-small-en-v1.5`, `services/dataset-search.ts`) and reranking (`@cf/baai/bge-reranker-base`, `services/search-rerank.ts`), and meters LLM use in the Analytics Engine dataset `nemar_llm_metrics` (`services/llm-metrics.ts`).
S8 lists every call site, its trigger and frequency, and writes the exact reads; the owner runs them (O6, question Q7); the lead proposes a decision in the CP4 note (for example caching query embeddings), and any code change becomes a new card then.

### 2.5 Today (2026-12-02, owner's request)

The index cannot be decided today (O7 reads the full UTC day 2026-12-03 from 2026-12-04 06:00 UTC), so today's order is everything that does not wait on it:

1. L1a now (fits S2C to ADR 0150 at #2664's head; worker slot, Opus xhigh).
2. L2 now if a second worker slot is free, otherwise after L1a (both edit different files in the plan worktree and do not commit; the manager commits).
3. S2C as soon as #2664 merges and L1a is done.
4. S9 as soon as S1E merges; S10 now, beside it (independent files); both ship in the second release, and S9's log line tells whether S10 fixed #2656.
5. The manager files the CPU-floor issue (Q3' option A); the owner runs S2A's per-dataset query (`evidence/S2A-cpu-attribution.md`, "Owner query"), which also tells isolate churn from a per-request floor.
6. Releases: O1 as soon as S1E merges (it carries S1R, S1 and S1E), and a second release when S2C and S9 merge; releases are cheap here (several a day).

## 3. Owner steps and the numbers the owner reads

Workers cannot read billing or the dashboard; these readings are the plan's production gates.
Baseline (O2): for the three full UTC days before 2026-12-02 (before O0), Billing > Billable usage, the observability logs line (GB ingested per day), paired with nemar-api > Metrics, requests per day.
Read dates follow a literal rule (runbook, "Releases and read dates"): the deploy's UTC date plus 3 days, from 06:00 UTC.

| Step | The owner reads | Passes when |
| --- | --- | --- |
| O2 | the same pairs for the two full UTC days before the read date, after a release carrying S1 and S1E; Metrics CPU median, P90, P99 and billed CPU ms per request (the post-S1 CPU baseline for O5); Analytics Engine data points per day; whether an hourly cron's runs all appear (R1); the error query in `cards/O2.md` | GB per million requests at most one third of the baseline's, and a 5xx found by its ray id in `nemar_api_errors` (or none occurred); the R7 projection decides whether Q8 is asked |
| O5 | Billing's Workers CPU ms and requests for the full UTC day before the read date; Metrics CPU median, P90, P99, invocations, memory, exceeded counts | billed CPU ms per request at most 50% of the post-S1 baseline's and P99 at most 30% of its P99, at comparable traffic (Q3' option A, 2026-12-02); median and P90 reported, not gated |
| O6 | S8's reads | informational: the CP4 decision on #2638 |
| CP4 | the December cycle so far, per product | informational: the closing note on #2633 |

The owner answers each reading through a board question; the manager records the numbers with `decide`.
A failed gate goes to the advisor (lead tier) with the numbers; the plan is not changed by the manager.

## 4. Owner questions

Answered on 2026-12-02 (recorded with `decide --by owner`, closed):

- **Q1** production sampling rate: 0.2 (the lead had recommended 0.1).
- **Q2** Workers AI: filed as #2638 and added (section 2.4).

Asked later by the manager, text fixed in `runbook.md`, each with default none:

- **Q3** (S2): accept the ADR, accept with named changes, or reject.
- **Q4** (S6): approve the epic merge into `dev`.
- **Q5, Q6, Q7** (O2, O5, O6): the numbers read.
- **Q8** (only if O2's R7 projection exceeds 25 GB): keep 0.2, lower the rate, or invocation logs off with a compact line.
Answered by the owner on 2026-12-02 (evening): Q3 approve ADR 0150; D1 30%; D2 per-path cache only for manifests of at least 256 KiB; Q3' option A. The owner also asked for the work to be done today and doubled the budget (Agents today 60, Advisor consults 10). Their texts as asked:

- **Q3** (one batch with D1, D2 and Q3'): "Approve ADR 0150 (a per-path answer cache first; the path index built only if the D1 gate passes) as written? It merges as proposed and becomes accepted when the pull request that builds it merges to dev." Options: Approve (Recommended) / Approve with the changes I name / Reject and keep the scan.
- **D1**: "Build the path index only if production shows the scan carries enough CPU: over the full UTC day 2026-12-03 on data.nemar.org, (sum of 302 CPU minus 6 ms times the 302 count) is at least this share of all data.nemar.org CPU, and 302 medians rise with manifest size (step O7 reads it on 2026-12-04)?" Options: 30% (Recommended) / 20% / No gate: build the index regardless.
- **D2**: "Ship the per-path answer cache (S2C)?" Options: Keep it under the pre-registered rule (73.9% repeats), only for manifests of at least 256 KiB (Recommended) / Keep it as written, for every manifest / Gate it on the same production query as the index.
- **Q3'** (asked with Q3, 2026-12-02; changes an owner-approved gate): #2635's acceptance (CPU median under 5 ms, P90 under 20 ms) assumed the scan dominated every request; S2 measured it at 1 to 5 ms of the dominant traffic's ~17 ms. Options: (A, Recommended) #2635 passes when billed CPU ms per request is at most 50% of the post-S1 baseline (O2) and P99 at most 30% of the post-S1 baseline P99, at comparable traffic, with median and P90 reported; the ~15 ms floor becomes its own issue from S2A's evidence. (B) Keep the 5 ms median; #2635 then stays open until a fix for the floor lands, outside this epic. (C) Hold the index epic until S2A and the owner's per-dataset reading show the scan's share of billed CPU, then decide.

## 5. Budget and capacity

Slots: `claude-worker` up to 2 at once (the quick-wins loop runs up to 6 on the same machine), `claude-opus` 1 for lead steps.
Per dispatched step: 1 implementer, 1 or 2 reviewers, 1 delta reviewer when round 1 was substantial, about 1 fix dispatch: 4 to 5 agents, each spending the daily budget.
Thirteen dispatched steps (S1R, S1, S1E, S4, S8, S2, L1, S2C, S3, S5, S6, S7, L2), about 55 agents in all, over about six working days.
Day 1 alone (S1R, S1, S1E, S4, S8 and their reviews) needs about 22 agents.
**Proposed to the owner, not yet approved:** Agents today 30 (the board still holds 20 until the owner approves), Advisor consults 5 (the board holds 4).
Critical path: S4 (4h) to S2 (1 day) to Q3 to L1 to S3 (1 day) to S5 (1 day) to S6 (full CI, about 80 minutes, plus Q4) to S7 to O4 to O5 (read on the third day): about seven working days if the owner answers within a day.

## 6. Collisions, checkpoints and risks

`queue.md` (collisions with this plan's own steps and with the quick-wins loop), `checkpoints.md`, `risks.md`.

## 7. Pack review

Run on 2026-12-02: a design review (lead tier, verdict "approve after changes") and an executability review (worker tier, verdict "runnable after fixes").
`manager_board.py card` passes on every card and `check` on the board after the changes below.

### Pack review dispositions

Design review:

| # | Finding | Disposition |
| --- | --- | --- |
| D1 | The invocation log dominates bytes; the saving is mostly sampling; consider `invocation_logs=false` plus a compact line | Accepted and applied: section 2.1 says so, records the alternative as considered, and Q8 offers it if R7's projection is bad. |
| D2 | Headroom rests on R7 (1.5 vs 4.3 KB); add a paired reading and a trigger to revisit the rate | Accepted and applied: O2 pairs GB with requests per day; the manager projects a 53.5M-request day and asks Q8 above 25 GB (runbook, card O2, risk R7). |
| D3 | AE points are sampled per index; index on dataset id; exclude or cap maintenance 503s; build the per-isolate per-minute cap with a suppressed count now | Accepted and applied in the new step S1E: index dataset id (else host and status), `SUM(_sample_interval)`, maintenance tagged and capped, 120 points a minute per isolate with the suppressed count in `doubles[1]`. |
| D4 | Bounded reason enum; wrap scheduled, queue and email handlers | Accepted and applied in S1E: an enum carried by an internal header the middleware strips, and three handler wrappers. |
| D5 | S2 should depend on S4 (requests per path, retry share) | Accepted and applied: S2 depends on S4; S4 measures the repeat share, retry share and traffic-weighted datasets. |
| D6 | A per-path Cache API answer cache could ship early; add a build marker; check the subrequest limit behind the 600 cap | Accepted in part: step S2C, kept or dropped at L1 by a pre-registered rule (at least 30% repeats within 60 seconds); build marker in S3; S2 receipts include the subrequest limit. Not shipped with S1/S1R: those must not wait (R0), and S2C needs S4's numbers and the ADR. |
| D7 | Invariants (a) to (f) | Accepted and applied: I11 to I16; (f), the traffic-weighted ascending share, is an S2 receipt over S4's top 30 datasets. |
| D8 | Gates: S7 on index share and reads, not wall time; O5 on billed CPU per request; S2 measures the memo-hit floor; WAF skew | Accepted and applied: S7 and S5 (`index;desc="reads=N"`), O5 primary gate under 15 ms billed per request with the issue's median and P90 still required to close #2635, S2 receipt, O5 note. |
| D9 | List other Workers still logging at rate 1 at CP4; Workers AI via `nemar_llm_metrics` | Accepted and applied: CP4 item; S8 and O6. |
| D10 | Ship the per-path cache with S1/S1R | Rejected as stated: S1R must reach the very next release with nothing to wait on (R0); S2C ships in the release after, if kept. |

Executability review:

| # | Finding | Disposition |
| --- | --- | --- |
| E1 | L1 and L2 `git status` gates race with the manager's board edits in the shared worktree | Accepted and applied: status scoped to cards, notes, queue and risks; leads stage paths by name; the manager commits before dispatching a lead and runs no git there while L1 or L2 is active. |
| E2 | S6 `worktree add -b` fails because L1 created the epic worktree | Accepted and applied: S6 uses the existing worktree; L1 creates no phase branches; the manager creates phase branches at dispatch. |
| E3 | O2 and O5 have no date mechanics; no O0 handler | Accepted and applied: runbook "Releases and read dates" (deploy date plus 3 days, 06:00 UTC); O0 handler (done now). |
| E4 | Dropped dependencies never satisfy | Accepted and applied: runbook "A step is dropped" rewrites dependents' Depends. |
| E5 | S2 hard-codes 0150 | Accepted and applied: S2 finds its ADR with the added-file diff; S2C, S3, S5 and O4 take the number from L1. |
| E6 | "Findings the lead accepts" is not mechanical | Accepted and applied: every advisor finding but `note` goes to the S2 worker; contested ones are listed in Q3. |
| E7 | S6 merge strategy; plan and runbook disagree on "accept with changes" | Accepted and applied: `--merge` for S6; both documents allow merge after the named changes. |
| E8 | The stop check is not literal | Accepted and applied: `grep -q '^### Pack review dispositions'` in the runbook's first tick. |
| E9 | Spend per reviewer and fix dispatch; 20 a day runs out on day 1 | Accepted: the runbook spends for every agent; 30 a day and 5 advisors are proposed to the owner (section 5), not applied. |
| E10 | Review comments and reruns are not in the authorized list | Accepted and applied: section 0. |
| E11 | S7's version check can never match; no dataset listing command | Accepted and applied: compare with the first bump after S6's merge (or a later `-devN`); `?format=json` catalog listing. |
| E12 | Nits: `ls -A` on a missing directory, a mid-run report, `$HOME/.cache` against `.tmp-cfcost/`, a literal no-token check, commit message length, the other loop's merges against Auto Bump Dev | Accepted and applied: `test ! -e`, "stop and end your run", `.tmp-cfcost/` in S4's worktree, a credential grep for S4, S7, S8, messages under 50 characters, and a check that Auto Bump Dev's last run is `completed` before any merge into `dev`. |

Owner messages folded in at the same time: Q1 = 0.2, Q2 = #2638, O0 done; S1R moved first, S1 split into S1 and S1E, O1 depends only on S1R.
