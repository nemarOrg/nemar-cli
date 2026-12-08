# 0.10.73 close-out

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
| Integration branch | feature/issue-2977-epic-0.10.73-closeout |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-07T18:47-08:00 |
| Next tick | 2026-12-07T19:47-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-07T14:04-08:00 |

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
| Agents today | 40 | 31 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 1 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| D1 | [Fence the S3 endpoint override 1987](cards/D1.md) | - | implement | none | claude-worker | done | - | 2979 | r1 code+errors+comments, tests: 1 Critical + 1 suggestion fixed; r2 delta: 1 suggestion fixed (39f768a52) | 2026-12-07T14:06 | 4h | - |
| D2 | [listing_url that works 1785](cards/D2.md) | - | implement | none | claude-worker | done | D1 | 2982 | r1 code+errors+comments, tests: 0 crit/imp, 2 suggestions fixed (0e6058557); no r2 | 2026-12-07T15:00 | 2h | - |
| D3 | [503 for an unavailable store 1507](cards/D3.md) | - | hard | none | claude-worker | done | D2 | 2983 | r1 code+errors+types+comments, tests: 1 Critical + 4 Important + 4 suggestions fixed; r2 delta: 1 suggestion fixed (02afd155a) | 2026-12-07T15:45 | 8h | squash-merge into epic on green checks |
| D4 | [Exposed headers 2401](cards/D4.md) | - | implement | none | claude-worker | done | D3 | 2985 | r1 code+errors, tests+comments: 0 Critical/Important, 7 suggestions fixed (bd7c00477), 1 filed #2987; no r2 (suggestions only) | 2026-12-07T16:16 | 3h | after D3 |
| D5 | [Full manifest for over-bound versions 1506](cards/D5.md) | - | hard | none | claude-worker | done | D2,D3,D4 | 2989 | r1 backend+cli/scrub panels: 5 Important + 9 suggestions fixed, 1 not adopted (HEAD build); r2 delta: 3 suggestions fixed (596972afd) | 2026-12-07T17:00 | 1.5d | advisor consult done; card revised; after D4 |
| M1 | [metadata.json edge cache 520](cards/M1.md) | - | simple | none | claude-worker | done | D3 | 2986 | r1 code+errors+tests+comments: 2 Important + 2 suggestions fixed (846a5d4c3); delta read by manager, no r2 | 2026-12-07T16:16 | 1h | after D3 |
| P1 | [Bound deploy-tag fields 2925](cards/P1.md) | - | implement | none | claude-worker | done | - | 2978 | r1 code+errors, tests: 0 crit/imp, 4 suggestions fixed (13804087c); no r2 | 2026-12-07T14:06 | 1h | - |
| T1 | [Lifecycle helper, migration suites 2859](cards/T1.md) | - | simple | none | claude-worker | done | - | 2981 | r1 tests+code: 2 Important + 4 suggestions fixed; r2 delta: 2 suggestions fixed (447f878d1) | 2026-12-07T14:06 | 4h | - |
| T2 | [Lifecycle helper, MeSH and neurobagel 2859](cards/T2.md) | - | simple | none | claude-worker | done | T1 | 2984 | r1 code+tests: 1 Important (reset budgets) fixed, extended to compute resets (222a7bedc); verified by manager, 385 pass under guard | 2026-12-07T15:15 | 4h | after T1 (guard allowlist) |
| E1 | [Land PR 2772 dev mail fence 1280](cards/E1.md) | - | implement | none | claude-worker | done | - | 2772 | r1 code+errors+comments, tests: 0 crit/imp, 6 suggestions fixed (3e9eefb3c); no r2 (small fixes) | 2026-12-07T14:15 | 2h | - |
| DOC | [Docs PR 2839 and behavior changes](cards/DOC.md) | - | implement | none | claude-worker | done | D2,D3,D4,D5,M1 | docs#173 | r1 comments+code: 1 Important + 8 suggestions fixed (2600363); merges with the release | 2026-12-07T18:00 | 3h | docs#173 open, green at 2600363; merges with the release |
| T3 | [Lifecycle helper, remaining suites 2859](cards/T3.md) | - | simple | none | claude-worker | done | T2,E1 | 2988 | r1 panel: 2 Important + 9 suggestions fixed, renames not adopted, #2990 filed; r2 delta: 2 suggestions fixed (5082f095d) | 2026-12-07T16:40 | 5h | after T2 and E1 |
| GATE | [Seam review, epic to dev](cards/GATE.md) | - | hard | none | claude-worker | done | D1,D2,D3,D4,D5,M1,P1,T1,T2,T3,DOC | 2992 | seam r1: 1 Important + 5 suggestions fixed (ADR 0151 amended, ADR 0172 new, CLI 503 message); verified by manager at 91448f1ec | 2026-12-07T18:40 | 4h | lead merges |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | Grant the Worker IAM users s3:ListBucket limited to the prefix <id>/version/ (ADR 0141), so a missing manifest answers 404 and a 403 can then mean a real credentials failure (503)? | Yes, prefix-limited list (Recommended) / No, keep 403 as absent | none | 2026-12-10T17:00 | closed | Draft it for me: exact IAM statement plus read-only before/after check; owner applies; no code change in 0.10.73 (owner, 2026-12-07T20:49-08:00) |
| Q2 | - | Merge epic PR #2992 (0.10.73 close-out) into dev with a merge commit? Full CI green at 91448f1ec, seam review fixed. | Merge now (Recommended) / Hold | none | 2026-12-08T17:00 | closed | Merge now (owner, 2026-12-07T19:54-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| impl-D1 Opus-medium | implementer | claude-worker |  | D1 Opus-medium | 2026-12-07T14:06 | running |
| impl-P1 Opus-medium | implementer | claude-worker |  | P1 Opus-medium | 2026-12-07T14:06 | running |
| impl-T1 Haiku-max | implementer | claude-worker |  | T1 Haiku-max | 2026-12-07T14:06 | running |
| impl-D1 | implementer | claude-worker | Opus medium | D1 | 2026-12-07T14:06 | done |
| impl-P1 | implementer | claude-worker | Opus medium | P1 | 2026-12-07T14:06 | done |
| impl-T1 | implementer | claude-worker | Haiku max | T1 | 2026-12-07T14:06 | done |
| impl-E1 | implementer | claude-worker | Opus medium | E1 | 2026-12-07T14:15 | done |
| impl-D2 | implementer | claude-worker | Opus medium | D2 | 2026-12-07T15:00 | done |
| impl-T2 | implementer | claude-worker | Haiku max | T2 | 2026-12-07T15:15 | done |
| impl-D3 | implementer | claude-worker | Opus high | D3 | 2026-12-07T15:45 | done |
