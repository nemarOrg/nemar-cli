# G1 CI and test foundation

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
| Integration branch | feature/issue-2755-epic-g1a-ci-guards |
| Manager id | g1-ci-foundation |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-03T16:08-08:00 |
| Next tick | 2026-12-03T16:38-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-03T15:55-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| worker-light | Haiku max | gpt-6-luna max | cost-efficient coding model | clear, repeatable cards from a fully specified brief |
| worker | Opus medium | gpt-6-luna max | balanced coding model | routine cards from a detailed plan |
| worker-hard | Opus high | gpt-6.1-terra xhigh | balanced reasoning model | protocol, concurrency, security, contract work |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strong reasoning model | default for planning, design, first-level advice |
| frontier | Fable | gpt-6.2-astra xhigh | strongest model | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6-luna max | balanced coding model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | worker-light, worker, worker-hard | 3 | none | G1 has 3 implementer slots (program board); reviewers are not counted here |
| claude-opus | Claude | lead | 1 | gui, browser | |
| codex | Codex | worker-light, worker, worker-hard, lead | 0 | | owner opens this slot; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 40 | 8 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 1 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|
| W0 | pre-screen the 34 likely fixed issues | 2 | done | PS-A and PS-B verdicts in; CLOSE rows closed with evidence |

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PS-A | Pre-screen sweep batch A (17) | W0 | worker | none | claude-worker | done | - | - | - | 2026-12-03T15:58 | 3h | 17 verdicts; closures in A7 |
| PS-B | Pre-screen sweep batch B (17) | W0 | worker | none | claude-worker | done | - | - | - | 2026-12-03T15:58 | 3h | 17 verdicts; closures in A7 |
| R2709 | Review outside PR 2709 for 2622 | - | reviewer | none | - | blocked | - | 2709 | r1 contract+verification: 4 Important, changes requested | 2026-12-03T16:12 | 1h | author deadline 2026-12-05T17:00; then maintainer pushes consolidation |
| A1 | Migration number guard 2128 | - | worker | none | claude-worker | active | - | - | - | 2026-12-03T16:15 | 4h | impl-a1 running |
| A2 | Loopback-only unit tier 2724 | - | worker-hard | none | claude-worker | active | - | - | - | 2026-12-03T16:30 | 1d | impl-a2 running |
| A3 | Home-directory guard 1349 | - | worker | none | claude-worker | todo | A2 | - | - | - | 4h | card A3, after A2 (same CI step) |
| A4 | Seeded GitHub logins 1057 | - | worker | none | claude-worker | todo | - | - | - | - | 4h | advisor consult running (seed target, unregistrable placeholders, order) |
| A5 | Fixture ids from a counter 2424 | - | worker | none | claude-worker | active | - | - | - | 2026-12-03T17:05 | 3h | impl-a5 running |
| A6 | One workerd MD5 shim 2679 | - | worker-light | none | claude-worker | todo | - | - | - | - | 2h | card A6 |
| A7 | Sweep closures and CODE items | - | worker | none | claude-worker | active | PS-A,PS-B | - | - | 2026-12-03T16:50 | 3h | 18 closed; 7 moved out; 7 prod reads with lead; A8, A9 for CODE rows |
| GATE-A | G1a epic-to-dev PR | - | reviewer | none | - | todo | A1,A2,A3,A4,A5,A6,A7 | - | - | - | 1d | seam review, full CI green, then report to lead |
| A8 | Retire hallu QA sync script 1764 | - | worker-light | none | claude-worker | todo | - | - | - | - | 2h | card A8 |
| A9 | Dev allow-list refuses domains 1280 | - | worker | none | claude-worker | todo | - | - | - | - | 3h | card A9; Q1 to lead |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | A9 | Does DEV_EMAIL_ALLOWLIST hold only exact addresses today (A9 makes the matcher refuse @domain entries)? | Proceed, no domain entry (Recommended) / Hold A9 until the owner checks | Proceed, no domain entry | 2026-12-05T17:00 | open |  |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| ps-a | pre-screen A | claude-worker | Opus medium | PS-A | 2026-12-03T15:58 | done |
| ps-b | pre-screen B | claude-worker | Opus medium | PS-B | 2026-12-03T15:58 | done |
| impl-a1 | implementer | claude-worker | Opus medium | A1 | 2026-12-03T16:15 | running |
| rev-2709-contract | reviewer | - | Opus medium | R2709 | 2026-12-03T16:12 | done |
| rev-2709-verify | reviewer | - | Opus medium | R2709 | 2026-12-03T16:12 | done |
| adv-1057 | advisor | claude-opus | Opus xhigh | A4 | 2026-12-03T16:22 | running |
| impl-a5 | implementer | claude-worker | Opus medium | A5 | 2026-12-03T17:05 | running |
| impl-a2 | implementer | claude-worker | Opus high | A2 | 2026-12-03T16:30 | running |
