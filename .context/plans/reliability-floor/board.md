# G2 reliability floor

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
| Plan | plan-g2b.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2804-epic-heartbeat-ledger |
| Manager id | g2-reliability-floor |
| State | stopped |
| Cadence | Headless ticks, at most 10 minutes between checks |
| Last tick | 2026-12-04T10:00-08:00 |
| Next tick | - |
| Stop when | Epic-to-dev PR reviewed and green, remaining work waits on owner or lead, or 2026-12-05 11:30 PST |
| Created | 2026-12-03T15:59-08:00 |
| Handoff | G2b ready at #2863, reviewed and green on 14825b71. Docs#167 at 3b020947 is a verified draft for the release. Lease released to the lead. |
| Epic gate | Merge dev, renumber heartbeat migration to 0184 if free, update references, wire OpenNeuro 15,45 trigger, remove stale ADR 0161 TOLERATED_GAPS entry if present, then seam review. |
| Merge hold | Clear. Final epic PR Tests 47391089919 and push Tests 47391056345 both completed/success at 14825b71. |
| Seam prep | Dev 175750bd. Merge simulation with final B7 found six conflicts including admin route inventory. 0184 free on dev and known open epic refs. Gate and admin-docs draft ready after B7. |
| #2776 evidence | 1,101 is a sum of stated 30-minute tick bounds, with 13 of 17 jobs unstated. See #2776 comment 7403858879. Actual production counts await the post-release ledger. |
| Release placement | G2b plan milestone 0.10.74. Lead assigned final PR #2863 to 0.10.71 if it reaches dev before the cut. Release placement and live follow-ups belong to lead. |
| Open after release | Keep #2804 open for QB2 private backup read path, QB4 host cron inventory and wiring. Lead verifies first watcher run and production D1 counts. #2160 broader work stays open. |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| worker-light | Haiku max | gpt-6-luna max | cost-efficient coding model | clear, repeatable cards from a fully specified brief |
| worker | Opus medium | gpt-6.2-sol medium | balanced coding model | routine cards from a detailed plan |
| worker-hard | Opus high | gpt-6.2-sol xhigh | balanced reasoning model | protocol, concurrency, security, contract work |
| lead | Opus high | gpt-6.2-sol xhigh | strong reasoning model | default for planning, design, first-level advice |
| frontier | Fable | gpt-6.2-astra xhigh | strongest model | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6-luna max | balanced coding model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | worker-light, worker, worker-hard | 1 |  | owner amendment 2026-12-04: 1 of the 2 implementer slots (B2 and B5 were dispatched here before it); no GUI or computer use |
| claude-opus | Claude | lead | 1 | | advisor consults (Opus high, or Fable when the owner asks) |
| codex | Codex | worker-light, worker, worker-hard, lead | 1 |  | owner amendment 2026-12-04: implementers split with claude-worker (2 total); recipe: platforms.md Codex worker |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 50 | 24 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 0 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 3 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A0 | [P1 correlation: production reads](reads/A0-production-reads.md) |  | lead |  |  | blocked |  |  |  |  | 1d | Owner via lead: R5 Time Travel confirmed; R1/R2/R4 pending. R3 log window expired at 12:00 UTC, leaving pre-0.10.68 bursts unconfirmed. |
| AC | Advisor consult on A2 design and write retries |  | lead |  | claude-opus | done |  |  |  | 2026-12-03T16:05 | 2h | ruling applied to card A2 |
| A1 | [ADR 0004 amendment and daily backup with retries](cards/A1.md) |  | worker |  | claude-worker | done |  | 2761 | r1 code+docs+tests 4 important 5 sugg fixed (Status-form sub-point rejected: test); r2 delta 1 sugg fixed | 2026-12-03T16:06 | 1d | Merged 06e4912f into G2a. nemar-db-backup#6 merged f98e68fd by lead. Backup retention Q1 and side-by-side restore Q2 remain open. |
| A2 | [D1 guard at the binding, 503 + Retry-After](cards/A2.md) |  | worker-hard |  | claude-worker | done | AC | 2769 | r1 panel: 3 important test gaps + 14 sugg fixed, 2 rejected with reason; r2 delta ready, 2 sugg fixed (0cccf10d) | 2026-12-03T16:41 | 1.5d | merged b243cbce into epic (rerun after German-locale infra failure: 21 pass, 5 skipped) |
| A5 | [CLI waits out 503 Retry-After on idempotent GET](cards/A5.md) |  | worker |  | claude-worker | done |  | 2778 | r1 panel: 3 important 6 sugg fixed; r2 delta ready, 2 sugg fixed (307ab0b2) | 2026-12-03T16:16 | 1d | merged 5265c97b into epic (21 pass, 5 skipped) |
| A3 | [Per-message queue failures in the error record (#2672)](cards/A3.md) |  | worker |  | claude-worker | done | A2 | 2789 | r1 panel: 1 important type error + 5 untested paths + 2 medium ADR + 7 low fixed, 1 rejected (shared index row); r2 delta ready | 2026-12-03T20:41 | 1d | merged 43f18744 |
| A4 | [One stated per-invocation budget (#2591)](cards/A4.md) |  | worker |  | claude-worker | done |  | 2777 | r1: 1 critical 4 important 4 sugg fixed; r2: tick-row finding rejected (settle pass runs only in week mode, daily tick); clarifying sentence added | 2026-12-03T17:25 | 1d | merged f1188596 into epic (rerun after infra and an unrelated 5 s timeout: 21 pass, 5 skipped) |
| AS | G2a seam review and epic-to-dev PR |  | reviewer |  | claude-opus | done | A1,A1b,A2,A3,A4,A4b,A5,A6 | 2800 | seam r1: 3 important 5 sugg, all fixed (A7 #2802, docs#161, records); seam r2: ready | 2026-12-04T00:20 | 1d | #2800 merged into dev as 3ea42b71 by the lead; #1508 #2124 #1995 #2672 #2591 closed with receipts; #2698 #2475 held for the reads |
| A6 | [A 5xx never leaves cacheable (#2698 tail)](cards/A6.md) |  | worker |  | claude-worker | done | A2 | 2788 | r1 code+errors+tests: 2 minor fixed (no-store on every 5xx; comment); no r2 (fixes not substantial, diff verified by manager) | 2026-12-03T20:41 | 0.5d | merged 50650291 |
| A1b | [Daily export skips MeSH derived tables](cards/A1b.md) |  | worker |  | claude-worker | done | A1 | 2785 | r1 code+tests+errors+comments: 2 medium 7 low fixed; r2 delta ready, 1 wording + 1 check fixing | 2026-12-03T18:50 | 0.5d | #2785 merged 9dfda7c1; backup#6 head 1e3268d in the owner window |
| A4b | Seam fix: budget scan flags '1,000 ms' in d1-guard |  | worker |  | claude-worker | done | A4 | 2793 | r1 tests: 1 sugg + 1 nit fixed (plus a positive case that kills the boundary mutant) | 2026-12-03T22:10 | 2h | merged 902755ae |
| A7 | [Seam fixes and docs PR](cards/A7.md) |  | worker |  | claude-worker | done |  | 2802 | seam r2: all 8 fixed; 1 docs nit fixing | 2026-12-04T00:50 | 0.5d | #2802 merged 7219dbc7. nemarOrg/docs#161 merged e87c5b01 by lead during the 0.10.70 release window. |
| B1 | [Ledger core: tables, registry, beat wrapper, guard tests](cards/B1.md) |  | worker-hard |  | claude-worker | done |  | 2806 | r1 panel: 4 important, 9 smaller fixed; r2 delta ready, 2 sugg fixed (b711e514) | 2026-12-04T02:30 | 1d | merged f464366e into the G2b epic (rerun after a Miniflare wedge in migration-0099 tests) |
| B2 | [All 44 scheduled jobs through beat](cards/B2.md) |  | worker-hard |  | codex | done | B1 | 2843 | r1 Claude: all five fixed, including accepted four-trigger floor. r2 Claude: clean at 9f9d2746, ready on green CI. | 2026-12-04T00:15 | 1d | #2843 squash merged as 473c098d. Reviewed head 9f9d2746, all checks pass, Tests 47303564372 completed/success. |
| B3 | [#632 coverage error kinds](cards/B3.md) |  | worker |  | claude-worker | done |  | 2815 | r1: 1 important + 3 low fixed; r2 delta ready, 1 low fixed (43140086) | 2026-12-04T04:40 | 1d | merged 9b7f4430 into the G2b epic |
| B4 | [Daily lateness check and tracking issue](cards/B4.md) |  | worker-hard |  | claude-opus | done | B2,B5 | 2854 | r1 Claude at 083a4c9e: 4 suggestions fixed on 5bbda368. No r2 per lead. Manager verified final scoped diff and targeted tests. | 2026-12-04T01:40-08:00 | 1.5d | #2854 squash merged as 646a6a64. Final head 5bbda368 passed all applicable checks and Tests 47372934792 completed/success. |
| B5 | [Host-cron push endpoint](cards/B5.md) |  | worker-hard |  | codex | done | B1 | 2842 | r1 Claude: 3 fixed. r2 Claude clean at 35009f7e; same-second skip explicitly accepted. | 2026-12-04T00:15 | 1d | #2842 squash merged as 32045f88. Reviewed head 35009f7e, all checks pass, Tests 47306928326 completed/success. |
| B6 | [#2160 credential expiry as a ledger source](cards/B6.md) |  | worker-hard |  | claude-opus | done | B4,B5 | 2856 | r1 Claude: 2 fixed. Lead r2 at 61cdf18c: ready on green CI, no new findings. | 2026-12-04T08:21-08:00 | 1d | #2856 squash merged as 73ed2098. Reviewed head 61cdf18c, every applicable check passed, Tests 47381983325 completed/success. |
| B8 | [#1967 open-ticket counts section](cards/B8.md) |  | worker |  | claude-worker | done |  | 2814 | r1: 3 medium + 2 low fixed (admin visibility unchanged by ruling); r2 delta ready, 1 low + 1 nit fixed (fb21f803) | 2026-12-04T04:40 | 1d | merged 236f679c into the G2b epic |
| B9 | [Watch the daily check from outside](cards/B9.md) |  | worker |  | claude-opus | done | B5 | 2853 | r1 Claude: all four fixed. r2 Claude: ready at 09ab0f90, no new findings. | 2026-12-04T01:44-08:00 | 0.5d | #2853 squash merged as 74dcce65. Reviewed head 09ab0f90 passed all applicable checks and Tests 47371313529 completed/success. |
| B7 | [Weekly-report sections and admin read](cards/B7.md) |  | worker |  | claude-opus | done | B4,B8 | 2857 | r1 Claude: all 4 fixed. Lead r2 at f3aee0aa: ready on green, no findings. QB7 (a). | 2026-12-04T08:41-08:00 | 1d | #2857 squash merged as 0a2785bf on reviewed head f3aee0aa, applicable checks pass, Tests 47385075014 completed/success. QB7 (a). |
| BS | G2b dev merge and integration review |  | worker-hard |  | claude-opus | done | B6,B7,B9 | 2863 | Lead seam: ready at 1f238ecb; one doc suggestion fixed on final 14825b71 and recorded in #2863. | 2026-12-04T09:26-08:00 | 1d | #2863 at 14825b71, seam-reviewed and all applicable checks green. Tests 47391089919 completed/success. Lead merges to dev. |
| BD | Heartbeat operations docs PR |  | worker |  | codex | done | B7 |  | Lead r1: all seven text findings fixed on 3b020947. Lead reads fixes during release merge. | 2026-12-04T09:40-08:00 | 1d | nemarOrg/docs#167 is an open draft at 3b020947. Static build and all 312 tests passed on the fix head. Lead merges at release. |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | A1 | #1734 in the ADR 0004 amendment: how long are D1 backup snapshots kept, and are the retired password hashes scrubbed from history? | Scrub hashes once, keep every snapshot indefinitely (Recommended) / Scrub once, thin to daily for 1 year then monthly / No scrub, wording only | none | 2026-12-07T17:00 | open |  |
| Q2 | A1 | One daily export makes a side-by-side restore copy up to 24 h old (was 6 h); Time Travel only restores in place. Accept? | Accept, with a documented restore-export-undo emergency procedure (Recommended) / Export twice a day / Keep 6-hourly exports | none | 2026-12-07T17:00 | open |  |
| QB1 | B4 | See #2804 (QB1) | (a) (Recommended) / (b) / (c) | none | 2026-12-08T17:00 | closed | (a) (Recommended) (owner, 2026-12-03T20:32-08:00) |
| QB2 | B4 | See #2804 (QB2) | (a) (Recommended) / (b) / (c) | none | 2026-12-08T17:00 | answered | (a) nemarOrg App (Recommended) (owner, 2026-12-07T23:15-08:00) |
| QB3 | B4 | See #2804 (QB3) | (a) (Recommended) / (b) / (c) | none | 2026-12-08T17:00 | closed | (a) (Recommended) (owner, 2026-12-03T20:32-08:00) |
| QB5 | B4 | See #2804 (QB5) | (a) (Recommended) / (b) / (c) | none | 2026-12-08T17:00 | closed | (a) (Recommended) (owner, 2026-12-03T20:32-08:00) |
| QB6 | B4 | See #2804 (QB6) | (a) (Recommended) / (b) / (c) | none | 2026-12-08T17:00 | closed | (a) (Recommended) (owner, 2026-12-03T20:32-08:00) |
| QB7 | B7 | Should the weekly public report show only credential state counts, with credential names and dates available to administrators through GET /admin/heartbeats? | (a) Counts only in public (Recommended) / (b) Also name nemar-cli's workflow secrets in public | none | 2026-12-08T17:00 | closed | (a) Counts only in the public issue; credential labels and dates through the admin route (owner, 2026-12-04T17:07Z). |
| QB4 | B5 | Host cron inventory, see #2804 | (a) (Recommended) / (b) | (a) (Recommended) | 2026-12-08T17:00 | open |  |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| a6da70a4 | implementer | claude-worker | Opus medium | A1 | 2026-12-03T16:06 | done |
| aa3e970b | advisor | claude-opus | Opus high | AC | 2026-12-03T16:05 | done |
| a4b950ea | implementer | claude-worker | Opus medium | A5 | 2026-12-03T16:16 | done |
| a8745d1e | implementer | claude-worker | Opus high | A2 | 2026-12-03T16:41 | done |
| a3ff6ddc | reviewer |  | Opus medium | A1 r2 delta | 2026-12-03T16:42 | done |
| a1772692 | reviewer |  | Opus medium | A2 r2 delta | 2026-12-03T17:20 | done |
| a063cbaa | reviewer |  | Opus medium | A2 r1 tests+types | 2026-12-03T17:20 | done |
| acc46cca | implementer | claude-worker | Opus medium | A4 | 2026-12-03T17:25 | done |
| ad2ba10d | reviewer |  | Opus medium | A4 r2 delta | 2026-12-03T18:00 | done |
| aaf13d89 | reviewer |  | Opus medium | A5 r1 tests+types | 2026-12-03T18:05 | done |
| af8557dc | reviewer |  | Opus medium | A5 r2 delta | 2026-12-03T18:05 | done |
| a49e2e45 | implementer | claude-worker | Opus medium | A1b | 2026-12-03T18:51 | done |
| a4a5222a | reviewer |  | Opus medium | A1b r2 delta | 2026-12-03T19:00 | done |
| a68cabb6 | implementer | claude-worker | Opus medium | A3 | 2026-12-03T20:41 | done |
| a0be819e | implementer | claude-worker | Opus medium | A6 | 2026-12-03T20:41 | done |
| a7d5cc93 | reviewer |  | Opus medium | A6 r1 | 2026-12-03T21:00 | done |
| a3a246e1 | reviewer |  | Opus medium | A3 r2 delta | 2026-12-03T21:00 | done |
| af4b3827 | reviewer |  | Opus medium | A3 r1 code | 2026-12-03T21:00 | done |
| a03f02e6 | implementer | claude-worker | Opus medium | A7 | 2026-12-04T00:50 | done |
| a42288da | implementer | claude-worker | Opus high | B1 | 2026-12-04T02:30 | done |
| ac70a959 | reviewer |  | Opus medium | B1 r1 tests | 2026-12-04T04:35 | done |
| a9824e06 | reviewer |  | Opus medium | B1 r2 delta | 2026-12-04T04:35 | done |
| a469784e | reviewer |  | Opus medium | B8 r2 delta | 2026-12-04T05:00 | done |
| a500650e | reviewer |  | Opus medium | B3 r2 delta | 2026-12-04T05:05 | done |
| a1a14a60 | implementer | claude-worker | Opus medium | B8 | 2026-12-04T04:40 | done |
| a2c35ef1 | implementer | claude-worker | Opus medium | B3 | 2026-12-04T04:40 | done |
| abf749d9 | implementer | claude-worker | Opus high | B2 | 2026-12-04T00:15 | done |
| a80d972c | implementer | claude-worker | Opus high | B5 | 2026-12-04T00:15 | done |
| 01a2402c-6962-7163-b427-6191a80241a3 | implementer | codex | gpt-6.2-sol xhigh | B2 | 2026-12-04T00:29-08:00 | done |
| 01a24035-a945-7942-b7b5-dd6ebaf0a40c | implementer | codex | gpt-6.2-sol xhigh | B2 | 2026-12-04T00:39-08:00 | done |
| 01a24040-4db6-7851-b235-7558af7b89e5 | implementer | codex | gpt-6.2-sol xhigh | B2 r1 fixes | 2026-12-04T00:51-08:00 | done |
| 01a24048-17eb-7c03-affd-55cc7b9e5ea9 | implementer | codex | gpt-6.2-sol xhigh | B2 CI repair | 2026-12-04T00:59-08:00 | done |
| 01a2405b-7a31-7180-9a8a-479fc009002f | implementer | codex | gpt-6.2-sol xhigh | B5 r1 fixes | 2026-12-04T01:21-08:00 | done |
| 01a2406d-aaba-7c70-a063-60d31f7175e9 | implementer | codex | gpt-6.2-sol xhigh | B4 | 2026-12-04T01:41-08:00 | done |
| 01a24070-d445-7f00-8c51-0b51b972a86d | implementer | codex | gpt-6.2-sol medium | B9 | 2026-12-04T01:44-08:00 | done |
| 01a24070-fb2c-7af1-88fb-4ae1c0299bd3 | implementer | codex | gpt-6.2-sol xhigh | B4 | 2026-12-04T01:44-08:00 | done |
| 01a2407d-c0f2-71c0-841c-9cd5b67665a0 | implementer | codex | gpt-6.2-sol medium | B9 | 2026-12-04T01:59-08:00 | done |
| 01a24084-eec6-76c3-ab99-ed6368800f60 | implementer | codex | gpt-6.2-sol xhigh | B4 gates | 2026-12-04T02:06-08:00 | done |
| 01a24086-ab9f-71b1-867e-107b67942dce | implementer | codex | gpt-6.2-sol xhigh | B4 gates | 2026-12-04T02:08-08:00 | done |
| 01a241c7-1e82-7f00-96ed-42628b1ce561 | implementer | codex | gpt-6.2-sol medium | B9 r1 fixes | 2026-12-04T07:58-08:00 | done |
| 01a241cb-cf78-73b3-8d77-fd8bbe5350e6 | implementer | codex | gpt-6.2-sol xhigh | B4 r1 fixes | 2026-12-04T08:04-08:00 | done |
| 01a241dc-cb42-7d81-9fa6-2a50004ea7e4 | implementer | codex | gpt-6.2-sol xhigh | B6 | 2026-12-04T08:22-08:00 | done |
| 01a241e6-dfee-7401-83b2-b6c732910a6a | implementer | codex | gpt-6.2-sol xhigh | B6 privacy | 2026-12-04T08:34-08:00 | done |
| 01a241ef-5218-7031-87cb-8c6b04c7356d | implementer | codex | gpt-6.2-sol medium | B7 | 2026-12-04T08:43-08:00 | done |
| 01a241fa-47c8-7233-83c4-7dc7409a4567 | implementer | codex | gpt-6.2-sol xhigh | B6 r1 fixes | 2026-12-04T08:55-08:00 | done |
| 01a24200-a5ab-7ce3-bdbc-2029b3dd15eb | implementer | codex | gpt-6.2-sol medium | B7 timing | 2026-12-04T09:02-08:00 | done |
| 01a24209-346c-7051-866d-94cc2a58fe94 | implementer | codex | gpt-6.2-sol medium | B7 r1 fixes | 2026-12-04T09:11-08:00 | done |
| 01a24218-c825-70c3-a171-9ebe31debeab | implementer | codex | gpt-6.2-sol xhigh | BS | 2026-12-04T09:28-08:00 | done |
| 01a24225-d531-7ed3-b3e0-49ede2fd3bcf | implementer | codex | gpt-6.2-sol medium | BD | 2026-12-04T09:42-08:00 | done |
| 01a2422e-703f-71c1-ad0c-105a4fc5c9a4 | implementer | codex | gpt-6.2-sol medium | BD r1 fixes | 2026-12-04T09:52-08:00 | done |
