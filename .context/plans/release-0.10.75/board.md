# 0.10.75 (epic #3099)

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
| Plan | .context/plans/release-0.10.75/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/epic-0.10.75 |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-13T01:09-08:00 |
| Next tick | 2026-12-13T01:39-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-12T16:03-08:00 |

## Parity

| Tier | Claude | Codex | Antigravity | Copilot | Notes |
|---|---|---|---|---|---|
| simple | Haiku max | gpt-6-luna max | gemini-4-hydrogen medium | fastest coding model | brute-force, fully specified cards |
| implement | Opus medium | gpt-6.2-sol medium | gemini-4-hydrogen high | balanced coding model | straightforward cards from a detailed plan, including computer use |
| hard | Opus high | gpt-6.2-sol high | gemini-4-neon high | strong reasoning model | protocol, concurrency, security, contract work |
| manager | Opus medium | gpt-6.2-sol medium | gemini-4-neon medium | strong reasoning model | the mechanical tick: dispatch, verify, review, merge |
| lead | Opus xhigh | gpt-6.2-sol xhigh | gemini-4-neon xhigh | strongest model | planning, design, first-level advice |
| frontier | Fable xhigh | gpt-6.2-astra xhigh | gemini-4-carbon high | frontier model the owner names | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6.2-sol medium | gemini-4-neon medium | strong reasoning model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | simple, implement, hard | 2 | gui, browser | Claude implementer only for computer use or when Codex is unavailable; reviewers run here |
| claude-opus | Claude | lead | 1 | gui, browser | |
| codex | Codex | simple, implement, hard, lead | 4 |  | owner routing 2026-12-07: implementers run here by default |
| antigravity | Antigravity | simple, implement, hard, reviewer | 0 | | owner opens this slot; headless `agy -p` runs per platforms.md "Antigravity worker"; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 120 | 5 | daily | implementers and advisors spawned; PR reviews and review-fix rounds do not count (owner standing rule 2026-12-12) |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 4 | 1 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| D1 | [#3073 webhook dispatches central checks](cards/D1.md) |  | hard |  | codex | done | H1 | 3127 | r1 4 imp+4 sugg fixed; r2 2 imp+3 sugg fixed (22fcf01) | 2026-12-12T19:42 | 2d | merged 6b157d2 |
| D2 | [#3073 central concurrency groups, staging cleanup](cards/D2.md) |  | implement |  | codex | active | D1 |  |  | 2026-12-13T01:10 | 5h | card |
| H1 | #2975 data-plane gate cache, PR #3035 |  | reviewer |  |  | done |  | 3035 | r1 12 fixed + 12b; r2 delta converged, 2 sugg fixed | 2026-12-12T18:25 | 1d | merged; staging purge check is a REL gate (lead) |
| H2 | [#3049 410 too_large_in_git](cards/H2.md) |  | implement |  |  | done | H1 | 3126 | r1 code+errors+tests: converged, 3 sugg fixed (bc8b989) | 2026-12-12T19:46 | 3h | merged |
| Z1 | [#1803 requeue on source-commit drift](cards/Z1.md) |  | implement |  |  | done |  | 3113 | r1 2 imp+4 sugg fixed; r2 converged, 2 sugg fixed | 2026-12-12T20:00 | 6h | merged; owner may run find_source_drift.py before Hallu deploy |
| Z2 | #2292 nm000411 diagnosis |  | lead |  |  | done |  |  |  |  | 4h | diagnosed on #2292: stuck converting, no stale sweep; fix card proposed for 0.10.76; driver log is owner-side |
| M1 | [#3098 mirror ruleset with red BIDS check](cards/M1.md) |  | implement |  | codex | active | D1,H1 |  |  | 2026-12-13T01:10 | 1d | card (owner Q1 answer applied) |
| M2 | [#3094 finalize blame for unpublished upstream keys](cards/M2.md) |  | hard |  |  | done |  | 3114 | r1 code+errors+tests: 1 imp+4 sugg fixed, 1 filed #3116; r2 delta converged, 1 sugg being fixed | 2026-12-12T19:30 | 1d | merged |
| M3 | [#3079 lowercase run-together names](cards/M3.md) |  | hard |  |  | done |  | 3111 | r1 code+tests+errors: 2 imp+5 sugg fixed; r2 delta converged, 2 sugg + a flake being fixed | 2026-12-12T18:20 | 1.5d | merged; S1 and F1 unblocked |
| M4 | [#3071 mirror unread FIF imported unchecked, attested](cards/M4.md) |  | hard |  |  | review | M2,H1 | 3130 | r1 panel: code 3 imp + 3 sugg + ADR collision; tests 5 imp + 5 sugg; all accepted | 2026-12-12T19:49 | 1.5d | r4 fixes in (e582b08); r2 delta review; ADR to 0183 |
| M5 | [#3069 scrub bound input](cards/M5.md) |  | implement |  |  | done |  | 3108 | r1 code+errors+tests: 1 imp+3 sugg fixed; r2 delta: 1 imp (test) being fixed | 2026-12-12T18:20 | 6h | merged .github#180 307161c, #3108 ed74ea6; epic merged into M3 Z1 S2 S3 |
| M6 | [#3068 mirror license is upstream's](cards/M6.md) |  | implement |  |  | done |  | 3109 | r1 code+errors+tests+comments: 1 imp+4 sugg fixed, 1 rejected; r2 delta converged, 2 sugg being fixed | 2026-12-12T18:20 | 5h | merged |
| M7 | [#3067 quarantine recheck not_found_dataset](cards/M7.md) |  | hard |  |  | done |  | 3110 | r1 code+errors+tests: 0 crit/imp, 2 sugg accepted | 2026-12-12T18:20 | 1d | merged df10f05 |
| M8 | [#3029 annotations-budget refusal copy](cards/M8.md) |  | implement |  |  | done | M6 | 3121 | r1 4 lenses converged; 2 sugg fixed (02384b3) | 2026-12-12T22:40 | 3h | merged |
| S1 | [#3030 reader version bumps](cards/S1.md) |  | implement |  |  | done | M3 | 3129 | r1 code+tests: 1 imp + 2 sugg fixed (11f48f7); zip bumped too | 2026-12-12T20:01 | 5h | merged |
| S2 | [#3031 content-recovery error to stderr](cards/S2.md) |  | implement |  |  | done |  | 3115 | r1 code+tests: converged, 1 note filed #3123 | 2026-12-12T20:20 | 1h | merged |
| S3 | [#3048 heartbeats late between pulls](cards/S3.md) |  | implement |  |  | done |  | 3117 | r1 2 imp+1 sugg fixed; r2 delta converged | 2026-12-12T20:50 | 4h | merged |
| F1 | [#3007 identifier-screen concurrency flake](cards/F1.md) |  | implement |  |  | done | M3 | 3124 | r1 code+tests: 2 imp + 1 sugg fixed (abac24f) | 2026-12-12T23:45 | 4h | merged |
| F2 | [#3019 publication-review D1 timeout flake](cards/F2.md) |  | implement |  |  | done |  | 3119 | r1 code+tests: 1 imp fixed (98217ae); soak 20/20 at load up to 552 | 2026-12-12T21:00 | 3h | merged |
| F3 | [#3032 scrub verify budget flake](cards/F3.md) |  | implement |  |  | done |  | 3118 | r1 code+tests: 2 imp + 1 sugg fixed (8450ac2); shard check on #3099 | 2026-12-12T21:00 | 6h | merged |
| F4 | [#3066 derivative-relocate lease flake](cards/F4.md) |  | implement |  |  | review |  | 3122 |  | 2026-12-12T21:35 | 3h | gates green on quiet host (988f6bd); r1 review |
| C1 | [#2775 observer settle pass under 1,000 D1](cards/C1.md) |  | hard |  |  | done |  | 3120 | r1 code+errors+tests: 1 imp + 1 sugg fixed (09bee06), no r2 (small) | 2026-12-12T21:40 | 1d | merged |
| C2 | [#3038 compute_jobs column guard](cards/C2.md) |  | implement |  |  | done |  |  |  |  | 2h | closed by verification: guard on dev (#3045 FROZEN=83), stamp merge in 0197 (ADR 0177) |
| C3 | #3038 compute schema changes |  | hard |  |  | dropped | C2 |  |  |  | 1d | moved to 0.10.76 (#3038 part 2, drop merged tables) |
| P1 | nemar-process #188 (with #182, #186) |  | reviewer |  |  | done |  | np#188 | r1: 2 imp + 3 sugg accepted | 2026-12-12T21:44-08:00 | 1d | owner merged np#188 (68b7bb5); #182 #186 closed as carried |
| P2 | nemar-process #178 eegprep pin |  | reviewer |  | claude-opus | active | P1 | np#178 | r1 fixed (d670225); design question: floor_engine_differs refuses every old-pin floor under the new pin | 2026-12-13T00:01-08:00 | 4h | waits P2b on the same PR; then squash to np dev |
| P3 | [np#187 recipes job duration](cards/P3.md) |  | implement |  |  | review | P1 | np#192 |  | 2026-12-12T23:59 | 5h | np#192 4 shards, CI green; r1 review |
| P4 | [np#31 #168 Docker OOM exit 13](cards/P4.md) |  | hard |  | codex | active |  |  |  | 2026-12-13T01:10 | 3h | verification only: 300-run soak, then close np#31 #168 (fixed by np#173) |
| P5 | [np#27 #39 #157 pid-file races](cards/P5.md) |  | implement |  |  | done |  | np#189 | r1 code+errors+tests: converged; docstring + tallies added (60928da) | 2026-12-12T23:15 | 3h | merged np dev cdf0e86; np#27 #39 #157 closed with evidence |
| P6 | [np#120 floor SIGTERM timeout](cards/P6.md) |  | implement |  |  | done |  | np#190 | r1 converged; env comment (b316471); np#191 filed | 2026-12-12T23:15 | 5h | merged np dev; np#120 closed |
| P7 | docs#178, website#657 derivative store pages |  | reviewer |  |  | blocked | P1 | docs#178 web#657 | r1: all fixed (web 0be7963, docs e6f220b) | 2026-12-13T00:02-08:00 | 4h | merge gated on D5P (prod derivatives host route, owner word) and D4; propose moving P7 to 0.10.76 |
| GATE | Seam review, epic to dev |  | lead |  |  | todo | D1,D3,H1,H2,Z1,M1,M2,M3,M4,M5,M6,M7,M8,S1,S2,S3,F1,F2,F3,F4,C1,K1,K2,K3,A1,M4b |  |  |  | 1d | seam review + full CI; owner approves merge |
| REL | Release PR dev to main (0.10.75) |  | lead |  |  | todo | GATE |  |  |  | 2d | release review; owner merges |
| POST | Close milestone issues; carry-overs #2776 #2869 PEV |  | lead |  |  | todo | REL |  |  |  | 7d |  |
| O1 | Set nemarDatasets Actions budget (stopgap), rerun the 5 blocked validations of #3073 |  | lead |  |  | done |  |  |  |  |  | budget raised by owner 2026-12-12; 5 dispatches rerun, central validations running |
| O2 | Approve D3 sweep after the App delivery log shows a production push and a PR answered central_checks.sent |  | lead |  |  | owner |  |  |  |  |  | owner |
| O3 | #1379 owner-signed Hallu self-deploy once on the node |  | lead |  |  | owner |  |  |  |  |  | owner |
| O4 | #1122 remaining Hallu cutover follow-ons |  | lead |  |  | owner |  |  |  |  |  | owner |
| O5 | #1545 confirm biosigio on host, requeue nm000110, run collapsed-store sweep |  | lead |  |  | owner |  |  |  |  |  | owner |
| O6 | Delete old webhook token backup on Hallu |  | lead |  |  | owner |  |  |  |  |  | owner |
| O7 | Review and send OpenNeuro message draft |  | lead |  |  | owner |  |  |  |  |  | owner |
| A1 | ADR 0139 amendment: InC/1.0, OSF ProjectComponent |  | lead |  | claude-opus | done |  | 3107 | r1 comments 6 fixed (lead narrowed InC to non-waiver licenses) |  | 2h | merged 6a68c13 |
| K1 | contributor PR #3074 (#2952) |  | reviewer |  |  | blocked |  | 3074 |  | 2026-12-12T19:05 | 1d | r1 no Critical/Important; 1 test asked of contributor 2026-12-12; carry if none by 12-14 |
| K2 | contributor PR #3096 (#2920) |  | reviewer |  |  | blocked | A1 | 3096 | r1 code+tests: 2 imp + 3 sugg; asked of contributor 2026-12-12 |  | 1d | contributor fix by 12-14, else carry on a branch keeping his commits |
| K3 | contributor PR #3081 (#3060) |  | reviewer |  |  | blocked | K2 | 3081 | r1: 1 crit (cc0/pddl) + 3 imp + 1 sugg; asked of contributor; retargeted to epic |  | 1d | contributor fix by 12-14, else carry; merges after K2 |
| X1 | Brief: NEMAR as EEGDash query backend, cost and changes |  | lead |  |  | owner |  |  |  |  | 1d | brief written: x1-eegdash-backend-brief.md; owner reads and decides |
| D3 | [#3073 shim sweep: shims only, one commit per repo](cards/D3.md) |  | implement |  | codex | active | D1 |  |  | 2026-12-13T01:10 | 5h | card |
| M4b | [#3071 mirror ack accepts attested unchecked FIF](cards/M4b.md) |  | hard |  |  | todo | M4 |  |  |  | 1d | card |
| P2b | [np#178 admit floor from declared-equivalent engine](cards/P2b.md) |  | hard |  | claude-opus | review |  | np#178 |  | 2026-12-13T00:11 |  | review r1 running; CI green |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | #3098: a mirror published with a red BIDS check gets no branch ruleset. Which ruleset should it get? | Ruleset without the BIDS check (Recommended) / Full ruleset whatever the check shows | none | 2026-12-14T17:00 | closed | Full ruleset whatever the check shows; the BIDS exemption covers the import only, later changes must pass BIDS (owner, 2026-12-12) (owner, 2026-12-12T16:24-08:00) |
| Q2 | - | Upstream re-pull of a mirror whose upstream is still not BIDS-compliant: is it the import (exempt) or a later change (must pass BIDS)? | Exempt, like the import (Recommended) / Must pass BIDS | none | 2026-12-16T17:00 | closed | Exempt, like the import; App bypass carries the re-pull merge (owner, 2026-12-12) (owner, 2026-12-12T16:28-08:00) |
| Q3 | - | #3071: a refused FIF file in a mirror: per-key admin attestation, or leave it out of the mirror and record the gap? | Leave out, record the gap (Recommended) / Per-key attestation | none | 2026-12-16T17:00 | closed | Publish with an attestation that it is not checked or scrubbed; need to check almost every file (owner, 2026-12-12) (owner, 2026-12-12T16:28-08:00) |
| Q4 | - | Post the drafted replies on contributor PRs #3074-#3096? | Post them (Recommended) / Show me first / Do not post | none | 2026-12-14T17:00 | closed | Post them; EEGDash PRs #3083-#3086 get a hold note pending X1 (owner, 2026-12-12) (owner, 2026-12-12T16:28-08:00) |
| Q5 | - | With CENTRAL_CHECK_DISPATCH on, the publication BIDS gate reads the validator verdict (today: only that the dispatch ran). Depositor datasets with BIDS errors stay blocked. Accept? | Accept the stricter gate (Recommended) / Keep today's effect / Own switch | none | 2026-12-16T17:00 | closed | Accept the stricter gate; lead lists red depositor checks before the flip (owner, 2026-12-12) (owner, 2026-12-12T16:41-08:00) |
| Q6 | - | At the shim sweep, also disable Actions in each dataset repo? | Disable Actions (Recommended) / Remove only the shims | none | 2026-12-16T17:00 | closed | Disable Actions in dataset repos at the sweep and while the switch is on (owner, 2026-12-12) (owner, 2026-12-12T16:41-08:00) |
| Q7 | - | Agents today is 51 of 60 at 19:27; the queue (reviews, second rounds, D1, P5/P6/F1/F3 reviews) needs about 15 more before midnight. Raise today's limit to 80, or hold at 60 and resume after midnight? | Raise to 80 today (Recommended) / Hold at 60, resume after midnight | none | 2026-12-12T21:00 | closed | Raise to 80 today (owner, 2026-12-12 19:30) (owner, 2026-12-12T19:30-08:00) |
| Q8 | - | nemar-process #188 (B6, carrying #182 and #186) is reviewed and green, but dev's ruleset requires a code-owner review, which GitHub does not accept from the PR's own author. Will you squash-merge it? | I squash-merge it now (Recommended) / Add a code-owner reviewer / Hold | none | - | closed | Owner squash-merges np#188 (2026-12-12) (owner, 2026-12-12T23:58-08:00) |
| Q9 | - | np#178 new eegprep pin: floor_engine_differs would refuse every existing floor as an ICA parent. Hold pin to 0.10.76 with a design card, or engine tolerance now? | Hold to 0.10.76 + design card (Recommended) / Engine tolerance now / Re-make floors | none | - | closed |  |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|
| P1 | 2026-12-12T18:13-08:00 | 0.10.76 card: stale zarr conversion sweep (record start, treat silent conversion as retryable failure) from Z2 | nm000411 stuck pending after a converting callback; no sweep catches it | open |
| P2 | 2026-12-13T00:07-08:00 | Move P7 (docs#178, website#657) to 0.10.76 unless D5P lands in 0.10.75 | both PRs describe derivatives.nemar.org, which has no production route until D5P; docs also waits on D4 | open |

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| cx-M3-01a26d25-6ac7 | implementer | codex | gpt-6.2-sol high | M3 | 18:20 | done |
| cx-M5-01a26d25-6af8 | implementer | codex | gpt-6.2-sol medium | M5 | 18:20 | done |
| cx-M6-01a26d25-6b9a | implementer | codex | gpt-6.2-sol medium | M6 | 18:20 | running |
| cx-M7-01a26d25-6be9 | implementer | codex | gpt-6.2-sol high | M7 | 18:20 | done |
| rv-H1-code-errors | reviewer | claude-worker | Opus medium | H1 | 18:25 | done |
| rv-H1-tests-comments | reviewer | claude-worker | Opus medium | H1 | 18:25 | done |
| rv-A1 | reviewer | claude-opus | Opus medium | A1 | 18:40 | done |
| fx-H1-r1 | implementer | claude-worker | Opus high | H1 | 18:55 | done |
| rv-K1 | reviewer | claude-worker | Opus medium | K1 | 19:05 | done |
| adv-M4 | advisor | claude-opus | Opus xhigh | M4 | 19:05 | done |
| cx-M2-01a26d2e-169a | implementer | codex | gpt-6.2-sol high | M2 | 19:30 | running |
| rv-M5 | reviewer | claude-worker | Opus medium | M5 | 19:30 | done |
| rv-M7 | reviewer | claude-worker | Opus medium | M7 | 19:45 | done |
| rv-M6 | reviewer | claude-worker | Opus medium | M6 | 20:00 | done |
| rv-M2 | reviewer | claude-opus | Opus medium | M2 | 20:45 | done |
| rv-M6-r2 | reviewer | claude-worker | Opus medium | M6 | 21:20 | done |
| rv-M5-r2 | reviewer | claude-worker | Opus medium | M5 | 21:50 | done |
| rv-M3-r2 | reviewer | claude-worker | Opus medium | M3 | 22:15 | done |
| rv-M2-r2 | reviewer | claude-opus | Opus medium | M2 | 22:35 | done |
| rv-Z1 | reviewer | claude-opus | Opus medium | Z1 | 23:30 | done |
| rv-H1-r2 | reviewer | claude-worker | Opus medium | H1 | 23:55 | done |
