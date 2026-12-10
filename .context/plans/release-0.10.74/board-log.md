# 0.10.74 close-out: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-07T23:18-08:00 | Implementers on Codex (Sol medium/high); planning and pr-review-toolkit reviews on Claude Opus | owner |  |
| 2026-12-07T23:18-08:00 | #2902 closed unmerged with #2903 and #2904: derivative backlog gone (37/37 stored, 29,223/29,223 copied) | owner |  |
| 2026-12-07T23:18-08:00 | website#646 is a Codex card in 0.10.74 (after K10); QB2 of #2804 is (a) nemarOrg App | owner |  |
| 2026-12-07T23:18-08:00 | Parity per owner 2026-12-04/07: implement -> Sol medium, hard -> Sol xhigh on Codex | owner |  |
| 2026-12-07T23:34-08:00 | R1: scope extended to one opt-in exact-range read on the cached source in shared/identifier-readers.ts, charged to the reader limits; existing reads unchanged | lead |  |
| 2026-12-07T23:34-08:00 | K10 r1 rulings: published-figure table written at release, content_recovery_reports as second source, no code backfill (owner step), present whenever measured, keys_total added, no fail-open catch | lead |  |
| 2026-12-07T23:45-08:00 | O6: #2720 split into #2720 defacing and #3001 all OpenNeuro, both 0.10.80 | owner |  |
| 2026-12-07T23:49-08:00 | R3 critical: chain walk reads every data-buffer page. Ruling: predict uniform data runs and verify with <=2 page reads, binary-search back-off; directory must tile the file; new fif-annotation-name kind; reader version 2; 1 MiB annotation bound | lead |  |
| 2026-12-07T23:55-08:00 | R1: annotation ranges planned (gap <=64 KiB bridged, <=64 reads); unread remainder is a non-blocking coverage note, not person-field-unread (no worse than before, when annotations were unread); new review kind edf-annotation-name with personNameIn | lead |  |
| 2026-12-07T23:55-08:00 | Diagnosis (same defect twice, R1 and R3): reader cards lacked a long-recording read-cost acceptance. Every later reader card (R5) must assert reads and bytes on a long file | lead |  |
| 2026-12-08T00:17-08:00 | WEB display: panel and badge only when keys_missing > 0; floor the percent, never 100% while keys are missing | lead |  |
| 2026-12-08T00:24-08:00 | docs-anchors test reads docs main: new screen kinds need a nemarOrg/docs PR merged first; lead merges it for the owner (authorization of 2026-12-04) | lead |  |
| 2026-12-08T00:24-08:00 | R1 read rule kept (bridge <=64 KiB, <=64 reads): per round trip 8-40x coverage; 8 MiB equals the existing per-file maxBytes | lead |  |
| 2026-12-08T00:30-08:00 | K8: ADR 0072 forbids caching visibility; drop the unused version-list read from the file branch (2 -> 1 statement per GET); #2975 stays open for a per-client 429 decision | lead |  |
| 2026-12-08T00:34-08:00 | Docs#175: fix copy at the source (FIF read text on R3; 'a person's name' and plain partial-annotations note on R1), regenerate, and add a 'from nemar-cli 0.10.74' note above the generated block so the public page is accurate before release | lead |  |
| 2026-12-08T00:51-08:00 | K9: backward compatibility over the card's code name: review start keeps 409 code running plus a run field; 'earlier request landed' only on a confirmed lost response via pre-POST snapshot | lead |  |
| 2026-12-08T01:20-08:00 | R5: ADR 0091 amended in the PR to add FIF per the owner decision of 2026-12-03 (#2811); same semantics as EDF: day and month to 1 January, year and time of day kept (card's 'midnight UTC' superseded) | lead |  |
| 2026-12-08T01:31-08:00 | R4: kind renamed constant-name; details shown in local screen, admin card points there; generalized to structured name fields of all formats (not free text); ID fields never downgraded (his_id wiring removed) | lead |  |
| 2026-12-08T01:44-08:00 | R5: birthdays judged against the unshifted measurement date; FIF follows EDF on re-pull delta paths; MNE read-back claim proven by a committed oracle run or removed | lead |  |
| 2026-12-08T01:46-08:00 | R4: 'ID fields never downgraded' covers the field in every format (mef3.subject_ID, snirf SubjectID, eeglab.subject stay blocking); mef3.anonymized_name stays eligible | lead |  |
| 2026-12-08T04:04-08:00 | Agents today limit 60 for 2026-12-08 | owner |  |
| 2026-12-08T04:15-08:00 | H1: heartbeats becomes the sixteenth admin group (heartbeats list), recorded as an ADR 0135 amendment and index row; the groups-only test is not loosened; --late includes never-reported jobs | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-07T23:21-08:00 | Plan pack committed (4cards validated: 17); epic #2998 and branch created; dispatched K7, K10, K5 (Sol xhigh) and K1 (Sol medium); K7 rollout verified gpt-6.2-sol xhigh |
| 2026-12-07T23:26-08:00 | K1 report verified: PR #2999 head a9120680, scope ok, acceptance test 3 pass locally, timings row added; r1 review dispatched. R2 dispatched to freed codex slot. |
| 2026-12-07T23:28-08:00 | K5 stopped at diagnosis; lead prod read of scheduled_tick_runs: 12-06/12-07 daily rows open, 12-08 finished 26 jobs 650 calls 1522 stmts; #2776 commented. #2160 closed (credential_states 3 ok, 1 no_expiry, 1 rejected). O5 answered. K1 r1 clean bar 2 sugg; fix pass. R3 dispatched. |
| 2026-12-07T23:29-08:00 | O6 answered: #2720 split into #2720 (defacing) and #3001 (all OpenNeuro), both 0.10.80. K10 verified: PR #3000 f5fcf284, scope ok, 8 pass locally; r1 panel (2 Opus) running; source choice (import finalize only) under review. |
| 2026-12-07T23:31-08:00 | K10 r1 tests lens in: 2 important, 5 sugg (saved K10f/tests-review.md); waiting on code lens before one fix dispatch |
| 2026-12-07T23:31-08:00 | K1 fix pass verified at 9d6abde6 (both suggestions applied; 3 pass); CI pending |
| 2026-12-07T23:34-08:00 | K10 r1 in (both lenses); fix pass dispatched with rulings. R2 verified PR #3002 53a0267e, scope ok, 113 pass locally; r1 review running. R1 stop condition hit (cache block rounding); lead ruled; continuation dispatched. |
| 2026-12-07T23:38-08:00 | K7 verified PR #3003 bf79eb3a, scope = s3.ts + direct callers + 3 ADRs, 202+11 pass locally; r1 panel (2 Opus) running. K2 dispatched. |
| 2026-12-07T23:39-08:00 | R2 r1 in: false positives on technical values, copy/location, unscreened lines; fix prompt ready, waits for a codex slot |
| 2026-12-07T23:40-08:00 | K7 r1 code lens in: 0 critical, 3 important, 3 sugg, all accepted with rulings (K7f/code-review.md); waiting on tests lens |
| 2026-12-07T23:43-08:00 | K7 r1 tests lens in (3 important, 2 sugg); combined fix prompt ready (K7f/prompt.md), queued behind R2 fix for a codex slot |
| 2026-12-07T23:45-08:00 | K1 #2999 squash-merged 0ad455a7 (r1 clean bar 2 sugg fixed; all checks green on 9d6abde6). K2 verified PR #3004 17868db2, scope ok, 9 pass; r1 review running. R2 fix pass dispatched. |
| 2026-12-07T23:45-08:00 | R3 verified PR #3005 0b7e0414, scope fif.ts + its test, 63 pass; r1 review running. K7 fix pass dispatched. Watch: worker saw the EDF concurrency test (5 requests vs cap 3) fail on base locally; file if seen again. |
| 2026-12-07T23:48-08:00 | K2 r1 in: 1 important 3 sugg; fix prompt queued |
| 2026-12-07T23:49-08:00 | R3 r1: critical regression on real MNE raws (partial after 8 MiB); lead ruling recorded; R3f queued ahead of K2f |
| 2026-12-07T23:52-08:00 | R1 PR #3006 6ed43903 opened (exact-range read added); r1 review running. Flaky concurrency test seen twice -> #3007 filed. R3 fix dispatched. K10 fix pass pushed 99c69dea (migration 0194, 16 mutations); r2 delta review running. K2f queued. |
| 2026-12-07T23:52-08:00 | Tick 23:52: 4 Codex fix passes live (K7, R2, R3, K2); reviews running on R1 r1 and K10 r2; K3, K4, K6, H2 wait for slots; disk 21 GiB free |
| 2026-12-07T23:53-08:00 | R2 fix pass pushed 60286620 (14 mutations, fixtures unchanged); r2 delta review running. K3 dispatched. |
| 2026-12-07T23:54-08:00 | K10 r2 delta: ready, 2 suggestions (migration CHECK, error wording); fix queued |
| 2026-12-07T23:54-08:00 | R2 r2: 12 false positives gone; 2 important (capitalized technical pairs, initials) + 1 sugg; final fix queued |
| 2026-12-07T23:55-08:00 | R1 r1: 2 critical (2,000 serial reads on long EDF+, false positives in a direct kind); rulings recorded; R1f queued |
| 2026-12-07T23:56-08:00 | K2 fixes verified at 71571bc6 (4 files, 31 pass, maxAge mutation fails); awaiting CI. R1 fix pass dispatched. |
| 2026-12-07T23:58-08:00 | K7 fix pass pushed a7a155b2 (11 findings, 551 pass); r2 delta review running. R2 round-2 fix dispatched. |
| 2026-12-08T00:00-08:00 | K3 PR #3008 d2115868: 26 test files only, 573 pass guarded; r1 review running. K10 r2 fixes dispatched. K2 CI 10 pending. |
| 2026-12-08T00:00-08:00 | K7 r2 delta: ready (5 reverts each fail). CI pending on #3003 and #3004. Scratch copy k7r2 left (rm denied; not retried). |
| 2026-12-08T00:01-08:00 | K3 r1 ready + 1 sugg; fix queued |
| 2026-12-08T00:04-08:00 | R2 final fixes 6fd8bc7d verified (4 files, 220 pass, fixtures unchanged); merge on green. K3 fix dispatched. |
| 2026-12-08T00:05-08:00 | R3 fixes fbabaf05: big_raw.fif 3 reads 137 KB complete (was partial); r2 delta review running. K6 dispatched. |
| 2026-12-08T00:06-08:00 | K10 r2 fixes 42b15f08 verified (migration CHECK + error wording, 109 pass); merge on green. K4 dispatched. |
| 2026-12-08T00:07-08:00 | K3 fix dab63ad8 verified. K7 CI shard 1 failed from the diff (old test pins Retry-After on serving_index_deferred); fix attempt 1 dispatched. |
| 2026-12-08T00:08-08:00 | R3 r2: tag cap counts skipped buffers (>5.5 h raws partial); 3 test/doc gaps; final fix queued |
| 2026-12-08T00:09-08:00 | R1 fixes 6049adae: 3 reads but 8.4 MB for 509/3600 records on long EDF+; r2 review asked to weigh cost and recommend a rule. R3 round-2 fix dispatched. |
| 2026-12-08T00:09-08:00 | K6 PR #3009 23e91bb5 verified (2 files, 6 pass); r1 review running. H2 dispatched. |
| 2026-12-08T00:09-08:00 | budget reset (daily): Agents today was 40 |
| 2026-12-08T00:09-08:00 | Daily budget reset at the first tick of 2026-12-08 (00:09); 12-07 ended at 40/40. The K6 review and H2 dispatch launched at 00:08 were charged to 12-08 (2). |
| 2026-12-08T00:10-08:00 | K7 CI test fix a7a6d967 verified. K6 suggestion fix dispatched. |
| 2026-12-08T00:13-08:00 | K2 #3004 squash-merged 5aa3efa1 (all green). K6 fix 83f06d5f verified. |
| 2026-12-08T00:14-08:00 | H2 PR #3011 dc0c094d: sent back in-round (test/heartbeat-registry.unit.test.ts:214 fails). |
| 2026-12-08T00:16-08:00 | H2 82edc77e verified (4 files, 14+69 pass); r1 review running. |
| 2026-12-08T00:17-08:00 | K10 #3000 squash-merged a1635aae. R3 final fixes 68536c7d verified (sleep_raw 6 reads 370 KB complete). WEB dispatched on website staging. |
| 2026-12-08T00:20-08:00 | H2 r1: private run links/paths would print in the public tracking issue; fix dispatched. Prod secret names checked (names only): GITHUB_APP_INSTALLATION_ID_NEMAR_ORG is set; Actions:read on nemar-db-backup shows on first check run. |
| 2026-12-08T00:23-08:00 | R2 #3002 merged 28f4006f; K3 #3008 merged 8b66fbce. K4 PR #3010 (integration-dev spread 1:59 measured, was 6-10 min); r1 review running. |
| 2026-12-08T00:24-08:00 | R1 CI: docs-anchors fails (kind-edf-annotation-name, note-annotations-partially-read missing on docs main). Not a code defect; DOCS step added, R3 will need it too. |
| 2026-12-08T00:24-08:00 | R1 r2: keep read rule; 1 imp (preflight note untested) 2 sugg (button global neutral, note copy); final fix dispatched. DOCS card written. |
| 2026-12-08T00:26-08:00 | H2 privacy fixes 91c7dbc6 verified (no run link or path for private repos; key without path). |
| 2026-12-08T00:26-08:00 | K7 #3003 squash-merged. K8 dispatched. |
| 2026-12-08T00:26-08:00 | K4 r1 ready; 2 comment suggestions (label projection, add measured line and command loop) dispatched. |
| 2026-12-08T00:29-08:00 | R1 final 1ea88090 verified. K4 comment fixes 54d9df7b. DOCS dispatched. |
| 2026-12-08T00:30-08:00 | K8 stopped at ADR 0072 gate (measured 2 stmts/GET); lead ruling; continuation dispatched; #2975 commented; O7 asked. |
| 2026-12-08T00:31-08:00 | K6 #3009 merged. R3 CI: docs anchors (expected) and DataCite 10 s timeouts (external, not the diff); one rerun after DOCS. |
| 2026-12-08T00:31-08:00 | K9 dispatched. WEB website#654 opened (9202 tests, 4 Playwright); r1 review running. DOCS stop ruled; continuing. |
| 2026-12-08T00:33-08:00 | WEB r1: partial availability object renders NaN; 3 sugg; fix dispatched. Merge with --subject to keep the marker out of staging history. |
| 2026-12-08T00:33-08:00 | DOCS docs#175 opened (3 anchors added, 3 reworded; anchor suite 31 pass, build 118 pages); r1 review running. |
| 2026-12-08T00:34-08:00 | Docs#175 r1: copy fixes routed to R3 (dispatched) and R1 (queued); docs regen + version note after. |
| 2026-12-08T00:37-08:00 | K8 PR #3012 (pinned GET 2->1 stmt, latest 3->2, 407 pass); review running. WEB fixes a202024e verified. R1 copy fix dispatched. |
| 2026-12-08T00:38-08:00 | R3 copy fix 8294ac01 (FIF read text names annotation blocks; 115+81 pass). |
| 2026-12-08T00:40-08:00 | K8 r1 ready; directory/missing-path count test added; pre-existing gap (withdrawn version still served) filed to 0.10.76. |
| 2026-12-08T00:41-08:00 | R1 copy fix dd972ac4. DOCS regen dispatched. |
| 2026-12-08T00:41-08:00 | H2 #3011 merged. website#654 merged to staging 5a16d03e (plain subject); website#646 closed by hand. |
| 2026-12-08T00:44-08:00 | DOCS regenerated e4b41669 (note present, no old wording); waits docs CI. |
| 2026-12-08T00:45-08:00 | K4 #3010 merged. K8 test fix f0c1cd46 verified (411 pass). |
| 2026-12-08T00:46-08:00 | docs#175 merged. R1/R3 fresh CI running on new heads (docs anchors now on main). K9 PR #3014 opened (no migration); r1 panel running. |
| 2026-12-08T00:51-08:00 | K9 r1 panel in: claim atomic; CLI message, old-CLI compat, clock compare, 4 missing tests; fix dispatched. |
| 2026-12-08T01:03-08:00 | K9 fixes 4805d097 (464+200+32 pass, 17 mutations); r2 delta running; worker noted an early fixture hit Resend (rejected) — r2 checks the committed tests stay on loopback. |
| 2026-12-08T01:04-08:00 | K8 #3012 merged. R1/R3 reruns started (anchor failures predate docs#175 merge). |
| 2026-12-08T01:06-08:00 | K9 r2 ready (network-guarded runs: no external host). 2 suggestions dispatched. Backend outbound network guard gap filed to 0.10.76. |
| 2026-12-08T01:10-08:00 | K9 final 468de903 verified (4 files, 15+47 pass). R1/R3 reruns nearly green. |
| 2026-12-08T01:18-08:00 | R1 #3006 and R3 #3005 merged. K9 conflict: base merge dispatched. R4 and R5 dispatched. |
| 2026-12-08T01:20-08:00 | R5 stop: ADR 0091 excludes FIF. Ruling recorded; continuation dispatched. |
| 2026-12-08T01:20-08:00 | K9 base merge 3db2defc (timings conflict only; 108+55 pass). |
| 2026-12-08T01:28-08:00 | R4 PR #3016 7eec0fae (constant_name, FIF-only wiring); r1 review running; docs anchor will be needed. |
| 2026-12-08T01:31-08:00 | R4 r1: critical anchor naming + 4 imp; rulings recorded; fix dispatched; DOCS2 step added. |
| 2026-12-08T01:31-08:00 | K9 CI red from the diff on 3db2defc; fix attempt 1 dispatched with job logs. |
| 2026-12-08T01:37-08:00 | R5 PR #3017 14f13e74 (ADR 0091 amended; 240 buffers 3 reads 185 KB; MNE readback ok); r1 panel running. |
| 2026-12-08T01:38-08:00 | K9 CI fix ade49cea verified: only test pins/expectations and one misrouted timing row changed. |
| 2026-12-08T01:43-08:00 | R4 fixes 44ee58c8 (21 mutations, 1253+285 pass); r2 delta running. DOCS2 dispatched. |
| 2026-12-08T01:44-08:00 | R5 r1 panel: critical birthday masking on upload; re-pull scope; MNE claim; test gaps. Fix dispatched. |
| 2026-12-08T01:46-08:00 | R4 r2: ID-field downgrade in mef3/snirf/eeglab; EDF stats before fold; remedy line. Last fix dispatched. |
| 2026-12-08T01:47-08:00 | BUDGET: Agents today reached 40/40; the R4 round-2 fix (dispatched in the same batch as the refused spend) is agent 41, over the limit without approval. No further dispatch until the owner answers O8. |
| 2026-12-08T04:05-08:00 | O8: limit 60. K9 #3014 merged. R4 final 1570278e. R5 fixes aba138fc; r2 running. docs#176 review running. H1 dispatched. |
| 2026-12-08T04:05-08:00 | Tick 04:05 (machine slept ~02:30-04:05). R4 waits docs#176. R5 raw-hash checkpoint failure unrelated to diff; rerun. H1 resumed. |
| 2026-12-08T04:06-08:00 | docs#176 merged. R4 rerun started. Reviewer's scratch worktree /private/tmp/.../scratchpad/wt left registered (its .git is not a gitdir file; not forced). |
| 2026-12-08T04:07-08:00 | R5 r2 ready (oracle reproduced byte for byte); ADR 0091 re-pull key sentence dispatched. |
| 2026-12-08T04:10-08:00 | R5 ADR sentence ef121a9b verified. |
| 2026-12-08T04:11-08:00 | H1 PR #3018 6f02b4a0 (303 pass, 14 mutations); r1 panel running. |
| 2026-12-08T04:15-08:00 | H1 r1 panel: ADR 0135 command-tree breach, --late hides unreadable, untested error exits; fix dispatched. |
| 2026-12-08T04:18-08:00 | R4 #3016 merged. |
| 2026-12-08T04:20-08:00 | H1 fixes e8a154f8 verified. |
| 2026-12-08T04:20-08:00 | R5 #3017 merged. |
| 2026-12-08T04:36-08:00 | H1 CI: help-tiers 15-group pin (from diff, fix dispatched); 'the review's statements on D1' 5 s timeout seen twice -> issue filed. |
| 2026-12-08T04:39-08:00 | H1 CI fix f1b32928 verified (1 test file). |
| 2026-12-09T11:57-08:00 | budget reset (daily): Agents today was 49 |
| 2026-12-09T11:57-08:00 | Tick 11:58 (resumed after 2026-12-08 sleep). H1 #3018 CI green, merged 3b1dc136. Owner 2026-12-09: run to GATE on own; only epic->dev merge needs owner. |
| 2026-12-09T11:58-08:00 | Epic PR #3025 opened (dev...epic clean, 0 behind). Seam review dispatched. |
| 2026-12-09T12:04-08:00 | Owner 2026-12-09: 11 fixed issues closed (#2997 #2987 #2990 #2993 #2828 #2829 #2827 #2991 #2792 #2753 #2811); #3019 #3007 moved to 0.10.75; manager owns closing the rest after 0.10.74 is live (POST). |
| 2026-12-09T12:21-08:00 | Seam review: ready-with-fixes. Owner 2026-12-09: R1 budget-cut annotations read partial; K8 scope (2->1 reads, no cache per ADR 0072) accepted. SEAM card dispatched (5 fixes). O5 already confirmed 2026-12-07; GitHub review records rejected (design: recorded in PR bodies). |
| 2026-12-09T12:34-08:00 | Docs PR #3026 merged to dev (rebase, 3 commits): epic ownership rule in .rules/git.md + AGENTS.md; every published dataset is live; Serena removed. Epic #3025 now 3 behind dev (docs only). |
| 2026-12-09T12:36-08:00 | SEAM PR #3027 c32de44d: 5 commits, gates pass, 5 revert checks. docs#177 regenerates anchor (incomplete-annotations-budget), anchor test 32/32. r1 review dispatched. |
| 2026-12-09T13:20-08:00 | SEAM #3027 merged 40695577 (CI: two apt infra failures rerun; anchor test needed docs#177 first). #2996 evidence posted (shard spread 70/89 s). |
| 2026-12-09T21:32-08:00 | Epic #3025 merged into dev (a5212b43) on owner approval; #2998 closed; POST started |
| 2026-12-09T21:38-08:00 | Owner: drive the post-release tasks too; added REL, WREL, P2996, P2776, P2804, P2869, P2900, P2976, P2975 |
| 2026-12-09T21:40-08:00 | Owner approved the post-release plan; REL started; changelog gap found |
| 2026-12-09T21:58-08:00 | #3028 changelog merged (7d16cc8e); release PR #3033 opened; filed #3029-#3032 for 0.10.75; dev Tests rerun of 2 flaky shards running |
| 2026-12-09T22:06-08:00 | Release review done; #3034 (date + #3026 credit) merged 52b4cabc; body updated; dev Tests a5212b43 green after rerun (#2996 run 1) |
| 2026-12-09T22:19-08:00 | #3033 full CI green on 4e4c8157c (e2e-upload apt rerun); #2637 docs-only noted in body; asked owner to merge |
| 2026-12-09T22:20-08:00 | Owner approved; #3033 merged into main 8b503f3f |
| 2026-12-09T22:27-08:00 | 0.10.74 live on production; release notes replaced with changelog; worktrees and branches cleaned |
| 2026-12-09T22:30-08:00 | #2996 closed; CLI 0.10.74 installed; ledger read; website#655 opened; remote branches pruned to 13 |
| 2026-12-09T22:40-08:00 | website#655 merged; prepare-release 48489105109 ok; website#656 opened; flaky perf gate noted on website#614 |
| 2026-12-09T22:51-08:00 | Owner approved; website#656 merged and live as 0.2.51; docs#174 privacy policy merged; review records posted on #635, #654 |
| 2026-12-09T23:06-08:00 | Owner approved umami#9 and observability#130 with a 6,400 limit; #131 reviewed (ready-with-fixes) |
| 2026-12-09T23:20-08:00 | nemar-umami#10 merged b2ced268; #9 closed; owner pull on nemarring requested |
