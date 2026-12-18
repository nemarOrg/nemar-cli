# 0.10.79: accounts-access, runner feeding, follow-ups: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-17T17:31-08:00 | Pack review dispositions applied (exec 17, design 22; design 20 rejected: dev merges may carry migrations). A4 closes the cookie half as docs; D1 report-only with a dispatch switch; F1 split F1a/F1b, F1b on its own 30-minute trigger | lead |  |
| 2026-12-17T17:31-08:00 | Owner second batch: collaborator read+write tiers, existing rows converted after a count; records fields core in neuroschema 0.8.1; BIDS fixes bump patch; cfman token read-only | owner |  |
| 2026-12-17T17:44-08:00 | Steps in review release their implementer slot (review runs on Claude); a fix round re-takes a codex slot | lead |  |
| 2026-12-17T17:45-08:00 | Migration order: #3270 (A1) keeps 0209 and merges first; #3271 (A2) renumbers to 0210 when it takes the epic in | lead |  |
| 2026-12-17T17:58-08:00 | Copy-adding PRs (A5, A3) may merge into the epic when the account-copy parity test vs website staging is the only red check, confirmed from the log and noted on the PR (ADR 0046 ordering; precedent #2915) | owner |  |
| 2026-12-17T17:59-08:00 | F1a: queue keeps a cursor with a 50-read scan budget so skipped datasets cannot block it (supersedes the card's 'skips count against the extra tries') | lead |  |
| 2026-12-17T18:01-08:00 | A5: re-invite with a different tier answers 409 collaborator_access_differs; first grant upserts the tier. Read collaborators' GitHub push is a new card A6 (role follows tier) before GATE | lead |  |
| 2026-12-17T18:08-08:00 | T4 redesign: content rule (authoring file unchanged between base and merge commit -> visible skip; changed -> strict vs live; pushes strict) replaces the base-time snapshot, which fails after any base commit | lead |  |
| 2026-12-17T18:23-08:00 | Unsized-index count: measured by the first post-release dry run (nemar admin compute pipeline run nemar-floor --executor runner --input zarr --eligible --dry-run, its skipped map); added to POST | lead |  |
| 2026-12-17T18:31-08:00 | W1 scope widens to src/lib/compute-pipeline-labels.ts (PIPELINE_LABELS.notOffered): the website keeps view labels there and test/pipeline-admin-ui.test.ts requires it | lead |  |
| 2026-12-17T18:41-08:00 | Owner: lead merges neuroschema#53 and tags v0.8.1 (done) | owner |  |
| 2026-12-17T19:06-08:00 | T2 scope widens to type-only fixes at the 14 backend/src sites the backend test compiler reports (routes/data.ts, chunked-delivery.ts, encryption.ts, full-manifest.ts, news-media.ts, oidc-keys.ts; list in rel79/T2/errors-before.txt): no runtime change, no new casts to any/unknown; reviewer verifies | lead |  |
| 2026-12-17T19:35-08:00 | Preamble: name bun run migrations:d1-check as a forbidden replay (two workers started it) | lead |  |
| 2026-12-17T19:35-08:00 | F1b scope widens to backend/src/services/compute-pipeline-runner-queue.ts: an optional scan-budget parameter on dispatchRunnerEligible (admin default stays 50 reads); the cron passes a per-tick limit shared across recipes, computed so the tick's stated D1 worst case fits D1_QUERIES_PER_INVOCATION with margin, stated and tested | lead |  |
| 2026-12-17T19:43-08:00 | F2 scope widens to test/ci-tier-routing.unit.test.ts: the assertion that the nemar-process checkout uses dev changes to require the pinned ref (the card's purpose) | lead |  |
| 2026-12-17T19:51-08:00 | A6: a missing permission row is unknown (no GitHub role change); role errors stop the reconcile page; reconcile role changes are shown and audited by login; triage lowered nowhere | lead |  |
| 2026-12-17T20:14-08:00 | D2: a duplicate catalog id while paging is an error (rerun), not deduplicated; a fallback or full-page-at-total answer fetches one more page (overrides card design point 4; the script writes to live repos) | lead |  |
| 2026-12-17T20:17-08:00 | F1b: a configuration stop (any stop word other than live_cap, tick_cap, scan_budget) or a skipped candidate logs a warn line; a caught error carries its name | lead |  |
| 2026-12-17T20:31-08:00 | Owner 2026-12-17 20:20: hand-dispatch the next 24 b7 datasets; delete the 15 merged clones under worktrees/ | owner |  |
| 2026-12-17T20:41-08:00 | Owner 2026-12-17: fix the inherited parity red, do not allow it. Lead: card T6 (pending-mirror rule, strict on the release PR, ADR amendment); epic PRs wait for T6 before merging | owner |  |
| 2026-12-17T20:46-08:00 | A6 N2: a repeating GitHub read failure finishes and names the dataset; only transient failures stop the reconcile page | lead |  |
| 2026-12-17T21:07-08:00 | T5 stop (production bug, settle reads past the token's usable deadline): T5 widens to the one-line pre-read guard at src/lib/repull/execute/settle.ts:113 plus its diagnostic test, as a separate commit naming https://github.com/nemarOrg/nemar-cli/issues/3286; then finish the remaining headers | lead |  |
| 2026-12-17T21:18-08:00 | D4 scope widens to the stale runner replay path (compute-runner-queue.ts:1178, :1351 and the stamp sync compute-pipeline.ts:1717): a truncated or too-large listing must never mark an existing dataset stamp failed via replay; add a regression that syncs and checks the existing stamp. Preamble: test fixtures that build a disposable D1 from migrations are allowed | lead |  |
| 2026-12-17T21:23-08:00 | E2a: the records cache key follows publicGateKey (DATA_HOSTNAME origin, no cache when unset), not the card's literal production key; records over 32 MiB stream with no ETag and no edge cache; E2c docs and POST note the weak W/ ETag | lead |  |
| 2026-12-17T21:28-08:00 | E2b: probe the v-prefixed records URL (card corrected); --apply requires a 200 control probe and refuses when every probed dataset reads missing; CI validation must fail, not skip (NEUROSCHEMA_SCHEMA_DIR in test-emit-records.yml) | lead |  |
| 2026-12-17T21:32-08:00 | Owner 2026-12-17: no inverted nm00 allow-list policy (rejected: worse than the current carve-outs). Live policy 20,379/20,480 B in the current compact format; #3209 (O(1) private prefix/bucket) is the fix | owner |  |
| 2026-12-17T21:35-08:00 | Owner 2026-12-17: keep public-by-default with private carve-outs; reduce the carve-outs by getting private datasets actually approved and published (no #3209 rush) | owner |  |
| 2026-12-17T22:30-08:00 | Owner 2026-12-17: runner and host failures must never look like data failures (resiliency). Lead: #3291 into 0.10.79 as R1 (nemar-cli: attribution picks the stamp word; runner_interrupted and platform_failure are non-dataset words, retried by the feed) and R1p (nemar-process: runner_stopping detail; release unstarted claims) | owner |  |
| 2026-12-17T22:42-08:00 | Owner 2026-12-17: tag hotfix/3290-scanner at 5db55015 (pushed); #3292 can be squash-merged to dev without breaking the pinned identifier-screen workflow | owner |  |
| 2026-12-17T22:44-08:00 | Owner 2026-12-17: the manager merges #3292 (H1) into dev when its CI is green (one-time authority for this PR) | owner |  |
| 2026-12-17T22:54-08:00 | R1: narrow to the card (runner_interrupted for runner_stopping; platform_failure only for a declared platform detail under a launcher code; charged rule unchanged); bound interruptions per dataset (1 h backoff; hold after 5 per version until an admin re-dispatch or a new version) | lead |  |
| 2026-12-17T22:55-08:00 | R1p: no runner release until 0.10.79 (with R1) is deployed; a stop after a reported success keeps the success | lead |  |
| 2026-12-17T23:22-08:00 | R1: consumed-failure codes keep their own word even with a platform detail (2026-11-06 rule in full) | lead |  |
| 2026-12-17T23:26-08:00 | Owner 2026-12-17 23:35: no Codex models until the limit resets (about 2026-12-21). Implementers go to Claude by tier: simple -> Haiku max; implement -> Opus medium; hard -> Opus high. Running Codex workers may finish; any that stop at the limit are redispatched on Claude | owner |  |
| 2026-12-17T23:39-08:00 | T5: the settle guard keeps > (a read may start at the deadline, none after); the early return becomes leftMs < 0 (revises the earlier >= ruling, which broke an existing test). Card T5's 'no src change' acceptance is superseded by the #3286 fold-in | lead |  |
| 2026-12-17T23:42-08:00 | D1: a failed merge-tag sweep search fails its heartbeat (rethrow after logging); the switch gets an ADR 0189 amendment and an AGENTS.md owner-switch line. Process: parallel reviewers that mutate use private copies, never the shared worktree | lead |  |
| 2026-12-18T00:13-08:00 | Owner 2026-12-18: keep the stamp-to-job join; #3259 closed. Lead: D1's switch-on D1 bound stays ~90 usual / 125 worst (a capped merge does not use a run slot); T5's screenDispatches assertion stays as defense in depth | owner |  |
| 2026-12-18T00:18-08:00 | Owner 2026-12-18: #3020 -> 0.10.80: per-array zarr.json chunk MD5s (backfilled), anonymous Zarr-aware listing on data.nemar.org from manifests (edge-cached per version, no S3 List on the request path, stated cost line), docs page; no anonymous S3 ListBucket; must not drastically add API/Worker cost | owner |  |
| 2026-12-18T00:26-08:00 | T3: the measured cause is own-file timeout kills (63 of 77); ship diagnostics in 0.10.79 (#3297, Refs #2332); fix in 0.10.80 (#3298: speed up compute-derivative-relocate and siblings, measure the workerd-outside-tracking option); bun worker hang #3299; #2332 and #3182 stay open; an upstream Miniflare/Bun report is the owner's call | lead |  |
| 2026-12-18T00:38-08:00 | L3 measured (log rel79/L3/log.md): d1-overloaded fell from 819-440,488/day to 54 and 232/day after 0.10.75, no burst; per card C1 this is enough to drop E1. Card deviation: nm000103 v1.0.0 is no longer served (404); measured v3.0.0 | lead |  |
| 2026-12-18T00:38-08:00 | T3: MINIFLARE_RECOVERY_BUDGET_MS = 18,250 (timed steps plus the 1,000 ms margin, honestly summed); derived budgets grow 250 ms | lead |  |
| 2026-12-18T00:40-08:00 | L4: the fidelity sweep has not completed since 2026-12-13 (0.10.75 deploy); new step S2 (#3300, card cards/S2.md, hard). E4's design waits on S2's fix and a fresh read | lead |  |
| 2026-12-18T00:45-08:00 | S2: the 03:00 daily invocation exceeds memory (128 MB) at ~40 s since 2026-12-14; no daily tick has finished since; card S2 amended to find and fix the memory-heavy job plus the sweep's stamp-before-read and fetch timeout | lead |  |
| 2026-12-18T01:04-08:00 | S2: six production datasets exceed 50k files (max nm000289 110,201); the availability read path gets a 12 MB manifest byte cap that skips with a reported reason (manifest_too_large); near-edge jobs and an unfinished-tick alert go to 0.10.80 | lead |  |
| 2026-12-18T01:18-08:00 | S2 r1: cap every manifest read in the daily invocation (unknown on refusal); availability sweep on its own trigger; chunked base64 in contents.ts and a report_too_large bound (scope widened to contents.ts); re-measure absolute peaks incl. all-missing with the write | lead |  |
| 2026-12-18T01:42-08:00 | C1: E1 dropped (L3: bursts gone; #2975 closed). E4 and E6 scope go to the owner (Q5): S2 restores the fidelity sweep, the has_zarr_verified filter is already strict, and the unchecked-mirror share is 20 files in 4 of 641 mirrors | lead |  |
| 2026-12-18T01:49-08:00 | Owner 2026-12-18 (Q5): E4 and E6 move to 0.10.80 (#1806, #3104 re-milestoned); D6 and D8 no longer wait on them | owner |  |
| 2026-12-18T01:49-08:00 | Lead: D6 no longer depends on E1 (dropped at C1) | lead |  |
| 2026-12-18T02:10-08:00 | D6: the five s3.ts ternaries are converted in #3304 itself after #3301 merges (merge the epic in), not in a follow-up | lead |  |
| 2026-12-18T02:13-08:00 | S2: availability sweep on its own trigger '50 3 * * *' (lead confirms); report bound 6 MiB (measured 99.5 MB peak; 8 MiB measured 117.8 MB) | lead |  |
| 2026-12-18T02:20-08:00 | D6: version stripping stays lowercase-only (option a); a named V-accepting wrapper only for the two callback routes; the re-pull gate unchanged | lead |  |
| 2026-12-18T02:31-08:00 | Owner 2026-12-18: run the C2 move on nm000105-107 before their PRs merge (stale classic context bids-validation blocks them); revalidation after the merge | owner |  |
| 2026-12-18T03:40-08:00 | Lead: D8 no longer depends on E1, E4, E6 (dropped or moved at C1); it now waits on S2 too | lead |  |
| 2026-12-18T04:16-08:00 | D8: zod 4 dropping an unvalidated __proto__ record key accepted (output identical); .int() safe-integers accepted; hand-written invalid_string wire codes stay | lead |  |
| 2026-12-18T04:27-08:00 | D8: restore zod 3's minute-precision datetime forms with one helper (offset narrowings kept and pinned); the zod 4 accept/reject edges (__proto__ drop, safe .int, absent unknown keys) are pinned by tests and listed | lead |  |
| 2026-12-18T05:48-08:00 | D8: the datetime helper keeps openapi.json unchanged (one checked string schema with format date-time); +01 stays refused. S1 access was lost 04:28-owner fix; round 1 re-sent | lead |  |
| 2026-12-18T06:39-08:00 | Seam review (ready-with-fixes, no code seam breaks): records fixed by lead (#3155 reopened for E2c; #3308 for #3157's remainder; #3182, #2332, #3280 to 0.10.80); #3305 gets an owner row; DOC step added before REL; in-repo fixes in step SEAM | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-17T17:31-08:00 | epic branch feature/epic-0.10.79 cut from dev 13577e518; epic issue #3269 (sub-issues added; #2332 #1806 #1545 #1016 keep their existing parents) |
| 2026-12-17T17:33-08:00 | dispatched F1a A1 A2 A5 on Codex gpt-6.2-sol high (verified from rollouts); claude slots reserved per owner routing |
| 2026-12-17T17:43-08:00 | A1 verified: PR 3270 head 51d0f1e0, 14 files in scope, acceptance 59 pass on head (manager run); r1 panel started |
| 2026-12-17T17:43-08:00 | L7 step 1 read: auth_codes 225, orcid_link_intents 1, tokens 0 (rel79/L7/expiry-shapes.md); commented on #3270. T4 dispatched (codex medium) |
| 2026-12-17T17:44-08:00 | A2 verified: PR 3271 head 37176f0e, 10 files in scope, own tests pass on head; out-of-scope suites still on old hashIp signature pass at runtime (253); r1 panel started |
| 2026-12-17T17:45-08:00 | A3 dispatched (codex medium, verified) |
| 2026-12-17T17:53-08:00 | F1a verified: PR 3272 head 24dcad8b, 9 files in scope, backend gate 386 pass 0 fail (manager run); r1 panel started |
| 2026-12-17T17:53-08:00 | A1 r1 fixes verified on a8c855b4 (4 files, each finding present); waiting on CI |
| 2026-12-17T17:55-08:00 | A5 verified: PR 3274 head a0febcac, 20 files in scope; r1 panel of 3 started |
| 2026-12-17T17:55-08:00 | N1 dispatched (neuroschema clone, codex medium, verified) |
| 2026-12-17T18:00-08:00 | A3 verified: PR 3275 head b5dbb8ab, 11 files in scope, backend gate 68 pass (manager run); r1 panel started |
| 2026-12-17T18:03-08:00 | A6 added (lead, from A5 security review S2): GitHub role follows tier; Depends A5; added to GATE and D8 Depends |
| 2026-12-17T18:03-08:00 | T4 verified: PR 3273 head 8ff3a519, 8 files in scope (two PR-only steps instead of one: accepted), rule test 8 pass, actionlint clean; r1 panel |
| 2026-12-17T18:03-08:00 | N1 verified: neuroschema#53 head c5ea058f, Ajv strict 51 schemas, example VALID (manager run); r1 review |
| 2026-12-17T18:04-08:00 | F3 (nemar-process clone, sol high) and F4 (luna max) dispatched and verified; A3 r1 reviews in, fix round queued |
| 2026-12-17T18:05-08:00 | A1 merged into epic (0efd2481c, squash); #1286 #1359 closed |
| 2026-12-17T18:07-08:00 | N1 r1 review in; E2a/E2b note: nemar-cli's vendored neuroschema bundle and NEUROSCHEMA_VERSION must move to 0.8.1 before records carry the new fields (closed definitions); emitter writes lowercase 40-hex commit and bare MAJOR.MINOR.PATCH |
| 2026-12-17T18:10-08:00 | F4 r1 stopped at its stop condition; lead read the manifest text read-only from the admitted release object (sha matches the signed digest record). A3 fix round dispatched |
| 2026-12-17T18:11-08:00 | A2: 22/22 pass, review converged; merge refused CONFLICTING (timings rows). Slot queue order: A2 merge-epic, F4 r2, N1 r1-fix, T4 r1-fix |
| 2026-12-17T18:15-08:00 | F1a fix round verified (463 pass, 0 fail on 792914ea); r2 delta review started. A2 r3 merge-epic dispatched (luna max) |
| 2026-12-17T18:18-08:00 | A3 fix round in (c0c82ec9; gates pass per worker; parity vs website staging did not fail locally); r2 delta started. F4 r2 dispatched (luna max) with rel79/F4/print |
| 2026-12-17T18:21-08:00 | A2 merge-epic done 4d2e4f93; N1 fix round dispatched |
| 2026-12-17T18:23-08:00 | F1a r2 delta: 20/20 resolved; M1 double count, M2 scan_budget stop, 4 Low: fix pass queued ahead of T4; lead to count unsized serving indexes in production (read-only) before relying on --eligible to drain |
| 2026-12-17T18:25-08:00 | F3 verified: nemar-process#216 head 316c1a1b, 6 files in scope, 33 runner image tests pass (manager run); 20 pre-existing local failures reproduce on dev (worker); r1 panel. F1a r3 dispatched |
| 2026-12-17T18:25-08:00 | A5 fix round in (1a53a6b3); r2 delta started. T4 redesign dispatched |
| 2026-12-17T18:26-08:00 | N1 fixes verified (82420f13); handed to owner to merge and tag v0.8.1. W1 dispatched (website clone) |
| 2026-12-17T18:31-08:00 | W1 paused before its PR for a scope question; lead approved the labels file. A3 r3 Low fix dispatched. Slot queue: W1 r2, F3 r1-fix (after its 2nd reviewer), then next ready cards |
| 2026-12-17T18:33-08:00 | A2 merged into epic (, squash); #1733 closed |
| 2026-12-17T18:34-08:00 | A5 r2 delta both in: all resolved; last fix pass queued (rel79/A5/r2/review.md) |
| 2026-12-17T18:36-08:00 | T4 r2: redesign to content rule (a270debc); worker deviation: started a local wrangler migration replay (forbidden by the preamble), stopped it, local ignored state only, no remote; nothing tracked. F1a last pass verified 463/0 (e48f20ba). A5 last pass dispatched |
| 2026-12-17T18:41-08:00 | N1 done: merged 398da07d, tag v0.8.1 pushed; E2b unblocked. 12 b7 runner jobs dispatched (owner-approved). Hallu rebooted by owner: user services were down (home locked at boot); lead restarted 7 services and 3 timers; runners claiming |
| 2026-12-17T18:46-08:00 | F1a CI: compute-source-scan reader list failed from the diff (fix attempt 1 of 2 dispatched) |
| 2026-12-17T18:48-08:00 | Hallu: @reboot starter installed and verified (rel79/log.md); stg-cpu disabled. W1 and F4 r1 reviews in; fixes queued (slot order: W1, F4) |
| 2026-12-17T18:58-08:00 | A5 CI on dbfb7c07: 1 from diff (.strict()), parity (allowed), 2 flakes (relocate #3182 class; annex stand-in connect). Slot queue: A5 ci-fix, W1, F4 |
| 2026-12-17T19:05-08:00 | F3 fix round in (d8ad2878); r2 delta started. 20 local tests/runner failures reproduce on nemar-process dev (pre-existing, local-only): to file as a nemar-process issue at POST if CI on dev is green |
| 2026-12-17T19:06-08:00 | F1a CI fix pushed db6bd073 (scan test 9 pass). T2 stopped at scope (14 src type errors from mixed lib types): lead widened scope; queued |
| 2026-12-17T19:08-08:00 | F3 r2 delta in; last pass queued (slot order: T2 resume, F3 last pass) |
| 2026-12-17T19:09-08:00 | F1a merged (2be81f43a). F1b unblocked. Slot queue: T2 resume, F3 last pass, F1b, then table order |
| 2026-12-17T19:13-08:00 | Slot bookkeeping corrected (T1, F4, F3 on codex). b7: 11 covered, 6 running |
| 2026-12-17T19:35-08:00 | F3 last pass verified (reclaim any digest); F4 fixes in (worker slip: started migrations:d1-check, interrupted); T2 PR 3277 to review; F2 dispatched; preamble note: migrations:d1-check counts as a forbidden replay |
| 2026-12-17T19:35-08:00 | F1b stopped at its D1 budget stop condition; lead ruling recorded; queued first. D2 dispatched (luna) |
| 2026-12-17T19:43-08:00 | F2 draft PR 3278 paused on one out-of-scope assertion (approved). Slot queue: T2 fix, F2 resume, then D3, D4, T5, E2a, E2b |
| 2026-12-17T19:46-08:00 | L7 done: merge rate max 8 / median 3 per 72 h (rel79/L7/merge-rate.md); D1 caps stand |
| 2026-12-17T19:47-08:00 | A6 verified (PR 3279, 169 pass); r1 panel. D5 done (#1533 closed). L7 done. T2 last pass dispatched |
| 2026-12-17T20:12-08:00 | D2 PR 3282 (+212) to review. A6 fix round dispatched |
| 2026-12-17T20:13-08:00 | T1 PR 3283 (+51) to review; D3 dispatched (luna) |
| 2026-12-17T20:13-08:00 | F2 PR 3278 ready (+321); r1 panel. T5 dispatched |
| 2026-12-17T20:36-08:00 | b7: owner approved next 24; 9 dispatched (nm000122-129, 145), 15 refused over_concurrency, retry by hand as slots free. Clone deletion approved by owner but blocked by auto mode: handed to owner |
| 2026-12-17T20:36-08:00 | D3 PR 3284 (+38) to review; F2 fix dispatched |
| 2026-12-17T20:43-08:00 | D2 fix verified (52 pass); waits for T6 then CI. D3 r1 in; fix queued. T6 dispatched |
| 2026-12-17T20:46-08:00 | F2 fixes verified (467 pass, 2 visible skips without a checkout; strict pin and HEAD check present). T1 fix dispatched |
| 2026-12-17T20:53-08:00 | T6 PR 3285: acceptance verified; r1 review. A6 last pass dispatched |
| 2026-12-17T21:09-08:00 | A6 last pass verified. b7: retried 6 of 15 refused (nm000130-135); stopped at cap; 9 left (nm000136-143, 149). nm000111 b7 import failed 124/124 (first run, runtime_error): POST triage |
| 2026-12-17T21:21-08:00 | D7 done (#1515 closed: verified, no findings). E2a PR 3287 r1 panel. A4 dispatched |
| 2026-12-17T21:31-08:00 | T6 merged (10fd5996d). Epic merged into A6 T1 T2 D2 D3 F2 F1b via update-branch; CI watching. D4 PR 3288 and A4 PR 3289 to review. Live bucket policy checked: in current compact format, 20,379/20,480 B (owner told; #3209 recommended for 0.10.80) |
| 2026-12-17T21:40-08:00 | E2a r2 delta clean; last pass queued. 7 PRs updated with T6, CI pending |
| 2026-12-17T21:58-08:00 | Merged T1 0e51054ee, D2 6ff27271f, D3 5b9258bf5, F2 311b3eb9e; closed #3245 #3236 #3195 #3260. T2 rerun (flake). F1b and A6 CI fixes queued |
| 2026-12-17T22:17-08:00 | b7: all 24 owner-approved dispatched. Jamming rebooted 22:13 (owner's driver fix): GPU healthy (580.196.07); 6 live jobs failed as runtime_error on runner_stopping (filed #3291, 0.10.80); prod_b_gpu unit was disabled, enabled and started, live 06:14 UTC. Re-dispatched nm000112, 132, 133; nm000145, 110, 103 wait for the cap |
| 2026-12-17T22:49-08:00 | b7: all 6 reboot-interrupted jobs re-dispatched; 34 finished, 3 running, 2 waiting, 2 failed |
| 2026-12-17T23:27-08:00 | Codex at its limit (owner: none for about 4 days). R1 r3, D1, T3 stopped at 23:26 with uncommitted work; redispatched on Claude (Opus medium/high) |
| 2026-12-17T23:29-08:00 | Correction: R1/D1/T3 Codex workers were alive (bad pgrep check); stopped them at 23:29 per owner (no Codex). R1's Codex pass had already pushed e48b7f1d; stopped the duplicate Claude R1 (no changes). D1 continues on Claude (told of the stop); T3 redispatched on Claude; T3's mutated file restored |
| 2026-12-18T01:11-08:00 | budget reset (daily): Agents today was 29 |
| 2026-12-18T02:31-08:00 | C2 dry run on nm000105-107 refused: branch_ruleset skipped RED_REQUIRED_CHECK (main fails BIDS validation, which the PRs fix); owner admin-merge needed |
