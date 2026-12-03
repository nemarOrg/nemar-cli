# nemar-cli quick wins, December 2026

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
| Plan | /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | dev |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-03T00:21-08:00 |
| Next tick | 2026-12-03T00:51-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-02T11:02-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| worker-light | Haiku max | gpt-6-luna max | cost-efficient coding model | clear, repeatable cards from a fully specified brief |
| worker | Opus medium | gpt-6-luna max | balanced coding model | routine cards from a detailed plan |
| worker-hard | Opus xhigh | gpt-6.1-terra xhigh | balanced reasoning model | protocol, concurrency, security, contract work |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strong reasoning model | default for planning, design, first-level advice |
| frontier | Fable | gpt-6.2-astra xhigh | strongest model | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6-luna max | balanced coding model | pr-review-toolkit panel; owner rule 2026-12-02: Opus medium (replaces Sonnet xhigh) |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | worker-light, worker, worker-hard | 6 | gui, browser | implementers only; reviewers and fix rounds run outside the slot cap (owner, 2026-12-02) |
| claude-opus | Claude | lead | 1 | gui, browser | |
| codex | Codex | worker-light, worker, worker-hard, lead | 0 | | owner opens this slot; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 200 | 1 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | unused: this plan runs by slots, no waves |
| Advisor consults | 32 | 17 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Verify closure candidates: tests and CI (#1843, #1620, #2127, #2136, #1166) | - | worker | - | claude-worker | done | - | - |  | 2026-12-02 11:08 | 1h | closed #1843 #1620 #2127 #2136 #1166 |
| A2 | Verify closure candidates: data plane and manifest (#2118, #1419, #1516, #1515, #1977) | - | worker | - | claude-worker | done | - | - |  | 2026-12-02 11:08 | 1h | closed #2118 #1419; #1516 #1515 #1977 partly, commented |
| A3 | Verify superseded trackers (#1757, #1585, #522) | - | worker | - | claude-worker | done | - | - |  | 2026-12-02 11:08 | 1h | closed #1757 #522; #1585 left open for owner |
| A4 | Bring outside PR #2173 (#2140, #2141) to merge (#2140, #2141) | - | worker-hard | - | - | done | - | 2630 | r1 panel + advisor (integrity) + r2 delta clean | 2026-12-02 11:32 | 1d | merged a797bc69; #2173 closed |
| A5 | Bring outside PR #2231 (#2230) to merge (#2230) | - | worker | - | - | done | A4 | 2645 | r1 | 2026-12-02T15:21-08:00 | 2h | merged ccd55ae9 |
| A6 | Owner PR #2210 (#2209, remove owner/admin review skip) (#2209) | - | worker | - | - | done | - | 2210 | r1+r2 at b6d71fbc (prior); delta of refresh merge 7b8bb52d clean | 2026-12-02 11:32 | 4h | merged bcaa2673; #2209 closed |
| B1 | Deterministic flaky unit tests (readdir order, base64 kty, scrub timeo (#2170, #2172, #2174) | - | worker | - | claude-worker | done | - | - |  | 2026-12-02 11:32 | 2h | already fixed on dev; closed #2170 #2172 #2174 |
| B2 | Unit tier must not reach real network (page bundle S3, OpenNeuro S3) (#1548, #1313) | - | worker | - | - | done | - | 2598 | r1 panel; 0 Critical/Important; 1 minor fixed, 1 rejected; no r2 | 2026-12-02 11:32 | 2h | merged a69d0e76 |
| B3 | Bounded timeouts for slow backend tests in unit-pure (#1885) | - | worker | - | - | done | B1 | 2599 | r1 code+tests+comments clean | 2026-12-02 11:50 | 2h | merged; #1885 stays open (sharding remains) |
| B4 | Workflow tests must not leak temp directories (#1876) | - | worker | - | - | done | - | 2597 | r1 panel: 1 Important + 1 minor fixed (all 3 families), 1 rejected; no r2 (test-only) | 2026-12-02 11:32 | 2h | merged fef26159; #1876 closed |
| B5 | api-test survives the dev Worker deploy window (#1798) | - | worker | - | - | done | - | 2596 | r1 panel; 1 Important fixed (doc), 2 minor rejected; no r2 (not substantial) | 2026-12-02 11:32 | 2h | merged; #1798 open (option 2 remains) |
| B6 | passwordless-auth-test: run on dev PRs and stop exhausting the 5/hour (#1427, #1318) | - | worker-hard | - | - | done | B2 | 2629 | r1 single: 3 low fixed; no r2 | 2026-12-02 12:25 | 4h | merged 37d8ff6d |
| B7 | Cache git-annex install in CI (#1094) | - | worker | - | - | done | B6 | - |  | 2026-12-02T15:21-08:00 | 2h | already fixed by f2da9664 (#2058); #1094 closed |
| B8 | Tests and CI for the shared archive builder (#1045) | - | worker-hard | - | - | owner | - | - |  | - | - | - |
| B9 | Migration check replays against seeded dirty data (#1275) | - | worker | - | - | done | - | 2611 | r1 panel: 1 Important + 2 medium + 3 low + 1 minor fixed; no r2 | 2026-12-02 12:41 | 2h | merged 00e410f0 |
| B10 | Branch base in .rules/git.md is dev (#1756) | - | worker | - | - | done | - | 2604 | r1 single: 1 low fixed (structural test); no r2 | 2026-12-02 12:41 | 1h | merged 6dedd1cf |
| B11 | Biome covers backend/src, shared, scripts/ci and tests in CI (#1890, #936) | - | worker | - | claude-worker | active | B7 | - |  | 2026-12-03 00:25 | 4h | - |
| B12 | Type-check test files (#1444) | - | worker | - | - | todo | B11 | - |  | - | 1d | - |
| C1 | Corrupted config.json names the file and the fix (#2143) | - | worker | - | - | done | - | 2601 | r1 panel: 1 Important + 1 low + 1 nit fixed; no r2 | 2026-12-02 12:16 | 2h | merged a18a3a2e; #2143 closed |
| C2 | Show the first validation issue instead of [object Object] (#1840) | - | worker | - | - | done | - | 2603 | r1 panel: 1 Important + 2 low/minor + nit fixed; timings row added for tier routing; no r2 | 2026-12-02 12:41 | 2h | merged 3056325d |
| C3 | Auth messages: expiry, logout, refresh after sign-in (#1299, #1300, #1322) | - | worker | - | - | done | C2 | 2628 | r1 single: clean (nits below filter) | 2026-12-02 12:25 | 2h | merged |
| C4 | Subcommand -v/--verbose no longer shadowed (#1220) | - | worker-hard | - | - | done | C3 | 2646 | r2 | 2026-12-02T15:21-08:00 | 4h | merged f8b3b24c |
| C5 | --debug records failing steps beyond upload (#1259) | - | worker | - | - | done | C2 | 2643 | r1 | 2026-12-02T15:21-08:00 | 2h | merged 23da83a4; #1259 open for the HTTP-trace half |
| C6 | Remove dead exports in lib/api and lib/git-annex (#921) | - | worker | - | - | done | C5 | 2659 | r1 | 2026-12-02T15:49-08:00 | 2h | merged 29c47bd5 |
| C7 | Empty modality filter shows the vocabulary (CLI and MCP) (#1744) | - | worker | - | - | done | - | 2606 | r1 panel 4 fixed; r2 delta clean | 2026-12-02 12:45 | 2h | merged f8006d84 |
| C8 | Install docs: executable bit after bun install -g (#1449) | - | worker | - | - | done | - | 2605 | r1 single: ready; 1 nit fixed | 2026-12-02 12:55 | 2h | merged 3b228c5b |
| C9 | Publication review Phase 2 and 3 leftovers (#1766, #1773) | - | worker | - | - | outline | - | - |  | - | - | - |
| C10 | Release-review test and type gaps (0.9.7, 0.10.8) (#1056, #1533) | - | worker | - | - | outline | - | - |  | - | - | - |
| D1 | zarr data route decodes the path once (#2150) | - | worker | - | - | done | - | 2602 | r1 panel: 0 Critical/Important; 3 low fixed; no r2 | 2026-12-02 12:16 | 2h | merged 96dbabee |
| D2 | Search accepts correct=0 (#2132) | - | worker | - | - | done | - | 2608 | r1 panel: 0 Critical/Important; 2 nits fixed; no r2 | 2026-12-02 13:10 | 2h | merged e6b85e77 |
| D3 | Trim dataset names at write and in stored rows (#1479) | - | worker | - | - | done | - | 2612 | r1 panel: 1 low fixed (Unicode trim set); no r2 | 2026-12-02 13:20 | 2h | merged 0e219f59 |
| D4 | GET /users/me carries city, country, upload_access_requested_at (#1303) | - | worker | - | - | done | D2 | 2626 | r1 single: clean (self-only, no other route widened) | 2026-12-02 12:25 | 2h | merged d6a63bf6 |
| D5 | S3 key rejects # and ? (#1530) | - | worker | - | - | done | - | 2609 | r1 panel: 1 Important + 1 Medium + 2 low fixed; no r2 | 2026-12-02 13:30 | 2h | merged 0b6d9f3a |
| D5b | Notice expires_at year bound (#1561) | - | worker | - | - | done | - | 2610 | r1 panel: 1 observation fixed, 1 nit rejected; no r2 | 2026-12-02 13:50 | 2h | merged |
| D6 | Bulk reindex per-request dataset cap (#1555) | - | worker | - | - | done | C4 | 2670 | r1 | 2026-12-02T16:19-08:00 | 2h | merged f61bf2f2 |
| D7 | validateGitHubUsername distinguishes 404 from outage (#1052) | - | worker | - | - | done | D4 | 2642 | r2 | 2026-12-02T15:21-08:00 | 2h | merged e230b18a on dev; hotfix #2652 into main is the owner's to merge and promote |
| D8 | Route-level and helper tests: upload gate, IAM removal, webhook secret (#1018, #308, #629) | - | worker | - | - | done | - | 2615 | r1 single: 2 Important + 2 minor + 1 gap fixed; no r2 (test-only) | 2026-12-02 14:00 | 2h | merged f918b767 |
| D9 | Limiter: persistence canary (#1716) | - | worker-hard | - | - | done | - | 2614 | r1 single: 2 low fixed; no r2 | 2026-12-02 14:00 | 4h | merged 8c3da996 |
| D9b | Limiter: non-public forwarded addresses (#1717) | - | worker-hard | - | - | done | D9c | 2662 | r1 | 2026-12-02T16:00-08:00 | 4h | merged e8f9fd3d |
| D9c | Downgrade the limiter site-caller log (#1712) | - | worker | - | - | done | D9 | 2644 | r1 | 2026-12-02T15:21-08:00 | 2h | merged 8a54c1b8 |
| D10 | Exemplar source value inside the declared enum (#1441) | - | worker-hard | - | - | done | D3 | 2649 | r1 | 2026-12-02T15:23-08:00 | 2h | merged 500fc245 |
| D11 | search_datasets: tool-level tests and the parity table (#1473, #1436) | - | worker | - | - | done | C7 | 2648 | r1 | 2026-12-02T15:26-08:00 | 2h | merged 4d2e168f |
| D12 | MCP index-size figures and the nm000229 inline cap (#1662) | - | worker | - | - | done | D11 | 2671 | r1 | 2026-12-02T16:19-08:00 | 2h | merged 70c3ea4b |
| D13 | Data-plane metadata.json passes neuroschema conformance (#1247) | - | worker | - | - | owner | - | - |  | - | - | - |
| D14 | doctor kinds: absent operational account is informational (#1298) | - | worker | - | - | done | C4 | 2667 | r1 | 2026-12-02T16:19-08:00 | 2h | merged 86b2a9e6 |
| D15 | wrangler dev --local starts: index.ts exports only handlers (#1324) | - | worker | - | - | done | - | 2613 | r1 panel: 0 Critical/Important; 9 stale-text items fixed (docs, ADR amendments); no r2 | 2026-12-02 14:20 | 2h | merged 9409c91d |
| D16 | Enrichment: drop unresolvable IsIdenticalTo, keep authors on corrupt O (#1569, #530) | - | worker-hard | - | - | done | - | 2619 | r1 panel; r2 advisor: 2 fixes applied and mutant-checked | 2026-12-02 14:35 | 4h | merged ff047671 |
| D17 | Publication tail jobs record their swallowed errors (#1472) | - | worker | - | - | done | - | 2616 | r1 single: 1 suggestion fixed, 1 nit rejected; no r2 | 2026-12-02 14:50 | 2h | merged 35c323c8 |
| D18 | CLI confirmation before approving a fixture's publication (#1474) | - | worker | - | - | done | D17 | 2650 | r2 | 2026-12-02T15:29-08:00 | 4h | merged 5fe07294 |
| D19 | One README name list and one .bidsignore rule (#1754, #1918) | - | worker | - | - | done | D16 | 2655 | r1 | 2026-12-02T15:33-08:00 | 2h | merged df0ec9fd |
| D20 | factSource text for three review finding codes (#1869) | - | worker | - | - | dropped | - | 2617 |  | 2026-12-02 15:05 | 2h | #1869 closed not planned; PR #2617 closed (dead code) |
| D21 | citation-counts-sync bounds the manifest body (#1573) | - | worker | - | - | done | - | 2618 | r1 single: 1 Important + 3 minor fixed; explicit cancel unpinnable (Bun auto-cancels); no r2 | 2026-12-02 15:20 | 2h | merged b52127ee |
| D22 | One shared s3OptionsFromEnv (#633) | - | worker | - | - | done | D5 | 2627 | r1 single: clean (prod URLs unchanged, fence verified) | 2026-12-02 12:25 | 2h | merged 0319bf5b |
| D22b | Coverage probe: corrupt kind; page bundle logs backfill (#631, #627) | - | worker | - | - | done | D22 | 2654 | r1 | 2026-12-02T15:34-08:00 | 2h | merged 722a741d |
| D22c | Coverage probe error_kind and cron escalation (#632) | - | worker | - | - | owner | - | - |  | - | - | - |
| D23 | Unsigned-first fallback for redirects and presigned GETs (#583) | - | worker-hard | - | - | owner | - | - |  | - | - | - |
| D24 | Manifest dispatch detects zero listeners (#626) | - | worker-hard | - | - | owner | - | - |  | 2026-12-02 15:45 | 1d | held: needs new admin route + CLI + count-only matching or a nemarDatasets/.github run-name; P1 escalation needs a ledger |
| D24b | Manifest sweep heals by dispatch (#1138) | - | worker | - | - | owner | - | - |  | - | - | - |
| E1 | Converter bounds the v7.3 EEGLAB nbchan read (#1566) | - | worker | - | - | done | - | 2624 | r1 single: clean | 2026-12-02 15:45 | 2h | merged ecf0e748 |
| E2 | Local mode emits annex_object_missing (#1812) | - | worker | - | - | done | E1 | 2660 | r2 | 2026-12-02T15:34-08:00 | 2h | merged 5de200c4 |
| E3 | Collapsed-channel detector lists trees with -z (#1809) | - | worker | - | - | done | - | 2621 | r1 single: 1 medium + 1 nit fixed; no r2 | 2026-12-02 15:45 | 2h | merged a8569fb1 |
| E4 | Scrub counts five converter technical flags (#1838) | - | worker | - | - | done | - | 2653 | r1 | 2026-12-02T15:36-08:00 | 2h | merged f3fc08a5 |
| E5 | locationLogs uses the escaped key file name (#1919) | - | worker | - | - | done | - | 2620 | r1 single: clean (escaping probed against git-annex) | 2026-12-02 15:55 | 2h | merged 2e06fd1b |
| E6 | Validation comparison guards its annex filter copy (#1866) | - | worker | - | - | done | - | 2625 | r1 panel: 2 medium + 3 low fixed; live drift now nightly-only; no r2 | 2026-12-02 16:05 | 2h | merged 18dd11f8 |
| E7 | Hiding tripwire: alt text across a paragraph, fence by minor edit (#1883) | - | worker | - | - | done | - | 2623 | r1 single: 1 medium + 2 low fixed; no r2 | 2026-12-02 16:20 | 2h | merged 0314dc9b |
| E8 | Re-pull test headers state only proven mutation kills (#1973) | - | worker | - | - | done | - | 2665 | r1 | 2026-12-02T15:34-08:00 | 1d | merged d381a221 |
| E9 | Pin the annex key parser against the central generator (#2125) | - | worker | - | - | done | D22 | 2657 | r1 | 2026-12-02T15:36-08:00 | 2h | merged 3906be8e |
| E10 | Exemplar create is retry-safe after partial failure (#955) | - | worker-hard | - | - | done | D10 | 2674 | r2 | 2026-12-02T16:19-08:00 | 1d | merged 92ec0c0d |
| F1 | Compute user job view: name, log tail, attachment links, deletion time (#2079, #2094, #2095, #2096) | - | worker | - | - | done | C6 | 2676 | r1 | 2026-12-02T16:42-08:00 | 4h | merged 809bf450 (first merge attempt refused: base moved; issues briefly closed in error and reopened) |
| F2 | Compute admin access: count, order, last decision, single-account read (#2085, #2086, #2088) | - | worker-hard | - | - | done | - | 2663 | r1 | 2026-12-02T16:00-08:00 | 4h | merged 8320deae |
| F3 | Compute public reads: accepting jobs, open state, dataset eligibility (#2080, #2090, #2091) | - | worker-hard | - | - | done | F4 | 2689 | r1 | 2026-12-02T19:06-08:00 | 4h | merged b6a0e039; website use noted on website#498 and #495 |
| F4 | Compute usage by pool and the orphan-leg index (#2078, #2131) | - | worker | - | - | done | F1 | 2683 | r1 | 2026-12-02T17:32-08:00 | 4h | merged b604823a |
| F5 | Compute: a dataset with nothing to process is not a failure (#2065) | - | worker | - | - | done | - | - |  | 2026-12-02T16:00-08:00 | 4h | evidence done; QF5 answered (store exit code; 3 and 7 terminal, 4 a failure); fix in F5b |
| F6 | Compute: job environment docs and include-glob flag (#2092, #2093) | - | worker | - | - | done | - | - |  | 2026-12-02T16:00-08:00 | 4h | verified: #2092 partly fixed (#2113), kept open for the post-first-run revision; #2093 closed |
| F7 | Profile gaps list compute access under ORCID proof (#2098) | - | worker-hard | - | - | done | F2 | 2680 | r1 | 2026-12-02T17:32-08:00 | 4h | merged 95e9304f |
| H1 | Metadata-summary endpoint for the website (#520) | - | worker | - | - | owner | - | - |  | - | - | - |
| H2 | Duplicate detection for publish requests and uploads (#427) | - | worker | - | - | owner | - | - |  | - | - | - |
| H3 | Dataset CHANGELOG check in dataset Actions (#1075) | - | worker | - | - | owner | - | - |  | - | - | - |
| H4 | Central manifest workflow: s3_bucket input and authenticated canary (#1451, #1453) | - | worker | - | - | owner | - | - |  | - | - | - |
| H5 | Pages/Workers-Assets hosts refuse Python-urllib (#1357) | - | worker | - | - | owner | - | - |  | - | - | - |
| H7 | Weekly support-ticket digest mail (#1967) | - | worker | - | - | owner | - | - |  | - | - | - |
| H8 | Channel count for MEG/iEEG/EMG (#949) | - | worker | - | - | owner | - | - |  | - | - | - |
| H9 | Version DOIs carry a DataCurator (#1261) | - | worker | - | - | owner | - | - |  | - | - | - |
| H10 | Admin dataset list by archive/zarr status (#1032) | - | worker | - | - | owner | - | - |  | - | - | - |
| H11 | nemar docs command (#1476) | - | worker | - | - | owner | - | - |  | - | - | - |
| PS1 | Pre-screen CLI, CI and backend issues (29) | - | worker | - | - | done | - | - |  | 2026-12-02 12:16 | 2h | 29 screened: 26 reproduce, 3 partly (#1094 #1052 #1018), 0 fixed |
| PS2 | Pre-screen backend and script issues (28) | - | worker | - | claude-worker | done | - | - |  | 2026-12-02 12:16 | 2h | 28 screened: 25 reproduce, 3 partly (#1436 #1754 #1838), 0 fixed |
| D16b | Enrichment: drop an unresolvable IsIdenticalTo (#1569, held from #2619) | - | worker-hard | - | - | owner | - | - |  | - | - | held: unresolved is wider than no-such-DOI; re-pull seam (ADR 0111) |
| X1 | Fork PRs: skip secret jobs + automated maintainer mirror (#2142) | - | worker-hard | - | - | done | - | 2631 | r1 panel + Opus security fixed; r2 advisor 2 fixes verified by manager (mask, same-repo lookup) | 2026-12-02 13:20 | 1d | merged |
| I0 | Plan: finish the Infisical migration (#885 P2-P5) + mirror token via App | - | lead | - | claude-opus | done | - | - |  | 2026-12-02 13:50 | 4h | approved; lane I steps to be carded |
| B13 | Verify cached git-annex packages before installing (#2632) | - | worker-hard | - | - | done | - | 2647 | r2 | 2026-12-02T15:26-08:00 | 4h | merged 32953486 |
| F5b | Pipeline job with nothing to process is terminal (#2065) | - | worker-hard | - | - | done | D10 | 2673 | r1 | 2026-12-02T16:19-08:00 | 1d | merged f7976f33 |
| E11 | Pushes survive git-annex's unverified-remote gate (#2675) | - | worker-hard | - | - | done | E10 | 2686 | r2 | 2026-12-02T17:52-08:00 | 1d | merged 67408e1a; #2675 stays open for E12 |
| F7b | Compute access needs an ORCID sign-in; status says so (#2098) | - | worker-hard | - | - | done | F7 | 2685 | r1 | 2026-12-02T18:00-08:00 | 4h | merged 3780344d |
| E12 | Push and upload work on gated git-annex (#2675 follow-up) | - | worker-hard | - | - | done | E11 | 2694 | r2 | 2026-12-02T20:22-08:00 | 1d | merged 4cc42829 |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | A6 | Your PR #2210 (remove owner/admin review skip, #2209) is reviewed but CONFLICTING with dev, 13 days behind, possible ADR 0127 number collision. Who lands it? | Manager refreshes it, delta review, merges (Recommended) / Manager refreshes, you merge / Leave it out of this loop | none | 2026-12-04 | closed | Manager refreshes #2210, delta review, merges (owner, 2026-12-02T11:04-08:00) |
| Q2 | D9b | #1717: should forwarded private-range addresses (RFC 1918, CGNAT, ULA) be unattributed in every environment, including a dev or private-network website deployment? | Unattributed everywhere (Recommended) / Unattributed in production only / Keep as is, close #1717 | none | 2026-12-05 | closed | Unattributed everywhere (owner, 2026-12-02T11:04-08:00) |
| Q3 | D10 | #1441: exemplar rows write source='nemar-exemplar', outside the declared enum. Add it to the enum, or write an existing value? | Write 'nemar' and hide exemplars from the source facet (Recommended) / Add 'nemar-exemplar' to the enum and facet / Write 'other' | none | 2026-12-04 | closed | Write source 'nemar' (owner, 2026-12-02T11:04-08:00) |
| Q4 | E4 | #1838: ADR 0085 (lines ~221, ~399) says the converter writes four technical flags; it now writes five (brainvision_dropped_bytes). The code comment already says five. Append a dated amendment note to ADR 0085 saying so? | Append an amendment note (Recommended) / Supersede ADR 0085 with a new ADR / Leave the ADR, close #1838 | none | 2026-12-04 | answered | Yes: dated amendment note to ADR 0085 (owner 2026-12-02) |
| Q5 | B6 | PR #2629: run passwordless-auth-test after the dev deploy instead of polling /health for 45 min? | Trigger after dev deploy (Recommended) / Accept polling / Keep on release PRs | none | 2026-12-03 | closed | Trigger after dev deploy (owner, 2026-12-02T12:48-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|
| P1 | 2026-12-02T11:09-08:00 | Owner checks at CP1: run nemar admin anonymity-sweep for nm000284 (#1515) and a clone plus annex get from the dev data host (#1977); both would close their issues | A2 verdict partly fixed; the remaining acceptance needs an authenticated read the loop may not run | open |
| P2 | 2026-12-02T11:13-08:00 | Lead: one read-only pre-screen card that checks every remaining todo issue against origin/dev and closes the already-fixed ones before their steps dispatch | 12 of the first 16 triaged issues were already fixed on dev; each stale dispatch costs an implementer slot | accepted |
| P-B7 | 2026-12-02 15:20 | New card for #2632: verify cached git-annex .debs (pinned sha256 or apt-signed install, fail closed), Scope .github/actions/install-git-annex/ | B7 found #1094 fixed; the cache is trusted only because nothing outside the repo can write it | accepted |

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| impl-A1 | implementer | claude-worker | Sonnet xhigh | A1 | 2026-12-02 11:08 | done |
| impl-A2 | implementer | claude-worker | Sonnet xhigh | A2 | 2026-12-02 11:08 | done |
| impl-A3 | implementer | claude-worker | Sonnet xhigh | A3 | 2026-12-02 11:08 | done |
| impl-A4 | implementer | claude-worker | Opus xhigh | A4 | 2026-12-02 11:32 | idle |
| impl-A6 | implementer | claude-worker | Sonnet xhigh | A6 | 2026-12-02 11:32 | done |
| impl-B1 | implementer | claude-worker | Sonnet xhigh | B1 | 2026-12-02 11:32 | done |
| impl-B2 | implementer | claude-worker | Sonnet xhigh | B2 | 2026-12-02 11:32 | done |
| impl-B4 | implementer | claude-worker | Sonnet xhigh | B4 | 2026-12-02 11:32 | done |
| impl-B5 | implementer | claude-worker | Sonnet xhigh | B5 | 2026-12-02 11:32 | done |
| impl-B3 | implementer | claude-worker | Sonnet xhigh | B3 | 2026-12-02 11:50 | done |
| impl-PS1 | implementer | claude-worker | Sonnet xhigh | PS1 | 2026-12-02 12:16 | done |
| impl-PS2 | implementer | claude-worker | Sonnet xhigh | PS2 | 2026-12-02 12:16 | done |
| impl-C1 | implementer | claude-worker | Sonnet xhigh | C1 | 2026-12-02 12:16 | done |
| impl-D1 | implementer | claude-worker | Sonnet xhigh | D1 | 2026-12-02 12:16 | done |
| impl-B9 | implementer | claude-worker | Sonnet xhigh | B9 | 2026-12-02 12:41 | done |
| impl-B10 | implementer | claude-worker | Sonnet xhigh | B10 | 2026-12-02 12:41 | done |
| impl-C2 | implementer | claude-worker | Sonnet xhigh | C2 | 2026-12-02 12:41 | done |
| impl-C7 | implementer | claude-worker | Sonnet xhigh | C7 | 2026-12-02 12:45 | done |
| impl-C8 | implementer | claude-worker | Sonnet xhigh | C8 | 2026-12-02 12:55 | done |
| impl-D2 | implementer | claude-worker | Sonnet xhigh | D2 | 2026-12-02 13:10 | done |
| impl-D3 | implementer | claude-worker | Sonnet xhigh | D3 | 2026-12-02 13:20 | done |
| impl-D5 | implementer | claude-worker | Sonnet xhigh | D5 | 2026-12-02 13:30 | done |
| impl-D5b | implementer | claude-worker | Sonnet xhigh | D5b | 2026-12-02 13:50 | idle |
| impl-D8 | implementer | claude-worker | Sonnet xhigh | D8 | 2026-12-02 14:00 | done |
| impl-D9 | implementer | claude-worker | Opus xhigh | D9 | 2026-12-02 14:00 | done |
| impl-D15 | implementer | claude-worker | Sonnet xhigh | D15 | 2026-12-02 14:20 | done |
| impl-D16 | implementer | claude-worker | Opus xhigh | D16 | 2026-12-02 14:35 | done |
| impl-D17 | implementer | claude-worker | Sonnet xhigh | D17 | 2026-12-02 14:50 | done |
| impl-D20 | implementer | claude-worker | Sonnet xhigh | D20 | 2026-12-02 15:05 | done |
| impl-D21 | implementer | claude-worker | Sonnet xhigh | D21 | 2026-12-02 15:20 | done |
| impl-D24 | implementer | claude-worker | Opus xhigh | D24 | 2026-12-02 15:45 | done |
| impl-E1 | implementer | claude-worker | Sonnet xhigh | E1 | 2026-12-02 15:45 | done |
| impl-E3 | implementer | claude-worker | Sonnet xhigh | E3 | 2026-12-02 15:45 | done |
| impl-E5 | implementer | claude-worker | Sonnet xhigh | E5 | 2026-12-02 15:55 | done |
| impl-E6 | implementer | claude-worker | Sonnet xhigh | E6 | 2026-12-02 16:05 | done |
| impl-E7 | implementer | claude-worker | Sonnet xhigh | E7 | 2026-12-02 16:20 | done |
| impl-B6 | implementer | claude-worker | Opus xhigh | B6 | 2026-12-02 12:25 | done |
| impl-C3 | implementer | claude-worker | Sonnet xhigh | C3 | 2026-12-02 12:25 | idle |
| impl-D4 | implementer | claude-worker | Sonnet xhigh | D4 | 2026-12-02 12:25 | done |
| impl-D22 | implementer | claude-worker | Sonnet xhigh | D22 | 2026-12-02 12:25 | done |
| impl-X1 | implementer | claude-worker | Opus xhigh | X1 | 2026-12-02 13:20 | idle |
| impl-A4b | implementer | claude-worker | Opus xhigh | A4 | 2026-12-02 14:20 | done |
| impl-D5b-2 | implementer | claude-worker | Sonnet xhigh | D5b | 2026-12-02 14:20 | done |
| impl-A5 | implementer | claude-worker | Sonnet xhigh | A5 | 2026-12-02 15:05 | done |
| impl-B7 | implementer | claude-worker | Sonnet xhigh | B7 | 2026-12-02 15:05 | done |
| impl-C4 | implementer | claude-worker | Opus xhigh | C4 | 2026-12-02 15:05 | done |
| impl-C5 | implementer | claude-worker | Sonnet xhigh | C5 | 2026-12-02 15:05 | done |
| impl-D7 | implementer | claude-worker | Sonnet xhigh | D7 | 2026-12-02 15:05 | done |
| impl-D9c | implementer | claude-worker | Sonnet xhigh | D9c | 2026-12-02 15:05 | done |
| impl-D10 | implementer | claude-worker | Opus xhigh | D10 | 2026-12-02 15:22 | done |
| rev-D7 | reviewer | - | Sonnet | D7 | 2026-12-02 15:35 | done |
| rev-C5 | reviewer | - | Sonnet | C5 | 2026-12-02 15:37 | done |
| impl-D11 | implementer | claude-worker | Sonnet xhigh | D11 | 2026-12-02 15:38 | done |
| impl-B13 | implementer | claude-worker | Opus xhigh | B13 | 2026-12-02 15:38 | done |
| rev-D9c | reviewer | - | Sonnet | D9c | 2026-12-02 15:50 | done |
| adv-D7 | advisor | - | Opus | D7 | 2026-12-02 15:55 | done |
| impl-D18 | implementer | claude-worker | Sonnet xhigh | D18 | 2026-12-02 15:56 | done |
| rev-A5 | reviewer | - | Sonnet | A5 | 2026-12-02 16:05 | done |
| impl-D19 | implementer | claude-worker | Sonnet xhigh | D19 | 2026-12-02 16:12 | done |
| rev-C4 | reviewer | - | Sonnet | C4 | 2026-12-02 16:12 | done |
| rev-B13 | reviewer | - | Sonnet | B13 | 2026-12-02 16:20 | done |
| impl-D22b | implementer | claude-worker | Sonnet xhigh | D22b | 2026-12-02 16:24 | done |
| impl-E2 | implementer | claude-worker | Sonnet xhigh | E2 | 2026-12-02 16:24 | done |
| rev-D11 | reviewer | - | Sonnet | D11 | 2026-12-02 16:30 | done |
| impl-E8 | implementer | claude-worker | Sonnet xhigh | E8 | 2026-12-02 16:35 | done |
| rev-D10 | reviewer | - | Sonnet | D10 | 2026-12-02 16:45 | done |
| rev-D18 | reviewer | - | Sonnet | D18 | 2026-12-02 16:50 | done |
| impl-E4 | implementer | claude-worker | Sonnet xhigh | E4 | 2026-12-02 16:52 | done |
| impl-E9 | implementer | claude-worker | Sonnet xhigh | E9 | 2026-12-02 16:52 | done |
| rev2-D7 | reviewer | - | Opus medium | D7 | 2026-12-02 17:05 | done |
| rev2-C4 | reviewer | - | Opus medium | C4 | 2026-12-02 17:12 | done |
| rev-E4 | reviewer | - | Opus medium | E4 | 2026-12-02 17:18 | done |
| lead-CP2 | lead | claude-opus | Opus xhigh | CP2 | 2026-12-02 17:22 | running |
| rev2-B13 | reviewer | - | Opus medium | B13 | 2026-12-02 17:30 | done |
| rev2-D18 | reviewer | - | Opus medium | D18 | 2026-12-02 17:45 | done |
| rev-D22b | reviewer | - | Opus medium | D22b | 2026-12-02 18:10 | done |
| rev-D19 | reviewer | - | Opus medium | D19 | 2026-12-02 18:20 | done |
| rev-E9 | reviewer | - | Opus medium | E9 | 2026-12-02 18:24 | done |
| impl-C6 | implementer | claude-worker | Opus medium | C6 | 2026-12-02 18:30 | done |
| rev-E2 | reviewer | - | Opus medium | E2 | 2026-12-02 18:50 | done |
| impl-D9b | implementer | claude-worker | Opus xhigh | D9b | 2026-12-02 18:55 | done |
| impl-F2 | implementer | claude-worker | Opus xhigh | F2 | 2026-12-02 18:55 | done |
| impl-F5 | implementer | claude-worker | Opus medium | F5 | 2026-12-02 18:55 | done |
| impl-F6 | implementer | claude-worker | Opus medium | F6 | 2026-12-02 18:55 | done |
| rev-C6 | reviewer | - | Opus medium | C6 | 2026-12-02 19:05 | done |
| adv-D9b | advisor | - | Opus xhigh | D9b | 2026-12-02 19:20 | done |
| adv-F2 | advisor | - | Opus xhigh | F2 | 2026-12-02 19:20 | done |
| rev2-E2 | advisor | - | Opus medium | E2 | 2026-12-02 19:20 | done |
| rev-E8 | reviewer | - | Opus medium | E8 | 2026-12-02 19:40 | done |
| impl-D6 | implementer | claude-worker | Opus medium | D6 | 2026-12-02 16:25 | done |
| impl-D12 | implementer | claude-worker | Opus medium | D12 | 2026-12-02 16:25 | done |
| impl-D14 | implementer | claude-worker | Opus medium | D14 | 2026-12-02 16:25 | done |
| impl-E10 | implementer | claude-worker | Opus xhigh | E10 | 2026-12-02 16:25 | done |
| impl-F5b | implementer | claude-worker | Opus xhigh | F5b | 2026-12-02 16:25 | done |
| rev-D14 | reviewer | - | Opus medium | D14 | 2026-12-02 16:50 | done |
| rev-D6 | reviewer | - | Opus medium | D6 | 2026-12-02 17:00 | done |
| rev-D12 | reviewer | - | Opus medium | D12 | 2026-12-02 17:10 | done |
| adv-F5b | advisor | - | Opus xhigh | F5b | 2026-12-02 17:30 | done |
| impl-F1 | implementer | claude-worker | Opus medium | F1 | 2026-12-02 17:32 | done |
| adv-E10 | advisor | - | Opus xhigh | E10 | 2026-12-02 17:40 | done |
| adv-F1 | advisor | - | Opus xhigh | F1 | 2026-12-02 17:55 | done |
| adv2-E10 | advisor | - | Opus xhigh | E10 | 2026-12-02 18:05 | done |
| impl-F4 | implementer | claude-worker | Opus medium | F4 | 2026-12-02 17:40 | done |
| impl-F7 | implementer | claude-worker | Opus xhigh | F7 | 2026-12-02 17:40 | done |
| adv-F7 | advisor | - | Opus xhigh | F7 | 2026-12-02 17:55 | done |
| rev-F4 | reviewer | - | Opus medium | F4 | 2026-12-02 18:15 | done |
| impl-E11 | implementer | claude-worker | Opus xhigh | E11 | 2026-12-02 18:30 | done |
| impl-F7b | implementer | claude-worker | Opus xhigh | F7b | 2026-12-02 18:02 | done |
| adv-F7b | advisor | - | Opus xhigh | F7b | 2026-12-02 18:35 | done |
| impl-F7b-web | implementer | claude-worker | Opus medium | F7b | 2026-12-02 18:35 | done |
| rev-F7b-web | reviewer | - | Opus medium | F7b | 2026-12-02 18:50 | done |
| adv-E11 | advisor | - | Opus xhigh | E11 | 2026-12-02 19:05 | done |
| adv2-E11 | advisor | - | Opus xhigh | E11 | 2026-12-02 19:20 | done |
| impl-F3 | implementer | claude-worker | Opus xhigh | F3 | 2026-12-02 19:30 | done |
| adv-F3 | advisor | - | Opus xhigh | F3 | 2026-12-02 19:45 | done |
| impl-E12 | implementer | claude-worker | Opus xhigh | E12 | 2026-12-02 20:25 | done |
| adv-E12 | advisor | - | Opus xhigh | E12 | 2026-12-02 21:00 | done |
| impl-B11 | implementer | claude-worker | Opus medium | B11 | 2026-12-03 00:25 | running |
