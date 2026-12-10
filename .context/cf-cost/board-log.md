# nemar-api Cloudflare cost (#2633): log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-02T14:38-08:00 | Logger lines removed everywhere (not per environment); 5xx recorded unsampled in a new AE dataset nemar_api_errors, not nemar_access_metrics, to keep that layout untouched | lead |  |
| 2026-12-02T14:38-08:00 | S1 and S1R go to dev as standalone PRs, not through the epic; release path is the next ordinary release (no hotfix path exists without a hand version bump); O0 offers the dashboard rate meanwhile | lead |  |
| 2026-12-02T14:38-08:00 | #2635 runs as an epic on feature/issue-2635-epic-path-index (name must match test.yml's feature/issue-*-epic-* for PR CI); ADR first (S2), then L1 opens the epic | lead |  |
| 2026-12-02T14:38-08:00 | Recommended index design: lazily built ETag-keyed contiguous shards in the Workers Cache API, file answers only, scan fallback; S2 measures and accepts or overturns | lead |  |
| 2026-12-02T14:49-08:00 | Production head sampling rate 0.2 (owner chose 0.2 over the 0.1 recommendation) | owner |  |
| 2026-12-02T14:49-08:00 | Workers AI is in scope as #2638: a read-only attribution step (S8, nemar_llm_metrics and call sites), the owner's reading (O6), then a decision at CP4 | owner |  |
| 2026-12-02T14:50-08:00 | O0 done 2026-12-02: production nemar-api Logs sampling set to 20% in the dashboard (Settings > Observability > Sampling), verified persisted; api and data hosts answer 200. The next production deploy without S1R resets it to 100% | owner |  |
| 2026-12-02T15:06-08:00 | Owner approved the plan pack (PR 2637 at its current head) and the budget: Agents today 30, Advisor consults 5 | owner |  |
| 2026-12-02T15:11-08:00 | S1 scope widened to backend/test/helpers/compute-routes-app.ts (drop accessLog option) and compute-webhook.test.ts logs test (keep the secret check, require at least one captured line); Biome gate in every card must run from the repository root (from backend/ it checks 0 files) | lead |  |
| 2026-12-02T15:28-08:00 | S1 review round 1 (PR #2640): accept A (mail-unsubscribe logs test control via maintenance refusal), B (ADR 0118 amendment 2026-12-02), C (delete the private-site logger test, reword two comments), D (mail-links comment); reject E (dated analysis docs; the ADR amendment is the verdict). Scope widened in cards/S1.md | lead |  |
| 2026-12-02T15:30-08:00 | S1R on dev: a release is now safe for the sampling rate | manager |  |
| 2026-12-02T15:39-08:00 | S1 review round 2 (PR #2640): accept the mail.ts comment fix in this PR (comment only; it names redactSecretPaths and its two callers); scope widened in cards/S1.md | lead |  |
| 2026-12-02T15:41-08:00 | S4 stop condition: signed S3 HEAD 403 -> 503 on nm000254 (63/101 probes), on003825, on004587, on006923, on005810; objects exist (anonymous HEAD 200); production main 9db9fdda (0.10.67) lacks 0319bf5b; owner notified; L2 decides the issue | manager |  |
| 2026-12-02T15:44-08:00 | Q9: owner chose to file S4's 503 issue now; filed #2656. L2 still decides O3 (bulk client) after S2 | owner |  |
| 2026-12-02T15:57-08:00 | Q7: manager reads the Workers AI dashboard in Chrome (read-only); Q10: sending search and dataset text (incl. private) to Workers AI accepted | owner |  |
| 2026-12-02T15:58-08:00 | O6 read 1 (manager, Chrome, per Q7): 30 d reranker 1.29M neurons / 4.57B tokens, embeddings 5.72k; 24 h reranker 24.67k neurons / 87.3M tokens; reranker 99.6%, ~$4.90/month at the current rate (computed); posted on 2638 | manager |  |
| 2026-12-02T16:04-08:00 | S2 stop ruled: resume with a tail-only expected effect (scan 1-5 ms of ~17 ms on nm000229; tail still scan-bound); S2C stays kept (73.9%); new S2A attributes the ~15 ms floor locally; L1 waits for S2A and Q3'; Q3' (owner) proposes #2635's acceptance as billed CPU/request <= 50% and P99 <= 30% of the post-S1 baseline (O2 now reads it) | lead |  |
| 2026-12-02T16:37-08:00 | Owner query (manager, Chrome, per owner OK): 24 h data.nemar.org avg 76.87 / median 24 / p90 212 ms CPU, sum 73.0M ms; nm00* 64%, on00* 36% (avg 120, p90 341); nm000229 1% (median 6, avg 16.5). Billed CPU is the tail across many datasets; supports the index and per-path cache; recorded in evidence/S2A | manager |  |
| 2026-12-02T16:39-08:00 | S1E review round 1 (PR #2668): in this PR A (export-line test), B (zarr and mcp onError reasons), C (annex-get-status), D (RESIDUALS), E (per-kind caps 120/5/20), F (privacy note, ray 64 and method 16 caps); filed: in-handler queue failure recording (email-outbox.ts) | lead |  |
| 2026-12-02T16:48-08:00 | Advisor A3: .context/decisions/README.md wins over card S2: ADR 0150 merges proposed after Q3 and is accepted by the PR that completes it (S6, or S2C if the D1 gate fails). A1: D1 gate read by new owner step O7 on 2026-12-04; L1 waits for it. A4: S2C 256 KiB manifest floor if D2 says so. Q3, D1, D2, Q3' asked as one batch | lead |  |
| 2026-12-02T16:52-08:00 | Owner answers 2026-12-02T16:52: Q3 approve ADR 0150 (merges proposed; accepted when the building PR merges); D1 index gate 30% over the full UTC day 2026-12-03; D2 per-path cache only for manifests >=256 KiB; Q3' option A (#2635 passes at billed CPU/request <=50% and P99 <=30% of the post-S1 baseline; the ~15 ms floor gets its own issue) | owner |  |
| 2026-12-02T16:54-08:00 | Owner doubled the budget to get the work done today: Agents today 60, Advisor consults 10 | owner |  |
| 2026-12-02T16:57-08:00 | Re-plan for today (owner: done today): L1 split; L1a fits S2C to ADR 0150 now; S2C depends on S2 and L1a only; L1 (epic, S3, S5, O4) stays behind O7 and D1; L1a and L2 retiered to worker-hard (same Opus xhigh) to run in claude-worker; new S9 (#2656 diagnostics) after S1E; O5 gate per Q3' A; floor issue authorized | lead |  |
| 2026-12-02T16:59-08:00 | Owner raised claude-worker to 3 slots for 2026-12-02 | owner |  |
| 2026-12-02T17:06-08:00 | L2 patch notes: S9 logs head-cache and diagnostic GET status; new S10 (signed S3 requests with cache no-store) runs independently and ships with S9; O2 adds S4 queries 1-2 for R13; one hypothesis comment on #2656 authorized | lead |  |
| 2026-12-02T17:08-08:00 | L1a patch notes: S2C may merge today; if D1 fails after it merged, conditional S11 (docs PR) accepts ADR 0150 with O7's reading; S2C and S9 share fileOrIndexHandler (second to merge takes origin/dev); S5 layer order per ADR 0150 (memo, index, per-path cache, scan); L1 no longer touches S2C | lead |  |
| 2026-12-02T17:21-08:00 | S10 review round 1 (PR #2678): widen to lockObjectKeys and headArchiveKey (same no-store path; lockObjectKeys reads x-amz-version-id, so a cached HEAD is wrong regardless of #2656); pinned by test and a grep for plain fetch(signed) | lead |  |
| 2026-12-02T17:30-08:00 | S10 gate narrowed: only fetchS3Object, lockObjectKeys and headArchiveKey must use the no-store helper; other signed calls in s3.ts (PUT, POST, list, bucket, .json) stay, since a PUT would store the added Cache-Control | lead |  |
| 2026-12-02T19:23-08:00 | Owner (2026-12-02 ~18:40 PST): cut the release now with a seam review (pr-review-toolkit) and finish the remaining jobs in this session | owner |  |
| 2026-12-02T20:41-08:00 | Owner: D1 index gate reads the full UTC day 2026-12-02 (pre-release; 20% sampling only in its last hour) now, instead of 2026-12-03, because the release changes the measured CPU | owner |  |
| 2026-12-02T21:56-08:00 | Owner: Agents today raised to 100; push must not require the aws CLI: read the bucket annex-uuid marker natively (signed HTTPS), reducing user burden | owner |  |
| 2026-12-03T00:19-08:00 | D1 gate failed (25.9% vs 30%, notes/CP1.md): no path index; S3, S5, S6, S7, O4 dropped; S11 dispatched to accept ADR 0150 | lead |  |
| 2026-12-03T00:42-08:00 | O5 no longer waits on O4 (dropped with the index): O5 reads the full UTC day 2026-12-04, the first full day after 0.10.68's deploy | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-02T14:38-08:00 | board initialized by the lead (plan pack written 2026-12-02); pack review pending before the first tick |
| 2026-12-02T14:57-08:00 | pack review dispositions applied (design D1-D10, executability E1-E12); S1 split into S1 and S1E; S2C, S8, O6 added; S1R first; budget 30/day and 5 advisors proposed, not applied |
| 2026-12-02T15:07-08:00 | tick 1: reconcile clean (no PRs, no active steps); pack-review check passes; B11/B12 outline; dispatched S1R and S1 to claude-worker (Sonnet xhigh); S4, S8 wait for a worker slot; R0 notice sent to owner |
| 2026-12-02T15:11-08:00 | S1R reported PR 2639 (head e0c61ec9): verified head/base, scope, gate 5 pass, revert check; review r1 panel code+tests dispatched. S1 stopped on stop condition (logger used by out-of-scope test helper and compute-webhook test); escalated to lead for a Scope ruling |
| 2026-12-02T15:11-08:00 | Lead ruled on S1 (253bdf4f): Scope widened to compute-routes-app helper and compute-webhook logs test; Biome gate fixed in 8 cards; S1 worker resumed with the amended card |
| 2026-12-02T15:15-08:00 | PR 2639 r1: code lens 1 important + 3 suggestions, tests lens 1 suggestion (same as code #2); accepted 1,2,3, rejected 4 (AGENTS.md out of card scope; test+comment pin the rate); fix round sent to impl-S1R |
| 2026-12-02T15:19-08:00 | S1 reported PR 2640 (head d0882cd0): verified head/base, scope (widened card), gates (access-log 8 pass, reject grep empty); r1 panel code+tests dispatched |
| 2026-12-02T15:27-08:00 | PR 2640 r1: code ready-with-fixes (7), tests not-ready (mail-unsubscribe logs test fails on head, out of scope); out-of-scope items A-E escalated to lead for a scope ruling; in-scope fixes held to send with the ruling |
| 2026-12-02T15:29-08:00 | Lead ruled S1 r1 (754a8eb2, e1206847): A-D in PR with scope widened, E rejected; r1 fix round sent to impl-S1 with 3 in-scope fixes |
| 2026-12-02T15:30-08:00 | merged PR 2639 (S1R) as b76e2ac8 after r1 and 21/21 checks; O1 moved to owner |
| 2026-12-02T15:30-08:00 | dispatched S4 (read-only) to claude-worker as Opus xhigh; S1R notification sent to owner |
| 2026-12-02T15:35-08:00 | S1 r1 fixes at 733468cf verified (64 pass in access-log + mail-unsubscribe); r2 delta review dispatched; filed #2651 (redactSecretPaths case-sensitive, pre-existing, out of PR) |
| 2026-12-02T15:38-08:00 | tick 15:38: S1 r2 delta review running, S4 active, O1 with owner, S8 waits for a slot; B11/B12 outline |
| 2026-12-02T15:39-08:00 | S1 r2 delta: ready-with-fixes; lead widened scope to mail.ts comment (82ce72c5); final fix round sent (3 items), no further review |
| 2026-12-02T15:41-08:00 | S4 done: evidence verified (5 sections, no IP, no credential); posted on 2636; repeat share within 60 s 73.9% (feeds S2/S2C); bulk client now ASN 45102 SIN 46% of data requests; L2 and S2 ready |
| 2026-12-02T15:42-08:00 | dispatched S8 (claude-worker, Sonnet xhigh) and S2 (claude-opus, Opus xhigh) per status dispatch plan; L2 waits for the opus slot |
| 2026-12-02T15:44-08:00 | filed #2656 (signed S3 HEAD 403 -> 503) on owner answer Q9 |
| 2026-12-02T15:51-08:00 | S8 reported; evidence gate failed (credential grep matches 'Authorization: Bearer $CF_ANALYTICS_TOKEN' placeholders at lines 85, 95); sent back to impl-S8 in the same round; flag for owner: search text and private datasets' text go to Workers AI |
| 2026-12-02T15:52-08:00 | S8 done: evidence passes gates after one send-back; posted on 2638; O6 to owner; Q7 and Q10 asked |
| 2026-12-02T15:58-08:00 | O6 done by manager (Q7): Workers AI read 1 recorded and posted on 2638 |
| 2026-12-02T16:02-08:00 | S2 stopped on stop condition (measurement contradicts premise): nm000229 scan 1-2 ms in workerd vs 17.3 ms mean CPU; index cuts tail only; bench commit 8cee8a55 local; S2C kept by rule (73.9% >= 30%); escalated to lead |
| 2026-12-02T16:03-08:00 | merged PR 2640 (S1) as b01b696f after 2 review rounds and 20/20 checks; S1E now ready |
| 2026-12-02T16:03-08:00 | dispatched S1E (claude-worker, Opus xhigh); L2 held until the lead's S2 ruling returns (same plan worktree) |
| 2026-12-02T16:05-08:00 | lead ruled S2 (e9f52c74): S2A added (attribution), S2 resumes tail-only, Q3' to ask with Q3; dispatched S2A (claude-worker, Opus xhigh); resumed lead-S2 on claude-opus; L2 waits for the opus slot |
| 2026-12-02T16:11-08:00 | S2 reported PR 2664 (ADR 0150, head 4124fb1a): verified scope and adr-index 11 pass; r1 panel dispatched |
| 2026-12-02T16:22-08:00 | PR 2664 r1: code ready-with-fixes (8 incl. build race, marker, admission, unsupported tail claim, shard I/O receipts), comments ready-with-fixes (3 important + edits); all accepted; fix round sent to lead-S2 |
| 2026-12-02T16:27-08:00 | S1E reported PR 2668 (head 18d5f810): scope ok, server-errors 23 pass; r1 panel dispatched; two lead questions carried into review (c.error fallback, annex-fetch-error mapping) |
| 2026-12-02T16:34-08:00 | S2A done: warm distinct path 4.21 ms, memo hit 2.10 ms, scan 1.19 ms warm; fresh isolate 71.7 ms module eval + 25 ms first request; unexplained 13-15 ms per request locally, consistent with isolate churn; logger 0.3-0.4 ms; limiter 0.4 ms; patch notes: zod copies 29% of module eval, Hono matcher build half of first request, loadVersionRows unused on 302 |
| 2026-12-02T16:38-08:00 | tick 16:37: S1E r1 tests review pending; S2 r1 fixes running; O1 with owner |
| 2026-12-02T16:39-08:00 | PR 2668 r1: code+errors and tests ready-with-fixes; worker-entry-exports test fails (out of scope); out-of-scope/design items A-F to lead; in-scope fixes held for the same round |
| 2026-12-02T16:40-08:00 | lead ruled S1E r1 (d487e01b, 2e3d684c): A-F accepted; filed #2672 (queue per-message recording); r1 fix round sent to impl-S1E |
| 2026-12-02T16:41-08:00 | S2 r1 fixes at a10520ce (12/12 fixed, direction unchanged); r2 delta review and the runbook's advisor design review dispatched in parallel |
| 2026-12-02T16:53-08:00 | Q3/D1/D2/Q3' answered by owner (approve; 30%; >=256 KiB; A); S2 final fix round sent (owner answers + advisor A1-A8 + delta r2 1-8) |
| 2026-12-02T16:53-08:00 | S1E r1 fixes at ef5bacd1 (all gates pass, revert checks ok); r2 delta review dispatched; per-kind handler caps reading checked in review |
| 2026-12-02T16:59-08:00 | S2 final round at 2f55dee8 verified by report (gates rerun); review record posted on 2664; S1E r2 delta: ready once exceptionReason guard fixed; slots claude-worker=3 per owner |
| 2026-12-02T17:00-08:00 | dispatched L1a and L2 (claude-worker, Opus xhigh, edit-only in plan worktree); S1E final fix sent; no manager git in the plan worktree while L1a/L2 are active |
| 2026-12-02T17:02-08:00 | S1E final fix at 57d15cc2 verified (server-errors 39 pass); review record posted on 2668; CI monitored |
| 2026-12-02T17:05-08:00 | L2 done (CP2): O3 dropped; R8/R9 updated, R13 added; 503 hypothesis (zone cache turns cacheable .gz/.jpg HEAD into GET, breaking SigV4) and S9/O2 patch notes sent to the lead |
| 2026-12-02T17:07-08:00 | posted the 503 hypothesis and S9/S10 plan on #2656 (plan section 0 authorizes); dispatched S10 (claude-worker, Opus xhigh) |
| 2026-12-02T17:07-08:00 | L1a done: S2C card fitted to ADR 0150 (2f55dee8), passes card; patch notes (queue.md S2C/S9 overlap, L1 and S5 ordering text, ADR acceptance gap if D1 fails) sent to the lead |
| 2026-12-02T17:09-08:00 | tick 17:09: CI running on 2664 (14 pass, 4 pending) and 2668 (8 pass, 11 pending); S10 active; monitors armed |
| 2026-12-02T17:14-08:00 | S10 reported PR 2678 (head 4adc89c4): scope ok, new test 2 pass; r1 panel dispatched |
| 2026-12-02T17:17-08:00 | merged PR 2664 (S2, ADR 0150) as dce9d5ba; S2C ready |
| 2026-12-02T17:17-08:00 | dispatched S2C (claude-worker, Opus xhigh) |
| 2026-12-02T17:21-08:00 | PR 2678 r1: code ready (1 scope gap), tests ready-with-fixes (compat-date pin, recorder); lead widened S10 (b970969d); fix round sent |
| 2026-12-02T17:28-08:00 | merged PR 2668 (S1E) as 23b5da4e; O1 release now carries S1R, S1 and S1E |
| 2026-12-02T17:28-08:00 | dispatched S9 (claude-worker, Opus xhigh) |
| 2026-12-02T17:30-08:00 | S10 r1 fixes at c36c0a2f (7 pass, revert checks ok); acceptance grep conflicts with scope (12 out-of-scope lines), lead asked to narrow; r2 delta review dispatched |
| 2026-12-02T17:39-08:00 | S10 final fix at 1b227f4b (206 pass, revert check ok); review record posted; CI monitored |
| 2026-12-02T17:40-08:00 | tick: S2C, S9 active; S10 in CI |
| 2026-12-02T17:41-08:00 | S9 reported PR 2682 (head 4196623e): 8 pass; deviation accepted (one expected entry in server-errors.test.ts case (a), forced by the decided design); r1 panel dispatched |
| 2026-12-02T17:43-08:00 | S2C reported PR 2684 (head 6c95543e): scope ok; 227 pass across acceptance suites; r1 panel dispatched |
| 2026-12-02T17:50-08:00 | merged PR 2678 (S10) after r2 and 21/21 checks |
| 2026-12-02T17:51-08:00 | PR 2682 r1: code ready-with-fixes (no GET deadline), tests ready-with-fixes; 7 findings accepted; fix round sent with merge of origin/dev (S10) |
| 2026-12-02T17:57-08:00 | PR 2684 r1: code ready (2 suggestions), tests ready-with-fixes (ETag key unguarded by tests); 7 items accepted, no change to key composition; fix round sent |
| 2026-12-02T18:01-08:00 | S9 r1 fixes at fcaad758 (53 pass, revert checks ok); r2 delta review dispatched |
| 2026-12-02T18:05-08:00 | S2C r1 fixes at 438e55bc (233 pass; 3 new revert checks); deviation accepted (sweep count 861 = git + stored annex); r2 delta review dispatched |
| 2026-12-02T18:07-08:00 | S9 r2 delta: ready (235 pass); 4 low items sent as final polish, no further review |
| 2026-12-02T18:10-08:00 | S9 final polish at 44dbddf5 (53 pass); review record posted; CI monitored |
| 2026-12-02T18:11-08:00 | tick: S2C r2 delta review running; S9 in CI |
| 2026-12-02T18:12-08:00 | S2C r2 delta: ready (209 pass; mutants verified); NFC/NFD escape nit sent |
| 2026-12-02T18:13-08:00 | S2C nit at e894c97e (ASCII-only test file); review record posted; CI monitored |
| 2026-12-02T18:18-08:00 | PR 2684 CI: e2e-sandbox failed on 'nemar dataset validate works on valid BIDS dataset' (60 s timeout), unrelated to the diff; one rerun of failed jobs per runbook |
| 2026-12-02T18:23-08:00 | merged PR 2682 (S9) after r2 and 21/21 checks |
| 2026-12-02T18:23-08:00 | PR 2684: e2e-sandbox passed on the single rerun (flaky 60 s validate timeout, unrelated to diff); all checks green; merge after 10-minute spacing from 2682 |
| 2026-12-02T18:33-08:00 | merged PR 2684 (S2C, per-path answer cache) as a1624a36; all of today's code steps are on dev |
| 2026-12-02T18:34-08:00 | filed the CPU-floor issue authorized by Q3' option A |
| 2026-12-02T18:34-08:00 | pausing: every remaining step waits on the owner (O1 release) or a date (O7 reads the 2026-12-03 UTC day from 2026-12-04 06:00 UTC; O2 three days after the release) |
| 2026-12-02T19:23-08:00 | O1 started: changelog PR for 0.10.68 (worker), then seam review (promotion main..dev), then release PR |
| 2026-12-02T19:24-08:00 | seam review (promotion, main..dev at 139dbc27) dispatched in parallel with the changelog worker |
| 2026-12-02T19:32-08:00 | changelog PR 2690 (head 9dfd8a07; d1-check OK: 167 migrations replayed, catalog matches); one docs reviewer dispatched; operator items surfaced: GPU runner re-registration (#2587), fork-mirror environment + MIRROR_PR_TOKEN (#2631) |
| 2026-12-02T20:44-08:00 | merged changelog PR 2690 as 106ca6f4; seam-fix PR in progress; gate read waits on Chrome |
| 2026-12-02T20:54-08:00 | seam-fix PR 2695 (head 90a31a67, ADR 0151, Fixes #2651); r1 panel dispatched |
| 2026-12-02T21:00-08:00 | PR 2695 r1: code ready-with-fixes (blob3 must redact the decoded c.req.path), docs ready (5 low); fix round sent |
| 2026-12-02T21:05-08:00 | PR 2695 fixes at dbe2b8bc (290 pass; revert checks fail the new test); review record posted; CI monitored |
| 2026-12-02T21:21-08:00 | PR 2695 CI: integration-dev shard 3/6 exit 1 with 821 pass, 0 fail, 1 error (cli.test logout exit 143 retried and passed); unrelated to the diff; one rerun |
| 2026-12-02T21:31-08:00 | merged 2695 as e511248e (integration shard flake passed on rerun); dev gained #2686, #2689 after the seam review and changelog: delta seam review + late changelog entries dispatched |
| 2026-12-02T21:44-08:00 | delta seam: ship with fixes; late changelog PR 2696; fixing ADR 0118 amendment for /compute/open and the aws push prerequisite in a small fix PR before promotion |
| 2026-12-02T21:58-08:00 | triage loop stopped and holding dev merges until v0.10.68 is tagged; #2694 (4cc42829) landed after the delta seam review: folded into #2697 (merge dev, native marker read for every caller, changelog line) and its reviews |
| 2026-12-02T22:16-08:00 | #2697 reworked (native SigV4 marker read, aws prereq reverted, #2694 in changelog), head 220ff940 verified; r1 code+errors and tests reviewers dispatched |
| 2026-12-02T22:39-08:00 | #2697 r1 fixes pushed (57a16fca, 7 findings fixed, 1 rejected); r2 delta reviewer dispatched |
| 2026-12-02T23:10-08:00 | #2697 r2 delta clean; unit-pure 6/6 flaky (repull-pipeline-run:374, unrelated) passed on one rerun; squash-merged c4eedeb6 06:59Z; release PR #2703 (dev->main, 0.10.68-dev65) opened, CI running |
| 2026-12-02T23:41-08:00 | v0.10.68 released 07:28Z (#2703, tag 89fc5fe8): npm 0.10.68, Deploy Backend ok, /health 0.10.68 ok, /compute/open false/false, sync-dev ok, release notes = changelog; main Tests shard 2/6 flaky (tapis-client:2225) rerun; triage notified. O2 3-day reads due 2026-12-06 |
| 2026-12-03T00:19-08:00 | O7 read (Dec 2 UTC): gate 25.9% < 30%, failed; index steps dropped; S11 next |
| 2026-12-03T00:25-08:00 | S11 #2706 r1 5 findings fixed (776195a1) + lead wording fix 9f5676b5; #2707 filed (206 CPU); waiting CI |
| 2026-12-03T00:41-08:00 | S11 #2706 merged af91f796 08:41Z (flaky unit-pure 4/6 pr-review-evidence passed on rerun); ADR 0150 accepted; remaining: O2 reads 2026-12-06, O5 CPU gate, CP4 |
| 2026-12-03T00:41-08:00 | budget reset (daily): Agents today was 64 |
