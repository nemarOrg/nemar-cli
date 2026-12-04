# G8 wave 1: Zarr conversion truth (0.10.75)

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
| Plan | .context/plans/zarr-truth/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2754-epic-zarr-truth |
| Manager id | g8-zarr-truth |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-03T22:00-08:00 |
| Next tick | 2026-12-03T23:00-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-03T15:58-08:00 |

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
| claude-worker | Claude | worker-light, worker, worker-hard | 2 | gui, browser | graphical user interface (GUI) or computer use only with the owner's announced consent |
| claude-opus | Claude | lead | 1 | | advisor consults only |
| codex | Codex | worker-light, worker, worker-hard, lead | 0 | | owner opens this slot; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 40 | 34 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 2 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | #1379 owner-signed deploy tags | - | worker-hard | - | claude-worker | done | - | 2768 | r1 code+errors+tests+comments 7 Moderate fixed (8bcf58b6); r2 delta clean | 2026-12-03T16:06 | 8h | merged 75a10ed4 |
| C1 | #1833 #2192 host conditions, finite PLF | - | worker | - | claude-worker | done | - | 2764 | r1 code+errors+tests+comments 4 Moderate fixed (c61606a9); no r2 (not substantial) | 2026-12-03T16:06 | 6h | merged e7ba5335 |
| C3 | #1802 total-failure index, zero discovery | - | worker-hard | - | claude-worker | done | C1 | 2781 | r1 code+errors+tests+comments 2 Important 1 Moderate fixed (c526dcde); r2 delta clean | 2026-12-03T17:14 | 8h | merged ed86792e |
| C4 | #1666 carried failures survive a retry | - | worker | - | claude-worker | done | C3 | 2798 | r1 code+errors+comments+tests 2 Moderate + 1 gap fixed (5caec972); no r2 (not substantial) | 2026-12-03T19:13 | 6h | merged 1061205d |
| Q1 | #1803 requeue on source-commit drift | - | worker-hard | - | claude-worker | done | - | 2773 | r1 code+errors+comments+tests 1 Important 2 Moderate fixed (ad072060); no r2 (not substantial) | 2026-12-03T17:05 | 8h | merged e186b185 |
| B1 | #1567 sweep logic version re-arms stamps | - | worker | - | claude-worker | done | - | 2766 | r1 code+errors+comments+tests 1 Moderate fixed (f79a3bc5); no r2 (not substantial) | 2026-12-03T16:30 | 4h | merged 5484f97a |
| B2 | #1805 failure codes per dataset in API | - | worker | - | claude-worker | done | C4 | 2805 | r1 code+types+comments+tests+errors 1 Important 3 Moderate fixed (e25533b6); no r2 (not substantial) | 2026-12-03T19:47 | 6h | merged 4ce230d5 |
| B3 | #1806 every served store has a verdict | - | worker | R1 | - | dropped | B1 | - | - | - | 6h | moved #1806 to milestone 0.10.76: R1 (owner production read) has not returned |
| O1 | #2292 nm000411 diagnosis and requeue | - | - | R3 | - | blocked | - | - | - | - | - | R3 queued to owner by lead |
| O2 | #1545 #1122 host follow-ons | - | - | owner | - | owner | - | - | - | - | - | R4 R5 in owner queue |
| Q2 | #2292 class: failed rows re-arm on engine or reader change | - | worker | - | claude-worker | done | A1 | 2791 | r1 code+errors+comments+tests 4 Moderate fixed (d6136327); no r2 (not substantial) | 2026-12-03T18:19 | 4h | merged 6b1d7f12 |
| C5 | --clean drops a failing recording's served store from the index (ADR 0023 gap) | - | worker-hard | - | - | dropped | C4 | - | - | - | 6h | filed #2796 for wave 2 (before the reconversion) |
| EPIC | epic-to-dev PR #2808 | - | - | - | claude-opus | review | - | 2808 | seam r1 not-ready (8 findings, triage D26); r2 delta on S1: 1 Important 1 Moderate fixed, 2 Moderate rejected | 2026-12-03T20:21 | - | final Tests run on the epic head |
| S1 | seam fixes from the #2808 review | - | worker-hard | - | claude-worker | done | - | 2818 | r2 seam delta: 1 Important 1 Moderate fixed (403f7711), 2 Moderate rejected with reasons | 2026-12-03T20:29 | 8h | merged d8932a7f |
| D1 | docs PR in nemarOrg/docs | - | worker | - | claude-worker | owner | - | docs#163 | r1 comments 2 Moderate + 1 small fixed (110df1d) | 2026-12-03T20:29 | 4h | docs#163 at 94143aa (last_error added); owner merges when the release carrying #2808 is in production |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | A1 adds one owner step per release: sign deploy/vX.Y.Z with an owner-held SSH key after auto-tag (advisor ruling on #1379). Accept this as the deploy model for the processing host? | accept (Recommended) / keep branch-following, close #1379 as accepted risk | none | 2026-12-05T16:00-08:00 | closed | accept the owner-signed deploy tag model (owner, 2026-12-03T17:43-08:00) |
| Q2 | - | Staging (--test) clone follows dev as the same unix user that can read the production AWS profile. Gate it with owner-signed deploy-dev/* tags, or a separate unix user? | deploy-dev signed tags (Recommended) / separate unix user | none | 2026-12-05T16:00-08:00 | closed | gate staging with owner-signed deploy-dev/* tags (owner, 2026-12-03T17:43-08:00) |
| Q3 | - | Deploy signing key type and a second signer? | ed25519-sk, no second signer (Recommended) / passphrase file key / add a second signer | none | 2026-12-05T16:00-08:00 | closed | ed25519-sk, one signer (owner, 2026-12-03T17:43-08:00) |
| Q4 | - | Hash-lock scripts/zarr/requirements.txt to close the PyPI path? | separate issue (Recommended) / inside A1 | separate issue (Recommended) | 2026-12-05T16:00-08:00 | closed | separate issue (default) (owner, 2026-12-03T17:43-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| a1-impl | implementer | claude-worker | Opus high | A1 | 2026-12-03T16:06 | done |
| c1-impl | implementer | claude-worker | Opus medium | C1 | 2026-12-03T16:06 | done |
| c3-advisor | advisor | claude-opus | Opus high | C3 | 2026-12-03T16:07 | done |
| a1-advisor | advisor | claude-opus | Opus high | A1 | 2026-12-03T15:58 | done |
| c1-rev-contract | reviewer | claude-opus | Opus medium | C1 | 2026-12-03T16:28 | done |
| c1-rev-verify | reviewer | claude-opus | Opus medium | C1 | 2026-12-03T16:28 | done |
| b1-impl | implementer | claude-worker | Opus medium | B1 | 2026-12-03T16:30 | done |
| b1-rev-contract | reviewer | claude-opus | Opus medium | B1 | 2026-12-03T17:03 | done |
| b1-rev-verify | reviewer | claude-opus | Opus medium | B1 | 2026-12-03T17:03 | done |
| q1-impl | implementer | claude-worker | Opus high | Q1 | 2026-12-03T17:05 | done |
| a1-rev-contract | reviewer | claude-opus | Opus medium | A1 | 2026-12-03T16:39 | done |
| a1-rev-verify | reviewer | claude-opus | Opus medium | A1 | 2026-12-03T16:39 | done |
| a1-rev-maint | reviewer | claude-opus | Opus medium | A1 | 2026-12-03T16:39 | done |
| q1-rev-contract | reviewer | claude-opus | Opus medium | Q1 | 2026-12-03T16:52 | done |
| q1-rev-verify | reviewer | claude-opus | Opus medium | Q1 | 2026-12-03T16:52 | done |
| a1-rev-delta | reviewer | claude-opus | Opus medium | A1 | 2026-12-03T17:11 | done |
| c3-impl | implementer | claude-worker | Opus high | C3 | 2026-12-03T17:14 | done |
| c3-rev-contract | reviewer | claude-opus | Opus medium | C3 | 2026-12-03T17:38 | done |
| c3-rev-verify | reviewer | claude-opus | Opus medium | C3 | 2026-12-03T17:38 | done |
| c3-rev-delta | reviewer | claude-opus | Opus medium | C3 | 2026-12-03T18:04 | done |
| q2-impl | implementer | claude-worker | Opus medium | Q2 | 2026-12-03T18:19 | done |
| q2-rev-contract | reviewer | claude-opus | Opus medium | Q2 | 2026-12-03T18:37 | done |
| q2-rev-verify | reviewer | claude-opus | Opus medium | Q2 | 2026-12-03T18:37 | done |
| c4-impl | implementer | claude-worker | Opus medium | C4 | 2026-12-03T19:13 | done |
| c4-rev-contract | reviewer | claude-opus | Opus medium | C4 | 2026-12-03T19:22 | done |
| c4-rev-verify | reviewer | claude-opus | Opus medium | C4 | 2026-12-03T19:22 | done |
| b2-impl | implementer | claude-worker | Opus medium | B2 | 2026-12-03T19:47 | done |
| b2-rev-contract | reviewer | claude-opus | Opus medium | B2 | 2026-12-03T19:57 | done |
| b2-rev-verify | reviewer | claude-opus | Opus medium | B2 | 2026-12-03T19:57 | done |
| epic-seam | reviewer | claude-opus | Opus medium | EPIC | 2026-12-03T20:21 | done |
| s1-impl | implementer | claude-worker | Opus high | S1 | 2026-12-03T20:29 | done |
| d1-impl | implementer | claude-worker | Opus medium | D1 | 2026-12-03T20:29 | done |
| d1-rev | reviewer | claude-opus | Opus medium | D1 | 2026-12-03T20:33 | done |
| epic-seam-r2 | reviewer | claude-opus | Opus medium | S1 | 2026-12-03T21:02 | done |
