# OpenNeuro 24-hour publication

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
| Plan | .context/plans/openneuro-24h/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2713-epic-openneuro-24h |
| Manager id | mcm-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-04T01:11-08:00 |
| Next tick | 2026-12-04T02:11-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-03T08:56-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| simple | Haiku max | gpt-6-luna max | fastest coding model | brute-force, fully specified cards |
| implement | Opus medium | gpt-6.1-terra high | balanced coding model | straightforward cards from a detailed plan, including computer use |
| hard | Opus high | gpt-6.2-sol high | strong reasoning model | protocol, concurrency, security, contract work |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strongest model | manager, planning, design, first-level advice |
| frontier | Fable xhigh | gpt-6.2-astra xhigh | frontier model the owner names | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6.2-sol medium | strong reasoning model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | simple, implement, hard | 3 | gui, browser | graphical user interface (GUI) or computer use only with the owner's announced consent |
| claude-opus | Claude | lead | 1 | gui, browser | |
| codex | Codex | simple, implement, hard, lead | 0 | | owner opens this slot; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 60 | 1 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | publish held import on verdict (#2714) |  | hard |  | - | done | none | 2723 | r1 code+concurrency, errors+auth 15 fixed (1 Critical); r2 delta 4 fixed (lead verified 8528b11b, 84 tests) | 2026-12-03 09:14 | 2d | merged cb2faa4d |
| P4 | time-to-publish and availability metrics (#2717) |  | implement |  | - | done | none | 2722 | r1 code+tests, errors+types 19 fixed; r2 delta 5 fixed (lead verified) | 2026-12-03 09:14 | 1d | merged 9812751d |
| R1 | FIF reader (#2721) |  | hard |  | - | done | none | 2725 | r1 code+tests 10 fixed (1 Critical) + owner birthday rule; r2 delta 3 fixed (lead verified e9e18c6d, 575 tests) | 2026-12-03 09:14 | 2d | merged de777740 |
| R2 | NIfTI reader (#2721) |  | implement |  | - | done | none | 2727 | r1 code+tests+errors 8 fixed; r2 delta 3 fixed (lead verified fb84696e, 572 tests) | 2026-12-03 10:01 | 1d | merged |
| R3 | MEF3 reader (#2721) |  | hard |  | - | done | none | 2728 | r1 code+tests+errors 7 fixed; r2 delta 3 fixed (lead verifying 7070e3fb) | 2026-12-03 10:40 | 2d | merged |
| P2 | fix then publish, auto-acknowledge (#2715) |  | hard |  | - | done | P1 | 2759 | r1 code+auth, errors+seams 16 fixed (1 Critical); r2 delta 5 fixed (lead verified 64787939, 186 tests, credit tables) | 2026-12-03 15:30 | 2d | merged 5c8266ef |
| P3 | no pace cap, quarantine recovery (#2716) |  | hard |  | - | done | P1,P2 | 2758 | r1 code+concurrency, errors+seams 20+ fixed; r2 delta 4 fixed (lead verified 5b42411f, 163 tests) | 2026-12-03 15:30 | 2d | merged |
| P5a | observability section (#2718) |  | implement |  | - | done | P4 | 128 | r1 code+tests+errors 7 fixed (lead verified c71f784) | 2026-12-03 15:40 | 1d | merged 4b6da826 (observability) |
| P5b | website card and admin list (#2718) |  | implement |  | claude-worker | review | P4,P2 | website#643 | r1 12 fixed; r2 delta 1 Important 2 Suggestion; obs129 r1 1 Important 2 Suggestion (fixing; lead verifies) | 2026-12-03 20:32 | 1d | obs#129 merged; website#643 (8ca456b) merges after the epic reaches dev |
| REL | seam review, release, start importing (#2719) |  | lead |  | claude-worker | review | P1,P2,P3,P4,P5a,P5b,R1,R2,R3 | 2838 | seam r1 fixed (#2844); r2 delta 2 Important 3 Suggestion fixed (lead verified 44361cda, 201 tests, migrations above 0180) |  | 2d | seam fixes merged; epic CI on #2838; then to the program lead |
| S1 | redaction markers are not names (#2715) |  | implement |  | - | done | none | 2726 | r1 code+tests clean, 2 nits fixed 94495b0f, lead verified | 2026-12-03 11:05 | 0.5d | merged 75e20a5b |
| F1 | FIF header scrub, import and corrections (#2713) |  | hard |  | claude-opus | review | R1 | 2799 | r1 code+integrity, runbook+seams 15 fixed + 1 bug; r2 delta 5 fixed (lead verified 1f8ce25c, 46 tests) | 2026-12-03 18:10 | 3d | held: retarget to dev after the epic merges (S3 fif.ts conflict noted), ADR 0159, Release B |
| T1 | land #2724 finalize-gate seam (G1 patch) |  | implement |  | - | done | none | 2783 | r1 code+tests clean + 1 suggestion fixed 8424cc04 (lead verified the revert checks) | 2026-12-03 18:00 | 0.5d | merged de64cfc3 |
| S2b | MEF3 dates join the acknowledgment (P2/R3 seam) |  |  |  | - | done |  | 2820 | r1 code+integrity, errors+seams 14 fixed; r2 delta 5 fixed (lead verified 711ce99c, 231 tests, race 10/10) | 2026-12-03T20:52-08:00 |  | merged 3339c092 (merge commit) |
| S3 | Every date reader reports an unread person field |  |  |  | - | done |  | 2825 | r1 readers+integrity, errors+seams 12 fixed; r2 delta 3 fixed (lead verified 7d9c3025, 380 tests, probe) | 2026-12-03 21:55 |  | merged; #2826 closes when the release reaches main |
| M1 | Merge dev into the epic (G1a test users; ADR renumber 0156/0157) |  |  |  | - | done |  | 2832 | r1 code+comments+seam: 1 Critical, 1 Important, 3 Suggestion fixed (lead verified f4f53614, 295 tests) | 2026-12-03 22:40 |  | landed inside S2 |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | FIF birthday: 156 of 471 public FIF files fire fif-birthday (83 shifted by MNE anonymize); the reader alone would hold 22 of 49 datasets vs 7 without it. Rule? | Exempt MNE-anonymized files, rest identifier (Recommended) / Keep identifier everywhere / Review severity | none | 2026-12-04T17:00 | closed | Exempt MNE-anonymized files; every other real birthday stays identifier (owner, 2026-12-03T14:24-08:00) |
| Q2 | - | Published mirrors on004078 and on007523 appear to carry real participant names in FIF headers (also public on OpenNeuro). Scrub under ADR 0085? | Verify, then scrub per ADR 0085 and tell OpenNeuro (Recommended) / Verify only, decide later | none | 2026-12-03T17:00 | closed | Verify, then prepare an ADR 0085 scrub (dry run) and an OpenNeuro note; owner runs the write (owner, 2026-12-03T14:24-08:00) |
| Q3 | - | R1 needs the docs identifier-screening page regenerated (five kind-fif anchors) and merged on nemarOrg/docs before PR 2725 can go green. OK to open that docs PR now? | Yes, open it; I merge (Recommended) / Wait until all readers land | none | 2026-12-04T17:00 | closed | Yes, open the docs PR; owner merges (owner, 2026-12-03T14:24-08:00) |
| Q4 | - | Add the new date kinds (fif-meas-date, nifti-dicom-date, mef3-start-date) and the fif, nifti, mef3 readers to the ADR 0086 amendment's closed tables, so mirrors with only dates plus unread formats can be acknowledged automatically? | Yes, in P2 under ADR 0157 (Recommended) / No, hold those for a person | none | 2026-12-04T17:00 | closed | Yes: add the three date kinds and the fif, nifti, mef3 readers to the amendment's closed tables in P2 (ADR 0157); names and birthdays never qualify (owner, 2026-12-03T14:44-08:00) |
| Q5 | - | Merge nemarDatasets/.github#173 (one env line, NEMAR_WEBHOOK_TOKEN in the finalize step); safe with today's Worker, and the live parity test fails P1's PR until it merges | Merge it (Recommended) / Wait | none | 2026-12-04T12:00 | closed | Owner: please merge it (merged by the manager on the owner's instruction) (owner, 2026-12-03T15:14-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| rev-exec | pack review executability | claude-worker | Opus medium | pack |  | done |
| rev-design | pack review design | claude-opus | Opus xhigh | pack |  | done |
| release-held | held-import release (production, own brief) | claude-worker | Opus medium | ops |  | done |
| impl-P1 Opus-high | implementer | claude-worker |  | P1 Opus-high | 2026-12-03 09:14 | running |
| impl-P4 Opus-medium | implementer | claude-worker |  | P4 Opus-medium | 2026-12-03 09:14 | running |
| impl-R1 Opus-high | implementer | claude-worker |  | R1 Opus-high | 2026-12-03 09:14 | running |
| impl-P1 | implementer | claude-worker | Opus high | P1 | 2026-12-03 09:14 | closed |
| impl-P4 | implementer | claude-worker | Opus medium | P4 | 2026-12-03 09:14 | closed |
| impl-R1 | implementer | claude-worker | Opus high | R1 | 2026-12-03 09:14 | closed |
| rev-2722-a | r1 code+tests | claude-opus | Opus medium | P4 | 2026-12-03 10:00 | done |
| rev-2722-b | r1 errors+types | claude-opus | Opus medium | P4 | 2026-12-03 10:00 | done |
| impl-R2 | implementer | claude-worker | Opus medium | R2 | 2026-12-03 10:01 | closed |
| rev-2723-a | r1 code+tests+concurrency | claude-opus | Opus medium | P1 | 2026-12-03 10:40 | done |
| rev-2723-b | r1 errors+auth+types | claude-opus | Opus medium | P1 | 2026-12-03 10:40 | done |
| impl-R3 | implementer | claude-worker | Opus high | R3 | 2026-12-03 10:40 | closed |
| rev-2722-r2 | r2 delta | claude-opus | Opus medium | P4 | 2026-12-03 11:00 | done |
| rev-2725-a | r1 code+tests | claude-opus | Opus medium | R1 | 2026-12-03 11:05 | done |
| impl-S1 | implementer | claude-worker | Opus medium | S1 | 2026-12-03 11:05 | closed |
| rev-2723-r2 | r2 delta | claude-opus | Opus medium | P1 | 2026-12-03 11:30 | done |
| rev-2727-a | r1 code+tests+errors | claude-opus | Opus medium | R2 | 2026-12-03 11:30 | done |
| rev-2728-a | r1 code+tests+errors | claude-opus | Opus medium | R3 | 2026-12-03 11:30 | done |
| rev-2726-a | r1 code+tests | claude-opus | Opus medium | S1 | 2026-12-03 11:30 | done |
| ops-exposure | verify FIF names, scrub plan, OpenNeuro draft | claude-opus | Opus medium | ops | 2026-12-03 11:30 | running |
| impl-P2 | implementer | claude-worker | Opus high | P2 | 2026-12-03 15:30 | closed |
| impl-P3 | implementer | claude-worker | Opus high | P3 | 2026-12-03 15:30 | closed |
| rev-2727-r2 | r2 delta | claude-opus | Opus medium | R2 | 2026-12-03 15:30 | done |
| rev-2725-r2 | r2 delta | claude-opus | Opus medium | R1 | 2026-12-03 16:00 | done |
| impl-P5a | implementer | claude-worker | Opus medium | P5a | 2026-12-03 15:40 | closed |
| rev-obs128-a | r1 code+tests+errors | claude-opus | Opus medium | P5a | 2026-12-03 16:20 | done |
| rev-2728-r2 | r2 delta | claude-opus | Opus medium | R3 | 2026-12-03 16:35 | done |
| rev-docs159 | docs review | claude-opus | Opus medium | docs | 2026-12-03 16:35 | done |
| rev-2758-a | r1 review | claude-opus | Opus medium | P3 | 2026-12-03 16:55 | done |
| rev-2758-b | r1 review | claude-opus | Opus medium | P3 | 2026-12-03 16:55 | done |
| rev-2759-a | r1 review | claude-opus | Opus medium | P2 | 2026-12-03 16:55 | done |
| rev-2759-b | r1 review | claude-opus | Opus medium | P2 | 2026-12-03 16:55 | done |
| impl-T1 | implementer | claude-worker | Opus medium | T1 | 2026-12-03 18:00 | closed |
| rev-2783 | r1 code+tests | claude-opus | Opus medium | T1 | 2026-12-03 18:30 | done |
| impl-F1 | implementer | claude-worker | Opus high | F1 | 2026-12-03 18:10 | idle |
| rev-2758-r2 | r2 delta | claude-opus | Opus medium | P3 | 2026-12-03 18:40 | done |
| rev-2759-r2 | r2 delta | claude-opus | Opus medium | P2 | 2026-12-03 18:55 | done |
| rev-docs160 | docs review | claude-opus | Opus medium | P2 | 2026-12-03 19:10 | done |
| impl-P5b | implementer | claude-worker | Opus medium | P5b | 2026-12-03 20:32 | idle |
| rev-2799-a | r1 review | claude-opus | Opus medium | F1 | 2026-12-03 20:32 | done |
| rev-2799-b | r1 review | claude-opus | Opus medium | F1 | 2026-12-03 20:32 | done |
| rev-643 | r1 review | claude-opus | Opus medium | P5b | 2026-12-03 21:05 | done |
| impl-S2 | implementer | claude-worker | Opus medium | S2 | 2026-12-03 21:20 | closed |
| rev-2820-a | r1 review | claude-opus | Opus medium | S2b | 2026-12-03 21:40 | done |
| rev-2820-b | r1 review | claude-opus | Opus medium | S2b | 2026-12-03 21:40 | done |
| impl-S3 | implementer | claude-worker | Opus high | S3 | 2026-12-03 21:55 | closed |
| rev-2799-r2 | r2 delta | claude-opus | Opus medium | F1 | 2026-12-03 22:15 | done |
| rev-2825-a | r1 review | claude-opus | Opus medium | S3 | 2026-12-03 22:20 | done |
| rev-2825-b | r1 review | claude-opus | Opus medium | S3 | 2026-12-03 22:20 | done |
| rev-2820-r2 | r2 delta | claude-opus | Opus medium | S2b | 2026-12-03 22:45 | done |
| rev-643-r2 | r2 delta + obs129 r1 | claude-opus | Opus medium | P5b | 2026-12-03 23:10 | done |
| impl-M1 | implementer | claude-worker | Opus high | M1 | 2026-12-03 22:40 | closed |
| rev-2832 | r1 review | claude-opus | Opus medium | M1 | 2026-12-03 23:10 | done |
| rev-2825-r2 | r2 delta | claude-opus | Opus medium | S3 | 2026-12-03 23:45 | done |
| rev-seam | seam review | claude-opus | Opus medium | REL | 2026-12-04 00:05 | done |
| impl-SR | implementer | claude-worker | Opus high | REL | 2026-12-04 00:20 | closed |
| rev-2844 | r2 delta | claude-opus | Opus medium | REL | 2026-12-04 00:30 | done |
