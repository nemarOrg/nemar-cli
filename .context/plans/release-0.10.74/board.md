# 0.10.74 close-out

<!--
manager-loop board: state only, history goes to the -log file beside it, specs to the plan and cards.
Write through the helper (manager_board.py set, tick, ask, propose, spend) and run `check` after any hand edit.
The owner owns Parity, Slots, and Budget limits: the manager proposes changes there, never makes them.
These are the defaults; the owner's approval of the plan accepts them.
Step states: outline (not dispatchable), todo, active, review, blocked, owner (waits on the owner), done, dropped.
In Steps and Questions, the first column holds each row's identifier (ID); in Steps, PR holds the pull request (PR) number.
-->

## Now

| Key | Value |
|---|---|
| Plan | plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2998-epic-0.10.74-closeout |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-09T11:58-08:00 |
| Next tick | 2026-12-09T12:28-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-07T23:17-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| simple | Haiku max | gpt-6-luna max | fastest coding model | brute-force, fully specified cards |
| implement | Opus medium | gpt-6.2-sol medium | balanced coding model | straightforward cards from a detailed plan, including computer use |
| hard | Opus high | gpt-6.2-sol xhigh | strong reasoning model | protocol, concurrency, security, contract work |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strongest model | manager, planning, design, first-level advice |
| frontier | Fable xhigh | gpt-6.2-astra xhigh | frontier model the owner names | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6.2-sol medium | strong reasoning model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | simple, implement, hard | 0 | gui, browser | owner 2026-12-07: no Claude implementers; reviews run outside slots on Opus medium |
| claude-opus | Claude | lead | 1 | gui, browser | |
| codex | Codex | simple, implement, hard, lead | 4 |  | owner 2026-12-07: implementers on Codex as much as possible; Sol medium (implement), Sol high (hard) |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 60 | 4 | daily | owner raised 40 -> 60 for 2026-12-08 (O8) |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| K1 | [#2997 doi enrich -y](cards/K1.md) |  | implement |  | codex | done |  | 2999 | r1 code+tests+errors: 0 crit/imp, 2 sugg fixed (9d6abde6); no r2 (fixes not substantial, diff verified) | 2026-12-07T23:22 | 3h | merged 0ad455a7 into epic |
| K2 | [#2987 preflight Range/If-Range](cards/K2.md) |  | implement |  | - | done |  | 3004 | r1 code+tests+errors: 1 important 3 sugg fixed (71571bc6); no r2 (small, diff verified, 31 pass) | 2026-12-08T00:20 | 3h | merged 5aa3efa1 into epic |
| K3 | [#2990 Miniflare starts](cards/K3.md) |  | implement |  | - | done |  | 3008 | r1 code+tests: ready, 1 sugg fixed (dab63ad8), manager verified (grep empty) | 2026-12-08T00:00 | 4h | merged 8b66fbce into epic |
| K4 | [#2996 integration-dev shards](cards/K4.md) |  | implement |  | - | done |  | 3010 | r1 code+comments: ready, 2 comment sugg fixed (54d9df7b) | 2026-12-08T00:45 | 3h | merged; #2996 asks two green dev runs after epic merge |
| K5 | [#2776 daily tick summary](cards/K5.md) |  | hard |  | codex | dropped |  |  |  | 2026-12-07T23:21 | 5h | stopped at diagnosis; prod read: 2026-12-08 daily row finished (650 calls/1,522 stmts); #2776 commented, closes after 3 finished dailies |
| K7 | [#2993 S3 403 is a refusal](cards/K7.md) |  | hard |  | - | done |  | 3003 | r1 panel 6 important 5 sugg fixed (a7a155b2); r2 delta ready, revert checks run | 2026-12-07T23:20 | 1d | merged into epic |
| K10 | [Record availability, ADR 0164](cards/K10.md) |  | hard |  | - | done |  | 3000 | r1 panel 4 imp 8 sugg fixed; r2 delta ready, 2 sugg fixed (42b15f08), manager verified | 2026-12-07T23:21 | 6h | merged a1635aae into epic; owner step: remeasure pre-0181 mirrors |
| R1 | [#2827 EDF+ annotations](cards/R1.md) |  | implement |  | - | done |  | 3006 | r1 2 crit 3 imp fixed; r2 1 imp 2 sugg fixed (1ea88090), manager verified | 2026-12-08T00:05 | 6h | merged into epic |
| R2 | [#2828 unknown keys](cards/R2.md) |  | implement |  | - | done |  | 3002 | r1 3 imp 2 sugg fixed; r2 2 imp 1 sugg fixed (6fd8bc7d), manager verified diff + 220 pass | 2026-12-07T23:40 | 4h | merged 28f4006f into epic |
| R3 | [#2829 FIF trailing blocks](cards/R3.md) |  | hard |  | - | done |  | 3005 | r1 1 crit 4 imp 2 sugg fixed; r2 1 imp 3 sugg fixed (68536c7d), manager verified, 81 pass | 2026-12-07T23:58 | 6h | merged into epic |
| K6 | [the queue-limit refusal names only flags the command has (#2](cards/K6.md) |  | implement |  | - | done | K1 | 3009 | r1 code+tests: ready, 1 sugg fixed (83f06d5f), manager verified | 2026-12-08T00:40 | 2h | merged into epic |
| K8 | [one file GET does not cost a D1 read each time (#2975)](cards/K8.md) |  | hard |  | - | done | K7 | 3012 | r1 code+tests+errors: ready, 1 test sugg fixed (f0c1cd46), manager verified | 2026-12-08T00:45 | 1d | merged into epic; #2975 stays open for O7 |
| K9 | [publish start and screen are safe to repeat (#2792)](cards/K9.md) |  | hard |  | - | done | K6 | 3014 | r1 panel 5 imp 3 sugg fixed; r2 ready, 2 sugg fixed (468de903), manager verified | 2026-12-08T01:05 | 1d | merged into epic |
| R4 | [a name identical across every subject is its own finding kin](cards/R4.md) |  | implement |  | - | done | R1,R2,R3 | 3016 | r1 1 crit 4 imp 1 sugg fixed; r2 1 imp 1 sugg 1 nit fixed (1570278e), manager verified | 2026-12-08T01:20 | 6h | merged into epic |
| R5 | [FIF measurement dates move to 1 January on first import (#28](cards/R5.md) |  | hard |  | - | done | R3 | 3017 | r1 panel 1 crit 6 imp 5 sugg fixed; r2 ready, 1 sugg fixed (ef121a9b), manager verified | 2026-12-08T01:20 | 1d | merged into epic |
| H1 | [an admin CLI read of the heartbeat ledger](cards/H1.md) |  | implement |  | - | done | K9 | 3018 | r1 panel 3 imp 2 sugg fixed (e8a154f8); no r2: ADR/test diff verified by manager (groups-only test restored, heartbeats a group), 315+4 pass | 2026-12-08T02:30 | 3h | merged 3b1dc136 into epic |
| H2 | [db-backup heartbeat source](cards/H2.md) |  | implement |  | - | done |  | 3011 | r1 code+tests+errors: 2 imp (private links/paths) 1 sugg fixed (91c7dbc6); no r2: 13-line src diff verified by manager, 73+14 pass | 2026-12-08T01:05 | 2h | merged into epic |
| WEB | [the dataset page states availability up front (website#646)](cards/WEB.md) |  | implement |  | - | done | K10 | 654 | r1 1 imp 3 sugg fixed (a202024e), manager verified | 2026-12-08T00:35 | 1d | website#654 merged to staging 5a16d03e; website#646 closed; ships with website 0.2.51 after nemar-cli 0.10.74 |
| GATE | Seam review, epic to dev |  | lead |  | claude-opus | done | K1,K2,K3,K4,K5,K6,K7,K8,K9,K10,R1,R2,R3,R4,R5,H1 | 3025 | seam: ready-with-fixes; all fixed in #3027 or recorded; record on #3025 | 2026-12-09T11:58 | 1d | merged by owner approval: a5212b43 (2026-12-10); #2998 closed |
| DOCS | [Docs anchors for new screen kinds](cards/DOCS.md) |  | implement |  | - | done | R1 | docs#175 | r1 comments: 2 imp 2 sugg fixed (copy at source + 0.10.74 note, e4b41669), manager verified | 2026-12-08T00:55 | 2h | docs#175 merged to docs main |
| DOCS2 | Docs anchor kind-constant-name (nemarOrg/docs) |  | implement |  | - | done | R4 | docs#176 | r1 comments: ready (generator output identical at 1570278e) | 2026-12-08T02:05 | 1h | docs#176 merged |
| POST | Close remaining milestone issues once 0.10.74 is live on main |  | lead |  | claude-opus | active | GATE |  |  | 2026-12-09T21:32-08:00 | 7d | driven through REL, WREL and the P* steps |
| SEAM | [Seam review fixes](cards/SEAM.md) |  | hard |  | codex | done | H1 | 3027 | r1: 1 imp 2 sugg fixed (ce538622) + ADR 0153 amendment by lead (ced88f6d); no r2 (small, lead read diff); record posted on PR | 2026-12-09T12:40 | 4h | merged 40695577 into epic; docs#177 merged first (anchor test reads docs main) |
| REL | release PR dev to main (0.10.74) |  | lead |  | claude-opus | done | GATE | 3033 | release review: ready-with-fixes, 0 crit/imp; 4 suggestions fixed (#3034, PR body) | 2026-12-09T21:38-08:00 | 2d | live: v0.10.74 deployed 06:21Z (migration 0194, /health 0.10.74); notes replaced; no screen in window; owner signs deploy/v0.10.74 |
| WREL | website 0.2.51 to production (website#654) |  | lead |  | claude-opus | done | REL | website#656 | release review: ready-with-fixes, 0 crit; privacy policy (docs#174), follow-ups filed, records posted; #655 r1 1 moderate 1 nit fixed | 2026-12-09T22:27-08:00 | 1d | live 2026-12-10 06:48Z (version.json 0.2.51, c70df028); docs#174 merged with it; follow-ups nemar-umami#9, nemar-observability#130 |
| P2996 | #2996 two green dev runs, shards within 2 min |  | lead |  | claude-opus | done | GATE |  |  | 2026-12-09T21:38-08:00 | 3d | closed 2026-12-10 (83 s, 76 s spreads) |
| P2776 | #2776 three finished daily ticks on 0.10.74, D1 count vs 1,000 |  | lead |  | claude-opus | active | REL |  |  | 2026-12-10T14:52-08:00 | 4d | batch counts as one query (CF docs); measure is d1_calls; 740/1000 on 12-10; close after 12-11..13 ticks on 0.10.74 stay clear |
| P2804 | #2804 G2b ledger: QB4 default applied, db-backup source live |  | lead |  | claude-opus | done | REL |  |  |  | 2d | closed 2026-12-10; db-backup ok, QB4 default applied; #3048 filed (false late in list) |
| P2869 | #2869 restore cohort + re-measure each mirror |  | lead |  | claude-opus | owner | WREL |  |  |  | 7d | plan posted on #2869: owner D1 cohort read, restore 5 on00 mirrors (upstream_403), content-recovery --apply --version v1.0.0 each; then PR updating withdrawn-datasets.json |
| P2900 | #2900 canary against real S3, then #2719 uncapped import |  | lead |  | claude-opus | owner | REL |  |  |  | 7d | no part-uploaded 11-100 MiB source on openneuro.org; plan on #2900 uses a nemar nm099999 source; owner runs canary; then #2719 count, one apply, uncapped import |
| P2976 | #2976 nm000228 repair: annex sourcedata/BRIS .eeg |  | lead |  | claude-opus | owner | REL |  |  |  | 7d | annex fix already on main (d4f6da7); owner: nemar dataset release nm000228 --type patch; then curl check v1.1.1; #3049 filed (4xx not 502) |
| P2975 | #2975 O7 answer, re-milestone the 429 bound |  | lead |  | claude-opus | done | REL |  |  |  | 2d | moved to 0.10.75 with the cache direction |
| PEV | website events follow-ups: observability#130 (6,400 limit, panels), umami#9 (pusher) |  | lead |  | claude-opus | active | WREL | observability#131 | #131 r1 ready-with-fixes fixed (deployed 07:10Z); #10 r1 ready-with-fixes (1 imp, 3 sugg) fixed | 2026-12-09T23:06-08:00 | 3d | owner pulled /opt/nemar-umami on nemaring 2026-12-10 ~22:25Z; I check website series on dashboard after the 23:07Z push; after 2026-12-12 verify 9 events have Dec 11 counts |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| O5 | - | Does the nemarOrg App installation have Actions: read on nemarOrg/nemar-db-backup? (QB2 (a); H2 waits) | Yes (Recommended) / No: grant it / No: use (b) | none | 2026-12-10T17:00 | closed | Yes: nemar-bot installed org wide (permission confirmed by the first check run) (owner, 2026-12-07T23:28-08:00) |
| O6 | - | #2720: readers shipped in 0.10.71 (#2721); defacing check and all-of-OpenNeuro scope did not. Move to a later milestone? | Move to 0.10.80+ (Recommended) / Keep in 0.10.74 | none | 2026-12-09T17:00 | closed | Split: #2720 defacing check, #3001 all of OpenNeuro (depends on #2720); both 0.10.80 (owner, 2026-12-07T23:29-08:00) |
| O7 | - | #2975: after 0.10.74 halves D1 reads per download, add a per-client concurrency bound on the data host (429 with Retry-After) in a later milestone? | Yes, plan it for 0.10.76 (Recommended) / Only if overloads recur after 0.10.74 / No | none | 2026-12-10T17:00 | closed | Superseded by the owner decision on #2975 (2026-12-10): cache instead of throttling; #2975 moved to 0.10.75 |
| O8 | - | Agents today is at 40 of 40 (one over, the R4 round-2 fix already running). About 10 more agents finish 0.10.74 (R5 and R4 reviews, DOCS2, H1, seam review). Raise today's limit? | Raise to 60 for today (Recommended) / Pause until the daily reset / Raise only for reviews | none | 2026-12-08T12:00 | closed | Raise to 60 today (Recommended) (owner, 2026-12-08T04:04-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| codex-K7 | implementer | codex | gpt-6.2-sol xhigh | K7 | 2026-12-07T23:21 | done (PR #3003 bf79eb3a) |
| codex-K10 | implementer | codex | gpt-6.2-sol xhigh | K10 | 2026-12-07T23:21 | done (PR #3000 f5fcf284) |
| codex-K5 | implementer | codex | gpt-6.2-sol xhigh | K5 | 2026-12-07T23:21 | done (no PR, diagnosis) |
| codex-K1 | implementer | codex | gpt-6.2-sol medium | K1 | 2026-12-07T23:21 | done (PR #2999 a9120680) |
| review-K1 | reviewer | - | opus medium | K1 | 2026-12-07T23:40 | done |
| codex-R2 | implementer | codex | gpt-6.2-sol medium | R2 | 2026-12-07T23:40 | done (PR #3002 53a0267e) |
| codex-R3 | implementer | codex | gpt-6.2-sol xhigh | R3 | 2026-12-07T23:58 | done (PR #3005 0b7e0414) |
| codex-R1 | implementer | codex | gpt-6.2-sol medium | R1 | 2026-12-08T00:05 | done (PR #3006 6ed43903) |
| codex-K2 | implementer | codex | gpt-6.2-sol medium | K2 | 2026-12-08T00:20 | done (PR #3004 17868db2) |
| codex-K3 | implementer | codex | gpt-6.2-sol medium | K3 | 2026-12-08T00:00 | done (PR #3008 d2115868) |
| codex-K6 | implementer | codex | gpt-6.2-sol medium | K6 | 2026-12-08T00:40 | done (PR #3009 23e91bb5) |
| codex-K4 | implementer | codex | gpt-6.2-sol medium | K4 | 2026-12-08T00:45 | done (PR #3010 bc11b181) |
| codex-H2 | implementer | codex | gpt-6.2-sol medium | H2 | 2026-12-08T01:05 | done (PR #3011 91c7dbc6) |
| codex-WEB | implementer | codex | gpt-6.2-sol medium | WEB | 2026-12-08T00:35 | done (website#654 1663001f) |
| codex-K8 | implementer | codex | gpt-6.2-sol xhigh | K8 | 2026-12-08T00:45 | done (PR #3012 2fed6cb3) |
| codex-DOCS | implementer | codex | gpt-6.2-sol medium | DOCS | 2026-12-08T00:55 | done (docs#175 942c658) |
| codex-K9 | implementer | codex | gpt-6.2-sol xhigh | K9 | 2026-12-08T01:05 | done (PR #3014 ed548a86) |
| codex-R4 | implementer | codex | gpt-6.2-sol medium | R4 | 2026-12-08T01:20 | done (PR #3016 7eec0fae) |
| codex-R5 | implementer | codex | gpt-6.2-sol xhigh | R5 | 2026-12-08T01:20 | done (PR #3017 14f13e74) |
| codex-H1 | implementer | codex | gpt-6.2-sol medium | H1 | 2026-12-08T02:30 | done (PR #3018 6f02b4a0) |
| review-GATE | reviewer | - | opus medium | GATE | 2026-12-09T12:05 | done (ready-with-fixes: 4 imp, 5 moderate) |
| codex-SEAM | implementer | codex | gpt-6.2-sol xhigh | SEAM | 2026-12-09T12:40 | done (PR #3027 c32de44d) |
| review-SEAM | reviewer | - | opus medium | SEAM | 2026-12-09T13:30 | done |
| codex-SEAM-r1 | implementer | codex | gpt-6.2-sol xhigh | SEAM | 2026-12-09T13:45 | done (ce538622) |
