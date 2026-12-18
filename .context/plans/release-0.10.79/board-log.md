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
