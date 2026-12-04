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
| Handoff | See the December 4 10:33 PT Codex handoff below. Read the lead mailbox from line 33 on resume. |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2813-epic-g1b-test-isolation |
| Manager id | program-lead |
| State | running |
| Cadence | Bounded waits up to 10m; act earlier when new evidence arrives |
| Last tick | 2026-12-04T15:35-08:00 |
| Next tick | 2026-12-04T16:05-08:00 |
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
| Agents today | 50 | 36 | daily | board reset at local midnight (08:00 UTC), lead ruling 2026-12-04 |
| Security agents S1 | 6 | 5 | never | outside the daily count, lead 2026-12-04, for the production-key card only |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 3 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|
| W0 | pre-screen the 34 likely fixed issues | 2 | done | PS-A and PS-B verdicts in; CLOSE rows closed with evidence |

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PS-A | Pre-screen sweep batch A (17) | W0 | worker | none | claude-worker | done | - | - | - | 2026-12-03T15:58 | 3h | 17 verdicts; closures in A7 |
| PS-B | Pre-screen sweep batch B (17) | W0 | worker | none | claude-worker | done | - | - | - | 2026-12-03T15:58 | 3h | 17 verdicts; closures in A7 |
| R2709 | Review outside PR 2709 for 2622 | - | reviewer | none | - | blocked | - | 2709 | r1 contract+verification: 4 Important, changes requested | 2026-12-03T15:59 | 1h | author deadline 2026-12-05T17:00; then maintainer pushes consolidation |
| A1 | Migration number guard 2128 | - | worker | none | - | done | - | 2760 | r1 panel 4 Important 2 Moderate fixed; r2 delta clean | 2026-12-03T16:01 | 4h | merged c057373e |
| A2 | Loopback-only unit tier 2724 | - | worker-hard | none | - | done | - | 2763 | r1 panel 2 Important 4 Moderate fixed; r2 delta 1 Important fixed (manager revert check: 25 pass 1 fail) | 2026-12-03T16:06 | 1d | merged 749280e6 (guard half); fixture half handed to the OpenNeuro stream |
| A3 | Home-directory guard 1349 | - | worker | none | - | done | A2 | 2790 | r1 panel 1 Important (design) 6 Moderate fixed; r2 delta 1 Moderate fixed (db29080d), manager verified | 2026-12-03T18:28 | 4h | merged 6f06596a |
| A4 | Seeded GitHub logins 1057 | - | worker | none | - | done | - | 2765 | r1 panel 2 Important 4 Moderate fixed; r2 delta clean | 2026-12-03T16:15 | 4h | merged 2567f0c9; lead seeds dev after the epic merges |
| A5 | Fixture ids from a counter 2424 | - | worker | none | - | done | - | 2762 | r1 contract+verification: 2 Important, 3 Moderate, all fixed (record on PR); not substantial | 2026-12-03T16:08 | 3h | merged e7fe723b into the epic |
| A6 | One workerd MD5 shim 2679 | - | worker-light | none | - | done | - | 2770 | r1 contract clean; verification 2 Moderate + 2 small fixed (not substantial) | 2026-12-03T16:16 | 2h | merged f0816747 (publish gate per lead ruling) |
| A7 | Sweep closures and CODE items | - | reviewer | none | - | blocked | PS-A,PS-B | - | - | 2026-12-03T16:07 | 3h | 18 closed, 7 moved; remaining production reads are with the lead, outside G1b |
| GATE-A | G1a epic-to-dev PR | - | reviewer | none | - | dropped | A1,A2,A3,A4,A5,A6,A7 | - | - | - | 1d | Superseded by EPIC-G1a (#2801), merged as 5a18112f |
| A8 | Retire hallu QA sync script 1764 | - | worker-light | none | - | done | - | 2767 | r1 single: 3 Moderate comment fixes (not substantial) | 2026-12-03T16:31 | 2h | merged 8b7ad7e2; owner step on the processing host |
| A9 | Dev allow-list refuses domains 1280 | - | worker | none | - | owner | - | 2772 | r1 panel 1 Medium 4 Low 4 tests fixed; r2 delta clean | 2026-12-03T16:50 | 3h | Outside G1b by lead ruling. #2772 stays draft targeting dev. After Q1 answer or Dec 5 17:00 PT default, retarget and re-gate for a later release. |
| B0 | Rank unrelated CI failures (G1b input) | - | worker | none | claude-worker | done | - | - | - | 2026-12-03T16:50 | 4h | research/flakes-2026-12-03.md: nightly 2 green, 5 fail, 24 cancelled at 50 min (needs ~100 min serial); top flake zarr-source-check |
| A10 | German locale survives a slow runner 2771 | - | worker | none | - | done | - | 2774 | r1 single 1 Important 3 Moderate fixed (verified 8 pass) | 2026-12-03T17:00 | 3h | merged 4b9b9418 (publish gate per lead ruling) |
| A11 | Idempotent npm preview publish | - | worker | none | - | done | - | 2782 | r1 single 1 Important 1 Moderate 2 Low fixed; r2 delta clean | 2026-12-03T17:40 | 3h | merged 01e5de74 |
| A12 | Pipeline-run test budget 2751 | - | worker | none | - | done | - | 2784 | r1 single: 3 Moderate fixed (verified order fix); not substantial | 2026-12-03T17:45 | 3h | merged a8051b98 (one rerun: an unrelated 5 s flake, quarantined) |
| EPIC-G1a | G1a epic to dev | - | manager | none | - | done | - | 2801 | seam r1: 2 Important (records) fixed, 1 Moderate fixed in 2803; not substantial, no r2 | 2026-12-03T19:30 | 4h | Merged to dev by lead as 5a18112f; historical |
| A13 | Locale budget fits job (seam F3) | - | worker | none | - | done | - | 2803 | r1 single: 2 Moderate 1 Minor fixed (23c7651a), manager verified | 2026-12-03T19:40 | 2h | merged c1176887 |
| B2 | Miniflare isolation 2434 | - | worker-hard | none | - | done | - | 2821 | r1 panel: contract 1 I 1 M 1 Minor; verification 1 I 1 M; all fixed at a8cb3c48; not substantial; manager ran guard 3x (4 pass each) | 2026-12-03T20:40 | 6h | merged 0760aa3d (Tests 47296168902 green at a8cb3c48); unblocks B3, B2b, B5c, B2c |
| B1 | Sharded nightly alerts on cancel 1438 | - | worker | none | - | done | - | 2816 | r1 single: 2 Moderate fixed (8a84d0c3) plus limit 33 (90e95681), manager verified | 2026-12-03T20:50 | 4h | merged aa842f89 (Tests 47273888343 green at c4903025) |
| B7 | Tracked quarantine list | - | mechanical | none | - | done | - | 2817 | r1 single: 2 Important 2 Moderate fixed (3bd1dd7e), manager verified | 2026-12-03T20:55 | 2h | merged ab65aa9f (Tests green at 78fd24c9) |
| S1 | No CI key reaches production 2822 | - | worker-hard | none | - | done | B1 | 2830 | r1 panel 3 Moderate 2 Minor fixed (0a28fcfc, revert checks logged); r2 delta clean | 2026-12-03T21:24 | 8h | Merged fbf34e85; proof in api-test and e2e-sandbox; #2822 closure waits on first nightly, release e2e-upload and post-release passwordless-auth |
| B4 | No test signals the shared process 2823 | - | worker | none | - | done | - | 2840 | r1 panel: 1 Moderate 4 Minor fixed (e10ef044); not substantial; manager verified (32 pass; kill(0) revert check fails then restored) | 2026-12-04T00:02 | 3h | merged 098899ac (Tests 47295878779 green at e10ef044) |
| B3 | Timing tests independent of load 2377 | - | worker-hard | none | - | done | B2 | 2847 | Lead r2 all r1 items fixed. Both stale timing rows addressed at a7c98976 and verified; no third review. | 2026-12-04T00:49-08:00 | 8h | Merged 4ba8f4aa (Tests 47371507650 success at a7c98976); #2849 included. Preserve Release A assertions at dev sync. |
| B2b | Sync proxy loses step (diagnose, fix class) | - | worker-hard | none | - | done | B2 | 2848 | Lead r2 cleared all r1 fixes. Header-only nit fixed and independently verified at ba03ac55; no third review. | 2026-12-04T00:56-08:00 | 8h | Merged 5ff5f7c0 (Tests 47373530758 success at ba03ac55 and publish passed). B2c now unblocked. |
| B2c | [Remaining Miniflare callers](cards/B2c.md) | - | worker | none | codex | done | B2b | 2858 | r1 lead: both findings fixed and verified at 557693ce. No delta round. PR comment 7418316746. | 2026-12-04T08:25-08:00 | 4h | Merged as d213dca0. Tests 47383613662 completed/success at 557693ce; publish passed. B2d unblocked. |
| B5 | Annex gate leg and live jobs after deploy 2688 1798 | - | worker | none | - | done | S1 | 2841 | r1 six findings fixed at e3a8a27a; lead r2 delta clean at same head (PR comment 7406036460) | 2026-12-04T00:02 | 5h | Merged 41b9da55; Tests 47297048092 success at e3a8a27a; annex 100/100 across 6 files, none skipped |
| B5c | No duplicate production deploy gate 2420 | - | worker-hard | none | - | done | S1,B2 | 2845 | Lead r1: 1 Important, 2 suggestions fixed. Lead r2 clean at b60c4b8f (all resolved). | 2026-12-04T00:32-08:00 | 6h | Merged by lead as f498099b after round 2 and green phase Tests. First release exercise belongs to the lead. |
| B6 | [Abandoned attempt isolation](cards/B6.md) | - | worker-hard | none | - | done | S1,B4 | 2846 | Lead r2 all r1 items fixed. Cache fallback and positive group PID guard fixed and verified at acfe584a; no third review. | 2026-12-04T00:45-08:00 | 6h | Merged 2c974bb3 (Tests 47371613938 success at acfe584a, publish passed). |
| B2d | [Type-check lifecycle guard](cards/B2d.md) | - | worker | none | codex | done | B2c | 2862 | r1 lead: timer and URL fixes verified at c6f41fd8; digest cast fallback verified per review. No delta round. Comment 7419233047. | 2026-12-04T09:21-08:00 | 4h | Merged as bc5a248c. Tests 47390482342 completed/success at c6f41fd8; publish passed. Final dev sync and seam review next. |
| GATE-B | G1b seam and epic-to-dev PR | - | worker-hard | none | codex | done | B2d | 2871 | seam r1: 5 findings fixed; owner items (mesh-store-d1, ADR 0162) done; r2 delta clean, nit fixed 62562517 (local) | 2026-12-04T09:56-08:00 | 4h | Merged fee905e6 (Tests success at 672f73bd, 30 pass 2 skip). Closed #2813 #2849 #2837 #2207 #2431 #2823 #2688 #2420 #1438. #2822, #1798 wait on observed runs. |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | A9 | Does DEV_EMAIL_ALLOWLIST hold only exact addresses today (A9 makes the matcher refuse @domain entries)? | Proceed, no domain entry (Recommended) / Hold A9 until the owner checks | Proceed, no domain entry | 2026-12-05T17:00 | open |  |
| Q2 | A2 | 2724 fixture fix needs a 15-line test seam in src/lib/import-openneuro.ts (OpenNeuro epic territory): who lands it? | Hand the patch to the OpenNeuro epic (Recommended) / Grant G1 the lines in the G1a epic | Hand the patch to the OpenNeuro epic | 2026-12-05T17:00 | closed | Hand the patch to the OpenNeuro epic (lead ruling) (owner, 2026-12-03T17:43-08:00) |
| Q3 | A11 | Publish check cancelled by GitHub after a successful publish (version on npm): accept as green for phase merges when every Tests check passes? | Accept with the npm read-back, logged per PR (Recommended) / Merge the epic into each PR branch for fresh runs | Merge the epic into each PR branch for fresh runs | 2026-12-03T18:45 | closed | Accept with the npm read-back, logged per PR (lead ruling) (owner, 2026-12-03T17:43-08:00) |
| QB2B-TS | B2b | How should #2848 handle the guard TypeScript registration that exposes 61 out-of-scope errors? | Register helper, retain runtime guard (Recommended) / Grant bounded same-epic scope for both entries | none | 2026-12-04T02:45-08:00 | closed | Register the helper in B2b. Register the guard with zero new diagnostics in B2c, inside #2813. (lead, 2026-12-04T07:57-08:00) |
| GATE-B3 | B3 | How should G1b retain OpenNeuro Release A’s queue-budget and snapshot-time assertions when B3 renames the integration test? | Carry dev assertions into the renamed test (Recommended) / Keep separate test coverage for Release A | none | 2026-12-04T11:00 | closed | Carry both dev assertions into the renamed unit-pure test with loopback services and fail-closed fetch; demonstrate each assertion fails on its individual reverted behavior. (lead, 2026-12-04T08:04-08:00) |
| GATE-A9 | A9 | May G1b open its final PR with A9 held if Q1 is still open when the remaining phases finish? | Keep A9 held and open G1b final PR (Recommended) / Hold the final PR for Q1 | none | 2026-12-04T12:00 | closed | Open the epic-to-dev PR with A9 held as a draft targeting dev. Q1 stays pending. A9 ships separately in a later release. (lead, 2026-12-04T08:18-08:00) |
| QB2C-TS | B2c | May B2c continue the caller migration while the lead resolves the guard registration’s 61 transitive TypeScript diagnostics? | Continue caller migration; assign guard scope inside #2813 (Recommended) / Keep B2c atomic and grant a bounded dependency fix | none | 2026-12-04T09:00 | closed | Run the caller migration in B2c. B2d fixes type boundaries and registers the guard after B2c merges, within #2813. (lead, 2026-12-04T08:31-08:00) |
| QB2C-0141 | B2c | May B2c make the migration 0141 scenarios independently recreate their existing state on both engines? | Authorize a test-only per-scenario fixture (Recommended) / Preserve the atomic 0141 scenario and test recovery around it | none | 2026-12-04T09:00 | closed | Granted: recreate migration 0141 pre-state per case on SQLite and D1, preserve all assertions, and run separately and in order. Escalate any other coupled caller individually. (owner, 2026-12-04T08:40-08:00) |
| QB2D-IMPORTS | B2d | May B2d align the types in four more files reached through the lifecycle fixture on the merged B2c parent? | Authorize the four files for type-only fixes (Recommended) / Specify a narrower boundary that keeps the gate and runtime coverage | none | 2026-12-04T10:00-08:00 | closed | Granted: type-only changes in the four named files for seven diagnostics. Preserve bytes, hashing, routing and parsing. Keep both compilers, runtime coverage and ratchet gates. (owner, 2026-12-04T09:26-08:00) |
| QB2G-ACK | GATE-B | May the G1b gate include the existing typed JSON reader at the one newly reached OpenNeuro auto-ack parse call site? | Authorize the one type-only call-site change (Recommended) / Specify another route to both clean compilers | none | 2026-12-04T11:00-08:00 | closed | Granted: use the existing JSON reader at the one auto-ack parse site, preserve request and result semantics, and include it in the final PR body. (owner, 2026-12-04T10:09-08:00) |
| Q-B4 | - | nemar-process #164 (b4) merged to its dev at 18:56Z; CI checks out nemar-process dev, so compute-recipes-process-drift fails unit-pure shard 3 on every nemar-cli PR (#2871 included) until #2866 lands. How to unblock? | Pin CI's nemar-process checkout to the last b3 commit until #2866 (Recommended) / Finish the b4 release sequence now and land #2866 first / Merge #2871 over this one red check | none | 2026-12-04T17:00-08:00 | answered | Pin CI to b3 (owner, 2026-12-04) (owner, 2026-12-04T13:22-08:00) |
| Q-SCOPE | - | G1b seam review: descope the unfinished goals from #2813 (G9 #2772 allow-list, G5 rest of Miniflare suites #2859, G6 #2377 re-pull setup) so it closes at the #2871 merge? | Descope all three to their own issues (Recommended) / Keep #2813 open until they land / Migrate mesh-store-d1 in #2871 and descope the rest | none | 2026-12-04T17:00-08:00 | answered | Migrate mesh-store-d1 in #2871 and descope the rest (owner) (owner, 2026-12-04T15:03-08:00) |
| Q-ADR162 | - | ADR 0162 (default data host derives from the API host) is 'proposed' while #2871 ships it and ADR 0114 says it is superseded by it. Accept 0162 at the merge? | Accept ADR 0162 in #2871 (Recommended) / Keep proposed; reword 0114 and the code comment | none | 2026-12-04T17:00-08:00 | answered | Accept ADR 0162 in #2871 (owner) (owner, 2026-12-04T15:03-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|
| P1 | 2026-12-03T21:09-08:00 | B2b: compute-derivatives' second cascade, Miniflare's synchronous proxy channel loses step (AssertionError message?.id === id) and every later sync read fails; seen on the unchanged base file (41 of 137 failed in 1 of 2 runs) | B2 implementer measured it; not covered by an R2-only probe | accepted |

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| ps-a | pre-screen A | claude-worker | Opus medium | PS-A | 2026-12-03T15:58 | done |
| ps-b | pre-screen B | claude-worker | Opus medium | PS-B | 2026-12-03T15:58 | done |
| impl-a1 | implementer | claude-worker | Opus medium | A1 | 2026-12-03T16:01 | done |
| rev-2709-contract | reviewer | - | Opus medium | R2709 | 2026-12-03T16:12 | done |
| rev-2709-verify | reviewer | - | Opus medium | R2709 | 2026-12-03T16:12 | done |
| adv-1057 | advisor | claude-opus | Opus xhigh | A4 | 2026-12-03T16:03 | done |
| impl-a5 | implementer | claude-worker | Opus medium | A5 | 2026-12-03T16:08 | done |
| impl-a2 | implementer | claude-worker | Opus high | A2 | 2026-12-03T16:06 | done |
| rev-2760-contract | reviewer | - | Opus medium | A1 | 2026-12-03T16:15 | done |
| rev-2760-verify | reviewer | - | Opus medium | A1 | 2026-12-03T16:15 | done |
| impl-a6 | implementer | claude-worker | Haiku max | A6 | 2026-12-03T16:16 | done |
| impl-a4 | implementer | claude-worker | Opus medium | A4 | 2026-12-03T16:25 | done |
| rev-2762-contract | reviewer | - | Opus medium | A5 | 2026-12-03T16:22 | done |
| rev-2762-verify | reviewer | - | Opus medium | A5 | 2026-12-03T16:22 | done |
| rev-2765-contract | reviewer | - | Opus medium | A4 | 2026-12-03T16:50 | done |
| rev-2765-verify | reviewer | - | Opus medium | A4 | 2026-12-03T16:50 | done |
| impl-a8 | implementer | claude-worker | Haiku max | A8 | 2026-12-03T16:31 | done |
| rev-2760-delta | reviewer | - | Opus medium | A1 | 2026-12-03T16:45 | done |
| rev-2763-contract | reviewer | - | Opus medium | A2 | 2026-12-03T16:45 | done |
| rev-2763-verify | reviewer | - | Opus medium | A2 | 2026-12-03T16:45 | done |
| rev-2765-delta | reviewer | - | Opus medium | A4 | 2026-12-03T16:48 | done |
| rev-2767 | reviewer | - | Opus medium | A8 | 2026-12-03T16:48 | done |
| impl-a9 | implementer | claude-worker | Opus medium | A9 | 2026-12-03T16:50 | idle |
| b0 | research | claude-worker | Opus medium | B0 | 2026-12-03T16:50 | done |
| impl-a10 | implementer | claude-worker | Opus medium | A10 | 2026-12-03T17:00 | done |
| rev-2770-contract | reviewer | - | Opus medium | A6 | 2026-12-03T16:58 | done |
| rev-2770-verify | reviewer | - | Opus medium | A6 | 2026-12-03T16:58 | done |
| rev-2772-contract | reviewer | - | Opus medium | A9 | 2026-12-03T16:55 | done |
| rev-2772-verify | reviewer | - | Opus medium | A9 | 2026-12-03T16:55 | done |
| rev-2763-delta | reviewer | - | Opus medium | A2 | 2026-12-03T17:05 | done |
| rev-2774 | reviewer | - | Opus medium | A10 | 2026-12-03T17:05 | done |
| rev-2772-delta | reviewer | - | Opus medium | A9 | 2026-12-03T17:15 | done |
| impl-a11 | implementer | claude-worker | Opus medium | A11 | 2026-12-03T17:40 | done |
| impl-a12 | implementer | claude-worker | Opus medium | A12 | 2026-12-03T17:45 | done |
| rev-2782 | reviewer | - | Opus medium | A11 | 2026-12-03T17:55 | done |
| rev-2782-delta | reviewer | - | Opus medium | A11 | 2026-12-03T18:15 | done |
| rev-2784 | reviewer | - | Opus medium | A12 | 2026-12-03T18:00 | done |
| impl-a3 | implementer | claude-worker | Opus medium | A3 | 2026-12-03T18:28 | done |
| rev-2790-contract | reviewer | - | Opus medium | A3 | 2026-12-03T18:37 | done |
| rev-2790-verify | reviewer | - | Opus medium | A3 | 2026-12-03T18:37 | done |
| rev-2790-delta | reviewer | - | Opus medium | A3 | 2026-12-03T18:50 | done |
| rev-2801-seam | reviewer | - | Opus medium | EPIC-G1a | 2026-12-03T19:30 | done |
| impl-a13 | implementer | claude-worker | Opus medium | A13 | 2026-12-03T19:40 | done |
| rev-2803 | reviewer | - | Opus medium | A13 | 2026-12-03T19:45 | done |
| impl-b2 | implementer | claude-worker | Opus high | B2 | 2026-12-03T20:40 | idle |
| impl-b1 | implementer | claude-worker | Opus medium | B1 | 2026-12-03T20:50 | done |
| impl-b7 | implementer | claude-worker | Haiku max | B7 | 2026-12-03T20:55 | done |
| rev-2816 | reviewer | - | Opus medium | B1 | 2026-12-03T20:57 | done |
| rev-2817 | reviewer | - | Opus medium | B7 | 2026-12-03T21:00 | done |
| rev-2821-contract | reviewer | - | Opus medium | B2 | 2026-12-03T21:12 | done |
| adv-s1 | advisor | claude-opus | Opus high | S1 | 2026-12-03T21:16 | done |
| impl-s1 | implementer | claude-worker | Opus high | S1 | 2026-12-03T21:24 | done |
| rev-2830-contract | reviewer | - | Opus medium | S1 | 2026-12-03T21:54 | done |
| rev-2830-verify | reviewer | - | Opus medium | S1 | 2026-12-03T21:54 | done |
| rev-2830-delta | reviewer | - | Opus medium | S1 | 2026-12-03T22:07 | done |
| rev-2821-verify | reviewer | - | Opus medium | B2 | 2026-12-04T00:02 | done |
| impl-b4 | implementer | claude-worker | Opus medium | B4 | 2026-12-04T00:02 | done |
| impl-b5 | implementer | claude-worker | Opus medium | B5 | 2026-12-04T00:02 | done |
| adv-b5c | advisor | claude-opus | Opus xhigh | B5c | 2026-12-04T00:02 | done |
| impl-b2-fix | implementer | claude-worker | Opus high | B2 | 2026-12-04T00:08 | done |
| rev-2840-contract | reviewer | - | Opus medium | B4 | 2026-12-04T00:08 | done |
| rev-2840-verify | reviewer | - | Opus medium | B4 | 2026-12-04T00:08 | done |
| rev-2841-contract | reviewer | - | Opus medium | B5 | 2026-12-04T00:14 | done |
| rev-2841-verify | reviewer | - | Opus medium | B5 | 2026-12-04T00:14 | done |
| 01a2402e-c2f4-7ca2-9511-4cb42de27669 | implementer r1 | codex | gpt-6.2-sol xhigh | B3 | 2026-12-04T00:33-08:00 | lost |
| 01a2402e-c778-7842-ab54-f73e6e395613 | implementer r1 | codex | gpt-6.2-sol xhigh | B2b | 2026-12-04T00:33-08:00 | lost |
| 01a2402e-cbfe-79e1-965f-6b44de3c7680 | implementer r1 | codex | gpt-6.2-sol xhigh | B5c | 2026-12-04T00:33-08:00 | lost |
| 01a24034-ef7c-72a3-8a22-92bbde815c50 | implementer r1 continuation | codex | gpt-6.2-sol xhigh | B3 | 2026-12-04T00:39-08:00 | reported |
| 01a24034-f10e-7b31-be6c-d5ffc1549ec0 | implementer r1 continuation | codex | gpt-6.2-sol xhigh | B2b | 2026-12-04T00:39-08:00 | reported |
| 01a24034-f2ef-7b33-80f2-df1ce8b7a99b | implementer r1 continuation | codex | gpt-6.2-sol xhigh | B5c | 2026-12-04T00:39-08:00 | reported |
| 01a2403b-1a99-7c30-9c3e-0350c1221275 | implementer r1 | codex | gpt-6.2-sol xhigh | B6 | 2026-12-04T00:46-08:00 | reported |
| 01a2403e-dbc0-70b0-81eb-653eb85a30aa | implementer r1 continuation | codex | gpt-6.2-sol xhigh | B3 | 2026-12-04T00:50-08:00 | reported |
| 01a24045-1725-70f3-92d0-89a972399afc | implementer r1 continuation | codex | gpt-6.2-sol xhigh | B2b | 2026-12-04T00:56-08:00 | reported |
| 01a2404e-fae0-7a93-a0d0-e11fa5d9f27e | fix implementer for r1 findings | codex | gpt-6.2-sol xhigh | B5c | 2026-12-04T01:07-08:00 | reported |
| 01a24054-4dec-7383-9a76-f125561e1875 | fix implementer for r1 findings | codex | gpt-6.2-sol medium | B2b | 2026-12-04T01:13-08:00 | reported |
| 01a24054-515c-7d70-ba9d-321c58f963d4 | fix implementer for r1 findings | codex | gpt-6.2-sol xhigh | B6 | 2026-12-04T01:13-08:00 | reported |
| 01a24057-075c-7872-b7c0-747d17afeb41 | fix implementer for r1 findings | codex | gpt-6.2-sol xhigh | B3 | 2026-12-04T01:16-08:00 | reported |
| 01a241c7-7e1e-7ec0-ab6d-2a4efb07b92d | round 1 fix continuation | codex | gpt-6.2-sol xhigh | B2b | 2026-12-04T08:00-08:00 | reported |
| 01a241c7-7ef1-7192-80ae-daa0ed6a61e1 | round 2 final fixes | codex | gpt-6.2-sol medium | B3 | 2026-12-04T08:00-08:00 | reported |
| 01a241c7-8028-7df2-93cc-86a73d1318d9 | round 2 final fixes | codex | gpt-6.2-sol medium | B6 | 2026-12-04T08:00-08:00 | reported |
| 01a241d2-59db-78c1-a546-d31e3cb2ee11 | round 2 final comment | codex | gpt-6.2-sol medium | B2b | 2026-12-04T08:10-08:00 | reported |
| 01a241df-7232-79e0-8b26-090b0d22387a | implementer r1 | codex | gpt-6.2-sol medium | B2c | 2026-12-04T08:25-08:00 | reported |
| 01a241e5-7272-7602-a193-7fadf87eac59 | implementer r1 continuation | codex | gpt-6.2-sol medium | B2c | 2026-12-04T08:32-08:00 | reported |
| 01a241ed-66b2-7103-8f10-0eb0df26ca2d | implementer r1 continuation | codex | gpt-6.2-sol medium | B2c | 2026-12-04T08:40-08:00 | reported |
| 01a24202-a6fb-7910-a209-c8fac55dd5dd | implementer r1 fixes | codex | gpt-6.2-sol medium | B2c | 2026-12-04T09:03-08:00 | reported |
| 01a24213-c8e5-7aa2-9a6d-76d6e22b3acf | implementer r1 | codex | gpt-6.2-sol medium | B2d | 2026-12-04T09:21-08:00 | reported |
| 01a24218-13c3-73e2-9b2b-ba159eca5690 | implementer r1 continuation | codex | gpt-6.2-sol medium | B2d | 2026-12-04T09:26-08:00 | reported |
| 01a24223-b6ce-7073-8ccc-5c05afac5e65 | implementer r1 fixes | codex | gpt-6.2-sol medium | B2d | 2026-12-04T09:39-08:00 | stopped |
| 01a24226-2c53-7a90-be8f-95aa5815784a | implementer r1 fixes continuation | codex | gpt-6.2-sol medium | B2d | 2026-12-04T09:42-08:00 | reported |
| 01a24233-7f9d-7a32-bc59-1137d8b12cb0 | gate implementer r1 | codex | gpt-6.2-sol xhigh | GATE-B | 2026-12-04T09:56-08:00 | reported |
| 01a2423c-6cab-7d73-b8d8-db4f08e620c8 | gate continuation after dev advanced | codex | gpt-6.2-sol xhigh | GATE-B | 2026-12-04T10:06-08:00 | reported |

## Previous Codex handoff, 2026-12-04

Paused at the lead-only gate. The phase PRs and evidence take precedence over the earlier handoff.
The inbox was processed through line 15. Start by reading any later entries and taking the lease as `g1-ci-foundation`.

- Epic #2813, milestone 0.10.71, branch `feature/issue-2813-epic-g1b-test-isolation`.
  Latest verified epic head `f498099b`, Tests run 47313182743 succeeded. B5c #2845 merged there.
- B6 #2846, head `5fc4d9ca`, Tests 47313500431 and PR checks passed. Round 2 requested after the base merge.
  B3 #2847, head `547cc2ee`, Tests 47313510424 and PR checks passed. Round 2 requested after the base merge, with #2849 included.
  Both base merges preserved the phase patches. Merge each only once the lead's findings are resolved and the pinned head passes the full gate again.
- B2b #2848 is still at `fc10f6ca`. The three review-fix paths remain local in `g1b-b2b`.
  Q `QB2B-TS` asks the lead to rule on the guard's TypeScript registration, which exposes 61 errors outside the card.
  Helper-only typecheck passes. Preserve the local changes and continue the same fix round after the ruling.
  Dispatch B2c only after B2b merges.
- A9 draft #2772 still targets `dev` and waits on Q1, due 2026-12-05 17:00 PT. The stated default is defined on the board.
- No Codex implementer is running. B5c's clean worktree was removed. B3 and B6 worktrees remain on their pre-base-merge worker heads.
  Fix-round reports and transcripts are under the session scratchpad's `g1-ci-foundation/<card>/r2/`.
- At the epic-to-dev gate, sync the current `dev`. If #2852 has landed, remove the temporary ADR 0162 tolerated gap because the epic supplies that ADR. Request the lead's seam review and require green CI.
  The lead owns the epic merge and release. Keep #2822 open for the first nightly, release e2e-upload and post-release passwordless-auth checks.

## Lead handoff, 2026-12-04 08:37 PT

- Epic #2813, milestone 0.10.71, is at `5ff5f7c0`. Exact-head push Tests 47375543829 completed successfully.
  This session merged B3 #2847 as `4ba8f4aa`, B6 #2846 as `2c974bb3`, and B2b #2848 as `5ff5f7c0`.
  All three passed the lead's review, the scoped final-fix verification, exact-head Tests, and publish.
- B2c has a clean worktree at `g1b-b2c` and no PR. No workers are running.
  The lead authorized caller migration separately from guard type-checking.
  The continuation found that migration 0141's later tests require the schema and rows created by its first test.
  `QB2C-0141` asks the lead to authorize a test-only fixture that recreates the existing state per scenario on both engines.
  Intake receipts are in the scratchpad at `g1-ci-foundation/B2c/r1/` and `g1-ci-foundation/B2c/r1-scope-cleared/`.
- Resume B2c in its existing worktree after the ruling, then dispatch [B2d](cards/B2d.md) after B2c merges.
  B2d owns guard registration and the type-boundary fixes under the lead's separate scope. The final PR requires both cards.
- At the final sync, merge current `dev`, preserve the lead-approved OpenNeuro queue and snapshot assertions in the renamed unit-pure test, and remove the temporary ADR 0162 gap.
  Open the final PR, request a seam review through the lead, and verify the required CI. The lead owns the merge and all releases.
- A9 #2772 stays draft on `dev` outside G1b for Q1. #2822 stays open for its scheduled, release and post-release checks.
  No issues were closed this session.


## Codex handoff, 2026-12-04 10:33 PT

- Epic #2813, milestone 0.10.71, epic head `bc5a248c19042324a53ae6e15dfd8ed779d253b9`.
  B2c #2858 merged as `d213dca0` on Tests 47383613662 and B2d #2862 merged as `bc5a248c` on Tests 47390482342.
  Both passed their own lead review, final scoped fixes and publish.
  Epic push Tests 47392302316 passed on its single scrub-checkpoint rerun.
- The isolated gate is `chore/issue-2813-dev-merge-gate` at `28ed795fcb6fdf09522c77c22d4a13829007e904`.
  Current gate worktree is clean at `g1b-dev-merge-gate`. Its latest actual dev merge is `7c92e095`.
  Live dev `4b274c21` dry-merges cleanly with exactly the four-file dev delta.
  Local checks include both compiler configurations, both OpenNeuro failure-and-restore checks with a pinned clock, 333 weekly-summary tests, and D1 parity across 306 objects and 96 tables.
  Evidence is in the session scratchpad under `g1-ci-foundation/GATE-B/r1-latest-dev/`.
- QB2G-ACK cleared the one typed JSON call in `import-auto-ack.ts`.
  The lead received the seam request and base update. The final PR awaits the lead's seam record, epic fast-forward, and PR opening. Its own hosted Tests must pass.
  The mailbox is processed through line 32. No worker is running, and the lease is released.
- A9 #2772 stays draft on dev pending Q1, outside G1b.
  Keep #2822 open for the first eligible nightly, release e2e-upload, and post-release passwordless-auth checks.
  No issue closed or release went out in this session.
