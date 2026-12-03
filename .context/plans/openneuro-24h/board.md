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
| Last tick | 2026-12-03T09:47-08:00 |
| Next tick | 2026-12-03T10:17-08:00 |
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
| Agents today | 40 | 12 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | publish held import on verdict (#2714) |  | hard |  | claude-opus | review | none | 2723 |  | 2026-12-03 09:14 | 2d | r1 fixes with impl-P1 (1 Critical, attempt stamping); then r2 delta |
| P4 | time-to-publish and availability metrics (#2717) |  | implement |  | claude-opus | review | none | 2722 |  | 2026-12-03 09:14 | 1d | r1 fixes with impl-P4 (19 findings accepted); then r2 delta |
| R1 | FIF reader (#2721) |  | hard |  | claude-worker | active | none |  |  | 2026-12-03 09:14 | 2d | await report |
| R2 | NIfTI reader (#2721) |  | implement |  | claude-worker | active | none |  |  | 2026-12-03 10:01 | 1d | await report |
| R3 | MEF3 reader (#2721) |  | hard |  | claude-worker | active | none |  |  | 2026-12-03 10:40 | 2d | await report |
| P2 | fix then publish, auto-acknowledge (#2715) |  | hard |  |  | todo | P1 |  |  |  | 2d | after P1 |
| P3 | no pace cap, quarantine recovery (#2716) |  | hard |  |  | todo | P1 |  |  |  | 2d | after P1 |
| P5a | observability section (#2718) |  | implement |  |  | todo | P4 |  |  |  | 1d | after P4 |
| P5b | website card and admin list (#2718) |  | implement |  |  | todo | P4,P2 |  |  |  | 1d | after P4 |
| REL | seam review, release, start importing (#2719) |  | lead |  |  | outline | P1,P2,P3,P4,P5a,P5b,R1,R2,R3 |  |  |  | 2d | owner at C2 |
| S1 | redaction markers are not names (#2715) |  | implement |  |  | todo | none |  |  |  | 0.5d | dispatch |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|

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
| impl-P1 | implementer | claude-worker | Opus high | P1 | 2026-12-03 09:14 | running |
| impl-P4 | implementer | claude-worker | Opus medium | P4 | 2026-12-03 09:14 | running |
| impl-R1 | implementer | claude-worker | Opus high | R1 | 2026-12-03 09:14 | running |
| rev-2722-a | r1 code+tests | claude-opus | Opus medium | P4 | 2026-12-03 10:00 | done |
| rev-2722-b | r1 errors+types | claude-opus | Opus medium | P4 | 2026-12-03 10:00 | done |
| impl-R2 | implementer | claude-worker | Opus medium | R2 | 2026-12-03 10:01 | running |
| rev-2723-a | r1 code+tests+concurrency | claude-opus | Opus medium | P1 | 2026-12-03 10:40 | done |
| rev-2723-b | r1 errors+auth+types | claude-opus | Opus medium | P1 | 2026-12-03 10:40 | done |
| impl-R3 | implementer | claude-worker | Opus high | R3 | 2026-12-03 10:40 | running |
