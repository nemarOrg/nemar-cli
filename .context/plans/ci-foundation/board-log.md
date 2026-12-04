# G1 CI and test foundation: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T15:57-08:00 | Parity: worker-hard Opus high, worker Opus medium, worker-light Haiku max, never Sonnet | owner | owner rule of 2026-12-02, program board |
| 2026-12-03T15:57-08:00 | Lead granted G1 the test.yml token exclusively until the G1a epic-to-dev PR merges; unit-pure-timings.json is shared append-only | lead |  |
| 2026-12-03T15:57-08:00 | Dev D1 read: only test-user (id 3) holds test-user-gh; no row holds nemarAdmin, so the #1057 seed points test-user at nemarAdmin, seeding path only | lead |  |
| 2026-12-03T15:57-08:00 | One epic per milestone: #2755 G1a first; G1b and G1c epics open after G1a's guards are on dev | manager | brief: G1a merges to dev before any other new epic reaches the dev gate |
| 2026-12-03T15:57-08:00 | Unit-tier guards run in CI around the unit-pure shard command (loopback-only network namespace, then a read-only sentinel home config), A3 after A2 since both edit that step | manager | plan G1: loopback and home guards for the unit tier; one writer of the step |
| 2026-12-03T16:09-08:00 | A1: refusals 1-2 (edit, rename, delete of base migrations) only for applied bases dev and main; --base-unapplied for epic bases; numbering always checked | manager | epic branches legitimately renumber and fix their own unapplied migrations (c95d2274, 287aca6e) |
| 2026-12-03T16:15-08:00 | 1057 advisor: SOUND WITH CHANGES; test-user -> nemarAdmin, five fixtures -> trailing-hyphen logins, test-web -> NULL, exact-pair repair UPDATEs, delete setup-test-users.ts, guard runs the real seed on freshDb, api.test reads the handle from /users/me | manager | advisor recommendations R1-R5; owner Q-A and Q-B taken at their recommended options within the plan; Q-C (production rows) waits on the lead's read |
| 2026-12-03T16:15-08:00 | 1057 stays inside the G1a epic (not a direct-to-dev PR); the lead runs the dev seed only after the epic merges | manager | brief: phase PRs into the epic; advisor's order holds as long as the seed follows the merge |
| 2026-12-03T16:17-08:00 | A4 stop on REVIEW_EXEMPT_SQL: proceed; seed comment and guard pin test-user to member/test and assert every fixture row exists | manager | advisor had cleared the path; pinning the role closes the promotion risk |
| 2026-12-03T16:21-08:00 | A2 deviations accepted: host sysctl fb_tunnels_only_for_init_net during the run (ephemeral runner), UV_OFFLINE=1 in the shard step | manager | keeps the only-lo proof strict; tests must not fetch |
| 2026-12-03T16:44-08:00 | 2763: a half whose log shows an egress attempt (EAI_AGAIN, ENOTFOUND, ENETUNREACH, unreachable) to a non-reserved host fails the shard; the three files found today are fixed in the PR | manager | the namespace blocks egress but code that catches the error still passed; 2724 asks that such a test fail |
| 2026-12-03T17:43-08:00 | With the daily agent budget near its limit, PRs under about 250 lines get one reviewer covering the panel's lenses (noted in each review record) | manager | budget 35 of 40; lead asked to raise it |
| 2026-12-03T17:43-08:00 | Daily agent limit 50 for 2026-12-03/04 | lead |  |
| 2026-12-03T17:43-08:00 | Merge gate: a phase PR is green when every Tests check passes and the only non-pass is a cancelled or E403 publish whose exact version answers 200 on registry.npmjs.org; logged per PR | lead |  |
| 2026-12-03T17:43-08:00 | 2724: fixture patch goes to the OpenNeuro 24-hour stream; G1a keeps the class guard (2763) | lead |  |
| 2026-12-03T17:43-08:00 | Production reads (7 sweep + 1057 security) go to the owner; 1057 token-hash check first | lead |  |
| 2026-12-03T18:39-08:00 | A3 sentinel directory planted at 0700, not the card's 0500: completion cache and update-check swallow write errors, so 0500 hides a leaked write; at 0700 verify's listing catches it and config.json stays 0000 | manager | PR 2790 r1 reviewer 1, reproduced with writeCompletionCache |
| 2026-12-03T19:05-08:00 | A3 scope extended: the sentinel caught 7 test files reading the real ~/.config/nemar (zarr-engine x5, recover-datasets, repull-automatic.unit); fix by a config-dir preload in bunfig (class fix), not per-file edits | manager | CI run 47254713778 shards 5 and 6, EACCES via getApiUrl |
| 2026-12-03T20:35-08:00 | G1b epic 2813 on feature/issue-2813-epic-g1b-test-isolation; B2 first, then B1 (1438) and a tracked quarantine list | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T16:00-08:00 | dispatched ps-a, ps-b (W0), impl-a1 (A1), and the 2709 review panel |
| 2026-12-03T16:07-08:00 | W0 done: 18 issues closed with evidence, 7 moved out of 0.10.70 with re-measure comments, 7 prod reads sent to lead; 2709 r1 posted (changes requested) |
| 2026-12-03T16:08-08:00 | corrected Started times to the clock (earlier rows were estimated) |
| 2026-12-03T16:17-08:00 | A4 resumed after stop-condition ruling |
| 2026-12-03T16:35-08:00 | 2763 CI: loopback-only proof line present; unit-pure shards 2-6 green under the namespace |
| 2026-12-03T16:46-08:00 | merged 2762 (2424 fixture id counter) into epic as e7fe723b |
| 2026-12-03T16:50-08:00 | German locale apt flake hit 2765 (shard 6) and 2760 (shard 3); filed 2771, card A10 |
| 2026-12-03T17:02-08:00 | merged 2765 (1057 seed logins) into epic as 2567f0c9 |
| 2026-12-03T17:15-08:00 | merged 2760 (2128 migration guard) into epic as c057373e |
| 2026-12-03T17:20-08:00 | merged 2767 (1764 retire QA sync) into epic as 8b7ad7e2 |
| 2026-12-03T17:23-08:00 | B0 done: ranked flake table saved to research/; inputs for G1b cards |
| 2026-12-03T17:35-08:00 | publish checks cancelled by GitHub after success on 2770, 2774, 2763; asked lead (Q3); card A11 idempotent publish |
| 2026-12-03T17:38-08:00 | repull-pipeline-run label-track test (2751) failed shard 6 on 2770, 2772, 2774; one rerun each; pulled 2751 into G1a as A12 |
| 2026-12-03T17:49-08:00 | 2763 and 2772 both edit backend/test/auth-code-echo-fence.test.ts: the second to merge takes the epic in by a merge and reruns its gates |
| 2026-12-03T17:53-08:00 | merged 2774 (2771 locale) as 4b9b9418 and 2770 (2679 MD5 shim) as f0816747; publish cancelled after success, npm read-back 200, per lead ruling |
| 2026-12-03T18:18-08:00 | merged 2782 (idempotent npm publish) as 01e5de74 |
| 2026-12-03T18:25-08:00 | merged 2784 (2751 pipeline-run budget) as a8051b98 |
| 2026-12-03T18:26-08:00 | merged 2763 (2724 loopback-only guard) as 749280e6 |
| 2026-12-03T18:53-08:00 | gate script read 2790 as green while its Tests run was still queued (only publish registered); no merge happened; gate now requires the head's Tests run completed/success; all 9 earlier merges re-verified against their Tests runs (success before merge) |
| 2026-12-03T19:22-08:00 | merged 2790 (1349 home sentinel plus config-dir preload) as 6f06596a; all G1a cards merged |
| 2026-12-03T19:24-08:00 | 1280 moved to 0.10.71 (Q1 unanswered when the rest of G1a was ready, per lead ruling); epic merged dev as 0a860fe8 |
| 2026-12-03T19:38-08:00 | nightly Full suite cancelled at its 50-min limit 2026-12-02/03 (runs 46857084640, 47082032277), test step about 49.5 min, locale not the cause: evidence for G1b B1 (1438) |
| 2026-12-03T19:55-08:00 | merged 2803 (seam fix, locale budget) as c1176887 |
| 2026-12-03T20:10-08:00 | epic PR 2801 green at c1176887 (Tests pull_request 47262698209 and push 47262689326 success), seam review converged; handed to the lead for the dev merge; G1 pauses |
| 2026-12-03T20:35-08:00 | G1a merged to dev (5a18112f) by the lead; G1b epic 2813 created, branch from dev f6b8750d; B2 dispatched first |
| 2026-12-03T21:09-08:00 | proposal P1 opened: B2b: compute-derivatives' second cascade, Miniflare's synchronous proxy channel loses step (AssertionError message?.id === id) and every later sync read fails; seen on the unchanged base file (41 of 137 failed in 1 of 2 runs) |
| 2026-12-03T21:09-08:00 | B2 PR 2821 opened (cdadd10b); daily agent budget 50 of 50 on local 2026-12-03, so its review waits for the reset; manager hands off (context), board paused for a fresh G1b manager |
