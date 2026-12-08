# 0.10.73 close-out: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-07T14:12-08:00 | D1 question: staging keeps honoring S3_ENDPOINT_URL (testS3EndpointOverride counts staging as non-production by design; staging holds no such secret, lead read 2026-12-07); D1's goal reads 'no production environment' | lead |  |
| 2026-12-07T14:29-08:00 | T1 questions: quarantine cell 'fixed (#2821)' accepted; whether heartbeat-check-workerd stays off the helper is T3's call (allowlist reason required) | lead |  |
| 2026-12-07T15:17-08:00 | D5 ruling: lazy build in the route, key <id>/version/<tag>-files.json.gz, source-etag freshness, 300 s signed 302 no-store, scrub discoverTags must accept the file; card revised (research/d5-advisor-ruling.md) | lead |  |
| 2026-12-07T15:35-08:00 | D3: server-errors.ts and ADR 0151 amendment accepted (reason vocabulary); s3-manifest-unavailable gets its own response cap like d1; the API-host manifest route answers 503 on a credentials failure in this PR | lead |  |
| 2026-12-07T15:37-08:00 | D3 r1 Critical accepted: the Worker lacks s3:ListBucket, so a missing key answers 403; a 403 that survives the signed retry stays absent (404) in this PR; only 5xx, network errors and a throwing fallback become unavailable (503). Supersedes the earlier ruling that the API-host manifest route answers 503 on a credentials 403. A 403 can mean unavailable only after the owner grants the Worker list on <id>/version/ (ADR 0141): owner question. | lead |  |
| 2026-12-07T15:42-08:00 | T2: no repo-level MeSH replacement test needed (the helper's own test covers replacement); harness any-probe-failure replacement pending the review's judgment | lead |  |
| 2026-12-07T15:48-08:00 | T2: harness any-probe-failure replacement kept (code reviewer: probe runs after the verdict, reset wipes the bucket, lasting failures still throw) | lead |  |
| 2026-12-07T15:51-08:00 | D3: manifest cap of 10 points per isolate per minute accepted | lead |  |
| 2026-12-07T16:22-08:00 | M1: an absent manifest (404, or 403 after signed retry) is a stable answer and takes the edge policy; pipeline-degraded is no-store like page-bundle complete=false; the 300 s private-switch window is ADR 0066's, accepted | lead |  |
| 2026-12-07T17:00-08:00 | T3: E1 merged on dev (a360a9f04) satisfies its dependency; the epic takes dev at GATE | lead |  |
| 2026-12-07T17:10-08:00 | D5 r1: accept conditional-GET freshness and route path; HEAD build not adopted; build runs under waitUntil with a join deadline; PUT 5xx=503 full-list-store-failed, 4xx=500 full-list-store-refused; unordered/bad=500 full-list-refused | lead |  |
| 2026-12-07T18:15-08:00 | GATE: #520 Fixes stands (narrowed to the cache header in its 2026-12-07 comment); #2839 becomes Refs and closes by hand when docs#173 merges; all Fixes close by hand at release (dev is not default) | lead |  |
| 2026-12-07T19:54-08:00 | Merge #2992 into dev with a merge commit | owner |  |
| 2026-12-07T20:49-08:00 | Prepare the 0.10.73 release now (main...dev review, release PR, ordered owner steps) | owner |  |
| 2026-12-07T20:50-08:00 | Q1 moot: read-only IAM check 2026-12-07 shows nemar-worker-prod already has s3:ListBucket on arn:aws:s3:::nemar (inline BucketLevel; simulate-principal-policy allowed; bucket policy has no Deny); no IAM change. Records claiming the Worker lacks ListBucket are wrong | lead |  |
| 2026-12-07T21:19-08:00 | Owner 2026-12-07: development dispatches go to Codex (Claude quota short); records fix and shard rebalance go straight to dev, then release PR and seam review | owner |  |

## Log

| Time | Event |
|---|---|
| 2026-12-07T14:05-08:00 | W start: D1, P1, T1 dispatched; E1 waits for a slot; plan pack f26e1b6c6 |
| 2026-12-07T14:10-08:00 | P1 #2978 verified (head ff7e79a6d, scope 2 files, gate 11 passed rerun by manager); ruff red is pre-existing, filed; review panel code+errors, tests started |
| 2026-12-07T14:12-08:00 | D1 #2979 verified (head 8129329cf, 6 files in scope, 149+27 tests rerun by manager); found a test reading the real prod bucket, now rerouted; review panel started |
| 2026-12-07T14:15-08:00 | E1 #2772 verified (head 4a8f887ff, base dev, 162 tests rerun by manager); review panel started. D1 r1 code: 1 Critical (neurobagel harness tests hit real AWS after the fence), waiting on tests lens |
| 2026-12-07T14:16-08:00 | P1 r1: 0 crit/imp, 4 suggestions sent back; D1 r1: 1 Critical (neurobagel-hooks real AWS) + 1 suggestion sent back; E1 r1 code: 4 suggestions, tests lens pending |
| 2026-12-07T14:20-08:00 | E1 r1 fixes verified (head 3e9eefb3c, scope ok); waiting on CI |
| 2026-12-07T14:24-08:00 | D1 r1 fixes at 97cf92c88 verified (188/0 under the network guard, rerun by manager); out-of-scope B14 anchor accepted (gate needed it); r2 delta review started |
| 2026-12-07T14:25-08:00 | D1 r2 delta: 0 crit/imp, 1 suggestion (assert reroute log in 3 more hooks tests) sent; no r3; manager verifies then merges |
| 2026-12-07T14:26-08:00 | D1 final 39f768a52 verified (hooks 39/0 under guard); waiting on CI |
| 2026-12-07T14:29-08:00 | T1 #2981 verified (head fd2acf930, typecheck rerun clean, 4 suites 59/0 rerun by manager); review panel tests+code started |
| 2026-12-07T14:30-08:00 | P1 final 13804087c verified (22 passed rerun by manager); waiting on CI |
| 2026-12-07T14:31-08:00 | T1 r1: 0 crit, 2 Important (dead-instance beforeAll in pipeline-stamps; hand-copied D1 start in 11 files), 4 suggestions; sent back |
| 2026-12-07T14:35-08:00 | E1 #2772 merged into dev a360a9f04 (22 pass, 6 skipping on 3e9eefb3c); #1280 closed |
| 2026-12-07T14:38-08:00 | D1 CI red (diff): new pure test missing from test/unit-pure-timings.json; sent back (fix attempt 1 of 2) |
| 2026-12-07T14:41-08:00 | P1 #2978 merged into epic 7cc1424ab (13 pass, 10 skipping on 13804087c); #2925 closes when the release reaches main |
| 2026-12-07T14:50-08:00 | D1 #2979 merged into epic 3173a2dc7 (22 pass, 6 skipping on 74e319a80) |
| 2026-12-07T14:50-08:00 | D2 dispatched on epic 3173a2dc7 |
| 2026-12-07T14:53-08:00 | T1 r1 fixes at 00f9050cd verified (typecheck clean, 5 suites 156/0 rerun by manager); r2 delta review started |
| 2026-12-07T14:54-08:00 | T1 r2 delta: 0 crit/imp, 2 suggestions (guard subclass shape; MiniflareD1 declared 3 times) sent; no r3 |
| 2026-12-07T14:55-08:00 | D2 #2982 verified (head 6ebbec32c, 3 files in scope, 6/0 under guard rerun by manager); review panel started |
| 2026-12-07T14:58-08:00 | D2 r1: tests clean; code 0 crit/imp, 2 suggestions (encoded id drops mount; staging case) sent |
| 2026-12-07T14:59-08:00 | T1 final 447f878d1 reported; manager rerun + CI watch in background |
| 2026-12-07T15:01-08:00 | D2 final 0e6058557 reported; manager rerun + CI watch in background |
| 2026-12-07T15:09-08:00 | tick 15:09: T1 and D2 CI pending (watchers running); D5 advisor consult started in idle time |
| 2026-12-07T15:11-08:00 | T1 #2981 merged into epic (22 pass, 6 skipping on 447f878d1) |
| 2026-12-07T15:11-08:00 | T2 dispatched on epic 4801df4e7 with T1's review lessons |
| 2026-12-07T15:14-08:00 | D2 CI: integration-dev shard 3/6 failed on DataCite lookup timeouts (external, not the diff); one rerun of failed jobs started |
| 2026-12-07T15:23-08:00 | D2 #2982 merged into epic (rerun green: 22 pass, 6 skipping; first run failed on external DataCite timeouts in resolveDoi) |
| 2026-12-07T15:23-08:00 | D3 dispatched on epic 1f437f960 |
| 2026-12-07T15:35-08:00 | D3 #2983 verified (head a667b8141, 69/0 under guard rerun by manager); panel started |
| 2026-12-07T15:37-08:00 | D3 r1 code: 1 Critical (403 is ambiguous without ListBucket), 2 Important, 2 suggestions; waiting on tests lens |
| 2026-12-07T15:38-08:00 | D3 r1 tests: 0 crit, 2 Important (second read untested; signed-fallback-failed untested), 1 suggestion; combined round sent with the 403 ruling |
| 2026-12-07T15:41-08:00 | tick 15:41: T2 opened #2984 (report pending); D3 in round-1 fixes; nothing dispatchable (D4, M1 wait on D3; T3 on T2) |
| 2026-12-07T15:42-08:00 | T2 #2984 verified (head 28d1c1b1e, typecheck clean, 4 files 94/0 under guard rerun by manager); panel started |
| 2026-12-07T15:48-08:00 | T2 r1: tests clean; code 1 Important (reset hooks under bun's 5 s default vs 18 s recovery budget) + 2 suggestions; sent back |
| 2026-12-07T15:51-08:00 | D3 r1 fixes at b1b52d3ae verified (226/0 under guard rerun by manager); r2 delta review started |
| 2026-12-07T15:54-08:00 | D3 r2 delta: 0 crit/imp, 1 suggestion (use nextTestDatasetId for two neurobagel tests) sent; no r3 |
| 2026-12-07T15:55-08:00 | D3 final 02afd155a reported; CI watch in background |
| 2026-12-07T16:00-08:00 | T2 r1 fixes at 85aac10b5 (Important + 2 suggestions); same-defect compute resets folded into T2 by the lead (no follow-up) |
| 2026-12-07T16:08-08:00 | T2 round 2 pushed 222a7bedc: COMPUTE_RESET_BUDGET_MS on in-test resets across six compute files; CI watch b82uslceb |
| 2026-12-07T16:10-08:00 | D3 #2983 merged 4495e864d into epic on 22 green checks |
| 2026-12-07T16:11-08:00 | Dispatched D4 (Opus medium) and M1 (Haiku max) from epic 4495e864d; both edit data.ts in separate regions |
| 2026-12-07T16:12-08:00 | Tick 16:12: D4, M1 working; T2 CI 9 pass 11 pending on 222a7bedc |
| 2026-12-07T16:16-08:00 | D4 #2985 75abb6659 verified (scope +timings row, 14 pass, revert 13 fail); review panel code+errors, tests+comments started |
| 2026-12-07T16:21-08:00 | D4 r1: 0 Critical, 0 Important, 10 suggestions (7 fix items after merging duplicates) sent back; Range preflight filed as #2987 (index.ts, out of scope) |
| 2026-12-07T16:22-08:00 | T2 #2984 merged 0a009300e on 22 green; M1 #2986 1a4fa5657 verified (42 pass); review panel started |
| 2026-12-07T16:23-08:00 | Dispatched T3 (Haiku max) from epic 0a009300e; M1 review started (single reviewer, four lenses) |
| 2026-12-07T16:24-08:00 | D4 r1 fixes bd7c00477 verified (17 pass); CI watch |
| 2026-12-07T16:25-08:00 | M1 r1: 0 Critical, 2 Important (shared constant with page-bundle, CHANGELOG public-contract line), 2 suggestions; sent back, scope widened to pageBundleHandler header + CHANGELOG |
| 2026-12-07T16:32-08:00 | M1 r1 fixes 846a5d4c3 verified (shared EDGE_CACHE_POLICY, CHANGELOG line); CI watch |
| 2026-12-07T16:36-08:00 | D4 #2985 merged on 22 green |
| 2026-12-07T16:37-08:00 | Dispatched D5 (Opus high) from epic 882da3fdd |
| 2026-12-07T16:43-08:00 | Tick 16:43: M1 CI 19 pass 1 pending; T3 committing batches (3 commits); D5 started |
| 2026-12-07T16:46-08:00 | M1 #2986 merged on 21 green |
| 2026-12-07T17:00-08:00 | T3 #2988 075b82463 verified (33 files, oidc batch 62 pass in 2.9 s locally); review panel started |
| 2026-12-07T17:06-08:00 | T3 r1: 0 Critical, 2 Important (start budget for bundling starts, vacuous guard test) + suggestions sent back; D5 #2989 1e267159e verified (12 pass, peak 38-50 MB < 64), panel of two started |
| 2026-12-07T17:08-08:00 | D5: prod IAM read (nemar-worker-prod-inline): PutObject on arn:aws:s3:::nemar/* covers <id>/version/<tag>-files.json.gz; no owner grant needed |
| 2026-12-07T17:10-08:00 | D5 r1: 0 Critical, 5 Important (hung shared build, PUT failure class, named reasons, CLI fallback tests, CLI streaming), 10 suggestions; sent back; r2 delta review planned (concurrency) |
| 2026-12-07T17:14-08:00 | Tick 17:14: T3 and D5 committing r1 fixes; O3 still not run |
| 2026-12-07T17:28-08:00 | D5 r1 fixes b878dd4dd verified (18 pass); workerd abort check shows waitUntil keeps the shared build alive; CLI RSS ~500 MB unchanged (parse-dominated, accepted); r2 delta review started |
| 2026-12-07T17:31-08:00 | D5 r2: 0 Critical/Important, 3 suggestions sent back (waitUntil test, key check, CLI comment) |
| 2026-12-07T17:43-08:00 | T3 r1 fixes 43fe36ab8 (2,049 pass, slowest keeper start 2.1 s); remaining 26 try/dispose copies filed as #2990 (0.10.74); r2 delta review started |
| 2026-12-07T17:45-08:00 | Tick 17:45: D5 CI 20 pass 5 pending; T3 CI running, r2 review running |
| 2026-12-07T17:47-08:00 | T3 r2: 0 Critical/Important, 2 suggestions sent back |
| 2026-12-07T17:50-08:00 | D5 #2989 merged on 28 green |
| 2026-12-07T17:50-08:00 | Dispatched DOC (Opus medium) against nemarOrg/docs main; epic a09b0daea |
| 2026-12-07T17:57-08:00 | DOC docs#173 6ec408b (build+test green per report); recover --force message filed #2991; review started |
| 2026-12-07T18:03-08:00 | DOC docs#173 green at 2600363; left open to merge with the release |
| 2026-12-07T18:06-08:00 | T3 #2988 merged on 21 green |
| 2026-12-07T18:06-08:00 | Dispatched GATE (Opus high): merge dev, gates, epic-to-dev PR; manager runs the seam review |
| 2026-12-07T18:15-08:00 | GATE #2992 b687d8f59 open (dev merged clean, 975 targeted tests pass); seam review started |
| 2026-12-07T18:16-08:00 | Tick 18:16: #2992 CI 8 pass 44 pending; seam review running |
| 2026-12-07T18:22-08:00 | GATE seam r1: 0 Critical, 1 Important (ADR 0151 reasons), 5 suggestions (new ADR for the stored list, 0072/0153 amendments, CHANGELOG wording, CLI 503 message, PR body); sent to GATE worker |
| 2026-12-07T18:33-08:00 | GATE seam fixes at 91448f1ec (ADR tests pass); full CI watch btyl0ui34; lead merges to dev on green |
| 2026-12-07T18:47-08:00 | Tick: #2992 full CI running at 91448f1ec |
| 2026-12-07T18:49-08:00 | #2992 CI: 56 pass, unit-pure shard 1/6 failed at compute-derivatives.test.ts:3788 (errored=1 in the 1,500-file storing tick; the stand-in-drop flake class of #2898); one rerun started |
| 2026-12-07T19:01-08:00 | #2992 green at 91448f1ec after one rerun of unit-pure shard 1/6 (58 pass); epic->dev waits for the owner's approval (.rules/git.md) |
| 2026-12-07T19:54-08:00 | #2992 merged into dev as 27b1323b2; every 0.10.73 step done |
| 2026-12-07T20:53-08:00 | Tick 20:53: records-fix worker and two release reviewers running (#2993 filed) |
| 2026-12-07T21:00-08:00 | Release ops review: blocker = website claim page (website#652) only on staging; docs#172 already merged (owner go, earlier); CI deploy-tag signing not set up (manual sign step). ADR 0170 check run read-only on prod D1: 2 accounts verified without ORCID login; only id 55 is attested (by user 2, 2026-12-03, before the owner's 12-07 approval); id 19 unattested, not a claim candidate (rows_read 240) |
| 2026-12-07T21:00-08:00 | Release seam review: ready-with-fixes, 0 Critical; CHANGELOG heading, one release deploy note (image repin, signing, website first), 0187 gap, #2937 bullet sent to #2994; docs#170 and #173 merge in the window; website release first |
| 2026-12-07T21:19-08:00 | #2994 merged into dev c0ae2b92a; shard rebalance dispatched to Codex gpt-6.2-sol medium (local commits, manager pushes to dev) |
| 2026-12-07T21:24-08:00 | Tick 21:24: Codex shard worker editing test.yml and unit-pure-timings.json; owner asked about #2902 (compute derivative store pass, unreviewed, conflicting, no milestone); recommended 0.10.74 |
| 2026-12-07T21:26-08:00 | Shard balance fc3f40222 (Codex gpt-6.2-sol, projected spread 2:50 -> 0:51) pushed to dev; #2902 moved to 0.10.74 with a needs-decision comment; release PR #2995 opened; final seam review running |
| 2026-12-07T21:30-08:00 | Release #2995 seam review: ready with fixes, 0 Critical/Important; image wording fixed on dev abb91e233; body gained staging repin, CLI update, #2911 stays open; s3.ts log string left for #2993; full CI rerunning on the new head |
| 2026-12-07T21:44-08:00 | Release #2995 green at 899d90461 (run 47994814790: all 17 shards passed; unit-pure 7:30-9:35 after fc3f40222); integration-dev imbalance (12:20 vs 2:49) filed #2996 for 0.10.74; release waits on the owner: website first, then merge |
| 2026-12-07T21:54-08:00 | 0.10.73 in production: /health 0.10.73, npm 0.10.73, tag v0.10.73; website 0.2.50 live (#653, claim page 200); docs#173 and docs#170 merged; closed #2977 #2925 #2859 #2401 #1987 #1785 #1507 #1506 #520 #2839; #2911 to 0.10.80; #2812 re-enrich running (owner go, nm000417 verified on DataCite); owner left: COMPUTE_RUNTIME_IMAGE repin, deploy/v0.10.73 signing, notice |
| 2026-12-07T22:44-08:00 | #2812 done: 50 re-enriched, 18 DOI refreshed, 32 without a DOI, 0 failures; milestone 0.10.73 closed (43 closed, 0 open); website#635 merged to staging; docs#174 waits for website 0.2.51 |
| 2026-12-07T23:01-08:00 | Owner repinned COMPUTE_RUNTIME_IMAGE and pushed deploy/v0.10.73; hallu-zarr.sh --verify-deploy: next run deploys deploy/v0.10.73 da8bb1b27 (signers 1) |
