# 0.10.75 (epic #3099): log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-12T16:04-08:00 | Billing #3073: stopgap Actions budget now; card D1 moves dispatch to the App webhook; no Hallu runner | owner |  |
| 2026-12-12T16:04-08:00 | 0.10.75 ships at milestone end, not early | owner |  |
| 2026-12-12T16:04-08:00 | Compute in scope: np#188 chain, np#178, #3066 #2775 #3038, np CI flakes and duration | owner |  |
| 2026-12-12T16:04-08:00 | External PRs #3074-#3096 are 0.10.76; strategy review (Opus xhigh) reported to owner; be responsive, no deep changes for ones that do not fit, take robustness lessons | owner |  |
| 2026-12-12T16:04-08:00 | App key rotation deferred by owner (minimal risk) | owner |  |
| 2026-12-12T16:24-08:00 | Plan approved as written | owner |  |
| 2026-12-12T16:24-08:00 | Q1: full ruleset whatever the check; BIDS exemption is for the import only | owner |  |
| 2026-12-12T16:24-08:00 | #3074 #3081 #3096 into 0.10.75 with ADR 0139 amendment; EEGDash backend decided later after a brief | owner |  |
| 2026-12-12T18:03-08:00 | Owner: this session is both lead and manager; judgment calls recorded with decide | owner |  |
| 2026-12-12T18:07-08:00 | Lead: K2/K3 ship under resolver license-lineage/8 (cache keyed on version); K2 review asks for the bump | lead |  |
| 2026-12-12T18:09-08:00 | Lead: H1 r1 12 findings all accepted; purge-by-URL unverified -> add caches.default.delete belt, staging purge check stays a REL gate, TTL to minutes if it fails; fix round on claude-worker Opus high since Codex slots full and H1 is on the critical path | lead |  |
| 2026-12-12T18:10-08:00 | Lead: InC/1.0 dropped only beside a license granted by the holder; kept beside cc0/pddl (lineage other, admin decides). K3 review asks #3081 to exclude cc0 and pddl; first of K2/K3 to merge bumps RESOLVER_VERSION to license-lineage/8 | lead |  |
| 2026-12-12T18:11-08:00 | Lead: M4 rewritten (import half: unread-and-nothing-found FIF copied unchecked, public counts attestation, admin list in D1; known identifiers still refuse); M4b added (mirror auto-ack covers attested FIF by count, no other reader short) | lead |  |
| 2026-12-12T18:14-08:00 | Lead: ADR numbers not pre-assigned; next free at PR open (index test forbids gaps). M6 takes 0180 now | lead |  |
| 2026-12-12T18:19-08:00 | Lead: preamble gains 'never run Wrangler/cfman or a D1 migration replay, even locally' after M3 and M7 started local replays | lead |  |
| 2026-12-12T18:22-08:00 | Lead: advisor M4/M4b edits 1-9 all applied (unchecked = corrupt\|person-field-unread with no tags; read-failed refused; first imports only; record before push via guarded UPDATE; attestation in README; ack covers fif partial<=total, failed 0, others clean) | lead |  |
| 2026-12-12T18:24-08:00 | Lead: when Codex slots are full, implement work (cards and fix rounds) runs on claude-worker at Opus medium per the board's Slots | lead |  |
| 2026-12-12T18:28-08:00 | Lead: M3 detector: shared-digest words excluded, cap per subject; token lowercased and joined across _/-; month/day names excluded; copy deviation accepted | lead |  |
| 2026-12-12T18:31-08:00 | Lead: S3 daily check evaluates at now; list and weekly report at stored pull time within the freshness window | lead |  |
| 2026-12-12T19:02-08:00 | Lead: a PATH wrapper that only makes git-annex exit non-zero is accepted failure injection on an error path (no business logic replaced) | lead |  |
| 2026-12-12T19:05-08:00 | Lead: flake soaks under synthetic load run one at a time; F2's soak reruns after F3 ends, with no other soak running | lead |  |
| 2026-12-12T19:18-08:00 | Lead: tag purge (quality views) also requires success true in the purge response, same rule as purge by URL | lead |  |
| 2026-12-12T19:26-08:00 | Lead: zarr drift requeues capped at 10 per pass; owner may run find_source_drift.py on Hallu before deploy to see the count | lead |  |
| 2026-12-12T19:30-08:00 | Owner: Agents today limit raised to 80 for 2026-12-12 only (resets to 60 tomorrow) | owner |  |
| 2026-12-12T19:34-08:00 | Lead: synthetic load in soaks capped at 2x cores; F3 allowed to 20:15; new Codex dispatches held while it loads | lead |  |
| 2026-12-12T19:51-08:00 | Lead: M4 scope adds the copy-phase failed-key log and prepare path log (counts only publicly; detail under --local or the admin record) and NEMAR_WEBHOOK_TOKEN on the Prepare step, with a paired .github PR merged first | lead |  |
| 2026-12-12T20:04-08:00 | Lead: production sandbox band xx000001-xx089999 is treated like nm under central dispatch (dispatch + Actions off); only dev-owned repos skipped; D3 sweep follows the same rule | lead |  |
| 2026-12-12T20:05-08:00 | Lead: in a public prepare run, Prepare prints no raw upstream/tool text; one redaction helper emits class words and counts; detail only under --local; last_error gets class words only | lead |  |
| 2026-12-12T20:07-08:00 | Lead: F2 accepted on the timeout cause; the Miniflare migration-replay assertion is a separate flake filed for 0.10.76 | lead |  |
| 2026-12-12T20:22-08:00 | Lead: nm099999 keeps its shim exemption under central mode (standing E2E fixture); a cancelled or timed_out central check is redispatched by the sweep with the per-request backoff | lead |  |
| 2026-12-12T20:25-08:00 | Lead: nemarDatasets/.github#181 (M4 workflow) merges at release after the Worker deploy and CLI publish, never with the epic, because it is live on merge | lead |  |
| 2026-12-12T21:35-08:00 | Owner: Agents today limit 120 (2026-12-12); standing rule: PR reviews and review-fix rounds do not count toward the agent limit | owner |  |
| 2026-12-12T21:41-08:00 | Lead: an unchecked git-held FIF is annexed unchanged (never left a git blob, ADR 0060); copy 403 recovery keys on a fixed class word; record post guarded on the running attempt | lead |  |
| 2026-12-13T00:11-08:00 | Owner Q9: engine tolerance now. Lead design (card P2b): declared FLOOR_ENGINE_EQUIVALENTS entry for the 172b4d48 engine under the new pin; per-recording replay stays the guard; both engines in lineage; proof by released replay on Linux CI; ADR 0002 in nemar-process | owner |  |

## Log

| Time | Event |
|---|---|
| 2026-12-12T16:10-08:00 | O1 done: owner raised Actions+Packages budgets; reran nm001442 nm000994 nm001130 nm001287 nm000610 dispatches, central run-bids-validation started |
| 2026-12-12T16:30-08:00 | Posted replies on contributor PRs #3074-#3096 (owner Q4); closed #3088 #3089; milestoned 0.10.75 (#3074 #3081 #3096) and 0.10.76 (rest); filed #3100-#3104 robustness follow-ups |
| 2026-12-12T18:05-08:00 | dispatched M3 M5 M6 M7 on Codex (model and effort confirmed from rollouts) |
| 2026-12-12T18:06-08:00 | H1: #3035 retargeted to epic, own review r1 panel of 2 started; K1: #3074 retargeted to epic, review waits for a slot; X1 page published for owner |
| 2026-12-12T18:12-08:00 | A1 #3107 merged into epic (6a68c13); K2 #3096 retargeted to epic |
| 2026-12-12T18:13-08:00 | proposal P1 opened: 0.10.76 card: stale zarr conversion sweep (record start, treat silent conversion as retryable failure) from Z2 |
| 2026-12-12T18:13-08:00 | tick 1 end: Codex M3 M5 M6 M7 running; H1 fix round, K1 review, M4 advisor running; Z2 diagnosed |
| 2026-12-12T18:15-08:00 | M5 delivered #3108 + .github#180, review started; M6 #3109 r2 renumber; M2 dispatched; K1 test asked of contributor |
| 2026-12-12T18:15-08:00 | M7 delivered #3110 (156 backend tests pass); r2 ADR renumber dispatched |
| 2026-12-12T18:17-08:00 | M5 r1 review: 0 critical, 4 accepted, fix round queued; M7 review started |
| 2026-12-12T18:24-08:00 | M6 r1 review in; fix queued. Queue for Codex: M7-r3, M6-r3 |
| 2026-12-12T18:24-08:00 | M6 fix on Claude; M7 fix on Codex; M3 ready, review started |
| 2026-12-12T18:25-08:00 | M5 r1 fixes pushed (f54d0b4); S2 dispatched on Codex |
| 2026-12-12T18:27-08:00 | Z1 delivered #3113 with ruff gate failing; sent back. #2292 addendum: best-effort terminal callback |
| 2026-12-12T18:28-08:00 | M7 #3110 merged (df10f05); M3 r1 review: fix round dispatched; M6 told to take ADR 0181 |
| 2026-12-12T18:31-08:00 | Z1 ruff: base had 9 errors, branch 4, no CI ruff on scripts/zarr: accepted, review queued; S2 #3115 delivered, review queued; F2 F3 dispatched |
| 2026-12-12T18:33-08:00 | M6 r1 fixes pushed decfa58; r2 delta review started |
| 2026-12-12T18:47-08:00 | M6 #3109 merged (ADR 0181); M8 now unblocked |
| 2026-12-12T18:55-08:00 | M5 merged (.github#180 then #3108); epic merged into idle card branches; busy ones merge on next round |
| 2026-12-12T19:05-08:00 | F2 #3119 delivered; soak invalid (concurrent F3 load); C1 #3120 delivered; M8 dispatched |
| 2026-12-12T19:14-08:00 | M8 #3121 and F4 #3122 delivered (F4 gates unmet under load); P5 P6 dispatched; P4 soak waits for F3 |
| 2026-12-12T19:17-08:00 | M2 #3114 merged; M4 waits only on H1 |
| 2026-12-12T19:21-08:00 | M3 #3111 merged; worktrees now created --no-track (an epic-tracking upstream refused a push) |
| 2026-12-12T19:24-08:00 | S2 #3115 merged; #3123 filed |
| 2026-12-12T19:27-08:00 | Correction: Started times written 2026-12-12 21:00-23:55 were ahead of the clock; real time at this entry is 19:27 PST |
| 2026-12-12T19:38-08:00 | F1 #3124 delivered; Codex dispatch held while host load ~1000 (F3 soak) |
| 2026-12-12T19:41-08:00 | H1 #3035 merged; D1, H2, M4 unblocked (M1 waits on D1) |
| 2026-12-12T19:44-08:00 | C1 #3120 merged |
| 2026-12-12T19:46-08:00 | S3 #3117 and Z1 #3113 merged |
| 2026-12-12T19:46-08:00 | Z1 S3 merged; H2 dispatched; M8 last fixes; F1 review; P5 np#189 delivered (CI green except recipes pending) |
| 2026-12-12T19:50-08:00 | M8 #3121 merged |
| 2026-12-12T19:50-08:00 | M8 merged; F1 fix round; F3 review |
| 2026-12-12T19:52-08:00 | M4 stopped at public-log condition; lead widened scope, r2 dispatched; F3 review: fix round; shard rebalance item on #3099 |
| 2026-12-12T20:00-08:00 | F3 #3118 merged |
| 2026-12-12T20:01-08:00 | F3 merged; D1 #3127 delivered (switch ships 0), review panel started; S1 dispatched |
| 2026-12-12T20:05-08:00 | H2 #3126 merged |
| 2026-12-12T20:07-08:00 | F1 #3124 merged; F2 soak result recorded, review running |
| 2026-12-12T20:13-08:00 | F4 gate blocked by host load; S1 #3129 delivered, review running; budget 79/80, last slot reserved for D1 r2 |
| 2026-12-12T20:15-08:00 | S1 review: fix queued for budget reset; P5 tallies complete, merging |
| 2026-12-12T20:19-08:00 | F2 #3119 merged (soak 20/20) |
| 2026-12-12T20:25-08:00 | M4 delivered #3130 + .github#181 (27 mutations); review after reset |
| 2026-12-12T20:26-08:00 | D1 r2 review: fix queued for reset |
| 2026-12-12T20:58-08:00 | P5 np#189 merged to dev; np#27 #39 #157 closed |
| 2026-12-12T20:59-08:00 | P6 np#190 delivered (4 mutations caught) |
| 2026-12-12T21:36-08:00 | Owner raised limit to 120; reviews/fixes free. Dispatched F4 rerun, D1 and S1 fixes, M4 panel, P6 review |
| 2026-12-12T21:39-08:00 | M4 r1 tests/comments: 5 imp + 5 sugg |
| 2026-12-12T21:39-08:00 | P6 review converged (np#191 filed); P1 review started |
| 2026-12-12T21:40-08:00 | P6 fix pushed; K2 review started |
| 2026-12-12T21:40-08:00 | S1 #3129 merged |
| 2026-12-12T21:41-08:00 | K2 review: changes asked of contributor; M4 r1 fix round dispatched |
| 2026-12-12T21:44-08:00 | P1 review: fix round; K3 retargeted + asked |
| 2026-12-12T22:23-08:00 | P6 np#190 merged to dev; np#120 closed |
| 2026-12-12T22:31-08:00 | P1 np#188 blocked by code-owner rule; asked owner (Q8) |
| 2026-12-12T23:59-08:00 | Owner merged np#188; #182 #186 closed as carried; P3 dispatched; P2 and P7 reviews started |
| 2026-12-13T00:01-08:00 | budget reset (daily): Agents today was 81 |
| 2026-12-13T00:01-08:00 | New day 2026-12-13: daily budget reset (limit 120 kept); P2 fix round running |
| 2026-12-13T00:02-08:00 | P7 review: fixes running; merges gated on D5P and D4 |
| 2026-12-13T00:07-08:00 | proposal P2 opened: Move P7 (docs#178, website#657) to 0.10.76 unless D5P lands in 0.10.75 |
| 2026-12-13T00:07-08:00 | P7 fixes pushed; blocked on D5P/D4 |
| 2026-12-13T00:09-08:00 | Q9: P2 pin vs floor_engine_differs (every old-pin floor refused under new pin); detail in P2 report |
| 2026-12-13T01:09-08:00 | P2b report in: np#178 head 2003287, Linux released replay green (run 49088110291), review r1 dispatched |
| 2026-12-13T01:09-08:00 | D1 #3127 squash-merged into epic (6b157d2); keeps ADR 0182, M4 renumbers to 0183 |
| 2026-12-13T01:10-08:00 | Dispatched M1, D3, D2 (Codex medium) and P4 soak (Codex high) after D1 merge |
