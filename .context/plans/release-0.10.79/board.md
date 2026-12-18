# 0.10.79: accounts-access, runner feeding, follow-ups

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
| Plan | /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/epic-0.10.79 |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-18T02:22-08:00 |
| Next tick | 2026-12-18T02:52-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-17T17:29-08:00 |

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
| Agents today | 120 | 3 | daily | implementers and advisors spawned; PR reviews and review-fix rounds do not count (owner standing rule 2026-12-12) |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 10 | 0 | never | lead tier; limit carried from 0.10.75 (owner, 2026-12-13); plan approved 2026-12-14 |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| O1 | #3267 Delete `RESEND_API_KEY` on production and staging; SMTP off Resend (section O1) |  | owner |  |  | owner |  |  |  |  | - |  |
| A1 | #1286, #1359 One SQL time module; every expiry written and compared SQL-side; one migration normalizes stored ISO-Z expiries (not `tokens`) |  | hard |  |  | done |  | 3270 | r1 code+errors+security+tests+comments: 4 Mod, 3 Sug fixed (a8c855b4), 1 Mod (0209 order) ruled; no r2 (tests/comment only) | 2026-12-17T17:33 | 1d | merged 0efd2481c; #1286 #1359 closed |
| A2 | #1733 Address hashes keyed by HMAC under their own HKDF label; a migration clears the unkeyed ones |  | hard |  |  | done |  | 3271 | r1 code+security+tests+comments: 1 Imp, 3 Min, 1 Nit, 1 Sug fixed (3acda9e6); r2 delta clean | 2026-12-17T17:33 | 1d | merged ; #1733 closed; owner post-deploy clearing step goes to POST |
| A3 | #1329 A device login and the key lists surface several live keys sharing one name; nothing revoked that is not provably the machine's own |  | implement |  |  | done |  | 3275 | r1 panel (1 Imp, 2 Mod, 3 Low) fixed; r2 delta: 1 Low fixed (8064bf82, 3 lines), 1 Nit rejected | 2026-12-17T17:45 | 1d | merged f11192b14; #1329 closed |
| A4 | #1354 ADR 0098 records why the strict bucket stays keyed on the visitor's address; #1354 closes |  | simple |  |  | done | A2 | 3289 | r1 comments+code: 1 Med, 3 Low, 1 Nit fixed (7f236645), verified by manager | 2026-12-17T21:21-08:00 | 2h | merged 43f799702; #1354 closed |
| A5 | #1016 A collaborator grant records the owner's attestation and is read (default) or write; upload needs write plus service access |  | hard |  |  | done |  | 3274 | r1 security+errors/types+tests: 5 Imp, ~15 Mod/Low fixed (1a53a6b3); r2 delta (2): all resolved; 2 Low, 1 Sug, 3 Nit to fix (no r3) | 2026-12-17T17:33 | 2d | merged f079457bb (parity red per Q1); #1016 open for A6 + W2; owner step L6 (convert old rows) at POST |
| F1a | #3268 An administrator's `--eligible` fills the runners from the eligible queue (dry run lists memory) |  | hard |  |  | done |  | 3272 | r1 panel (1 Crit, 5 Imp, 10 Mod, 4 Sug) fixed; r2 delta: 2 Mod, 4 Low fixed (e48f20ba), verified by manager (463/0) | 2026-12-17T17:33 | 12h | merged 2be81f43a; #3268 stays open for F1b |
| F1b | #3268 A production tick on its own trigger feeds the runners under the owner's new switch |  | hard |  |  | done | F1a | 3281 | r1 panel fixed (6a100756); r2 delta: 1 Imp, 1 Med, 1 Low fixed (42ee0fd0), verified by manager (78 + 263 pass) | 2026-12-17T19:43-08:00 | 12h | merged 262744924; #3268 closed; COMPUTE_RUNNER_FEED_ENABLED is the owner's |
| F3 | #3261 `nemar-runner image pull/check` stages a release's SIF by digest with the job's verified path |  | hard |  |  | done |  |  | r1 panel: 2 Imp, ~8 Mod/Minor fixed; r2 delta: 1 Mod, 2 Minor fixed (356ff732), verified by manager | 2026-12-17T18:04 | 12h | merged nemar-process dev 19fff131a; #3261 closed |
| F4 | #3251 A signed CUDA image's recipe-version print is a fixture asserted like the CPU print |  | simple |  |  | done |  | 3276 | r1 tests: 3 Minor, 2 Nit fixed (a436528a) | 2026-12-17T18:04 | 4h | merged 801378845; #3251 closed |
| W1 | website#658 The admin coverage view accepts `offered: false` entries |  | implement |  |  | done |  | website#659 | r1 code+tests: 1 Imp, 7 Mod/Low fixed (bcc6b58b), verified by manager | 2026-12-17T18:26 | 4h | merged website staging 8478b1dd; website#658 closed |
| N1 | #3155 neuroschema 0.8.1: `signal_summary.channel_names`, `provenance.version`, `provenance.source_commit` (owner merges and tags) |  | implement |  |  | done |  | neuroschema#53 | r1 code+types+tests+docs: 2 Imp, 1 Mod, 2 Low fixed (82420f13); no r2 (docs/rules/test) | 2026-12-17T17:55 | 1d | neuroschema#53 merged 398da07d; v0.8.1 tagged (dab481ca) by lead at owner request |
| T1 | #3245 The ledger concurrency failures are reproduced under load and fixed at their cause, or proven test timing and made deterministic |  | hard |  |  | done |  | 3283 | r1 tests+code: 1 Mod, 3 Low fixed (58b5e8d8 + lead 2022b781), verified by manager | 2026-12-17T19:13-08:00 | 1d | merged 0e51054ee; #3245 closed |
| T2 | #3244 `compute-derivatives.test.ts` is inside the default typecheck with its errors fixed |  | implement |  |  | done |  | 3277 | r1 types+code+tests: 2 Minor fixed (ee3d9501), verified by manager (178 pass) | 2026-12-17T19:09-08:00 | 4h | merged 4bf43398e; #3244 closed |
| T4 | #3154 The onboarding workflow parity check compares a PR against the deployed copy at its base, strict on pushes |  | implement |  |  | done |  | 3273 | r1 panel: 1 Imp (redesign), 8 Mod/Minor fixed (a270debc); r2 delta: 1 Mod, 1 Minor fixed (ef49e08f), verified by manager | 2026-12-17T17:43 | 1d | merged ; #3154 closed; F2 unblocked |
| T5 | #2666 Eight re-pull test headers are proven by mutation or narrowed |  | implement |  |  | done |  | 3295 | r1 panel: settle 1 Imp 2 Minor; audit 1 Mod 4 Low; fixed (9ff118ac), verified by manager (19 settle tests pass) | 2026-12-17T20:13-08:00 | 20h | merged ; #2666 and #3286 closed |
| D1 | #3228 A daily sweep reports a merged dataset PR left untagged; re-dispatch only under a new owner switch and only on an unmoved `main` |  | hard |  |  | done | F1b | 3296 | r1 panel fixed (23aafdac); r2 delta: 3 Minor fixed (390ce83c), verified by manager | 2026-12-17T23:20-08:00 | 12h | merged ; #3228 closed; POST: owner decides PR_MERGE_TAG_SWEEP_DISPATCH_ENABLED |
| D2 | #3236 The strip script pages the whole catalog and fails loudly on truncation |  | simple |  |  | done |  | 3282 | r1 code+errors+tests: 2 Imp, 1 Mod fixed (2658f362), verified by manager (52 pass) | 2026-12-17T19:35-08:00 | 2h | merged 6ff27271f; #3236 closed |
| D3 | #3195 `admin doctor` fix mode under `--json` prints exactly one JSON document |  | simple |  |  | done |  | 3284 | r1 code+tests: 1 Med, 3 Low fixed (4f5be50f), verified by manager (15 pass) | 2026-12-17T20:13-08:00 | 2h | merged 5b9258bf5; #3195 closed |
| D4 | #3167 The Zarr source check reads a truncated listing as unverifiable; the other two readers are pinned by tests |  | implement |  |  | done |  | 3288 | r1 code+errors+tests+comments: 2 Mod, 1 Low fixed (575a2790), verified by manager (all card gates incl. compute-pipeline 73 pass) | 2026-12-17T21:10-08:00 | 4h | merged 1dee912aa; #3167 closed |
| D5 | #1533 Every 0.10.8 review item is already done, declined or split (union merged in #3173): the lead verifies, comments and closes |  | lead |  |  | done |  |  |  |  | 1h | #1533 closed with evidence (4/4 checks) |
| D7 | #1515 The fix shipped in #1517 and #2865: the lead reads nm000284's stored finding (read-only) and closes |  | lead |  |  | done |  |  |  |  | 1h | #1515 closed: verified 2026-12-18 03:00 UTC, no findings |
| E2a | #3155 records.json served with an ETag and edge cache |  | implement |  |  | done |  | 3287 | r1 panel: 1 Imp, 3 Minor, 3 Low, 1 Nit fixed; r2 delta clean + 2 Nit, 1 ruling fixed (4dce5cc8), verified by manager (29 pass) | 2026-12-17T21:12-08:00 | 1d | merged cccfd1333; #3155 stays open for E2b and E2c |
| E2b | #3155 The records emitter fills the three neuroschema 0.8.1 fields and pins 0.8.1; backfill `--missing` (owner merges and runs) |  | implement |  |  | done | N1 | 191 | r1: 1 Crit, 1 Imp, 2 Mod fixed; r2 delta: 2 Minor + uv fixed (d1207c1b), verified by manager; CI green (32 + 15 tests, no skips) | 2026-12-17T21:18-08:00 | 1d | owner merged nemarDatasets/.github#191 2026-12-18; backfill run is POST (owner) |
| E2c | #3155 The docs.nemar.org page for records.json |  | simple |  |  | todo | E2a,E2b |  |  |  | 4h |  |
| E3 | #1977 Delivered by #1978 (ADR 0114); the lead records a staging clone and annex get, or moves #1977 to 0.11.0 if staging holds no such dataset |  | lead |  |  | todo |  |  |  |  | 4h |  |
| E5 | #1545 nm000110 requeued and the catalog swept for collapsed stores |  | lead |  |  | todo |  |  |  |  | 4h |  |
| L2 | #3259 Measure the stamp-to-job join; close or ask per ruling 1 |  | lead |  |  | done |  |  |  |  | 2h | #3259 closed (keep the join) |
| L3 | #2975 Measure the data host's D1 overloads since ADR 0173 (read-only) |  | lead |  |  | done |  |  |  |  | 2h | bursts gone: 54 and 232/day after 0.10.75, no 10-min burst >500; comment on #2975 |
| L4 | #1806 Break down the NULL-verdict cohort by reason (read-only) |  | lead |  |  | done |  |  |  |  | 2h | measured on #1806: 202 never attempted, 153 no verdict, 43 zero-store; sweep stalled since 12-13 (#3300) |
| L5 | #3104 Count unchecked mirror files by reason word and dataset (read-only) |  | lead |  |  | done |  |  |  |  | 2h | measured on #3104: 20 unchecked files in 4 of 641 mirrors; E6 targets headers_dates_unproven, fif-person-field-unread |
| L7 | #1286, #3228 Read ISO-shaped expiry counts (before A1 merges) and the dataset merge rate (before D1 merges) |  | lead |  |  | done |  |  |  | 2026-12-17T17:43-08:00 | 2h | expiry shapes (225/1/0) and merge rate (max 8, median 3 per 72 h): D1 caps stand |
| B5 | #3255 nm000105 fixed in a patch version (owner merge), revalidated, C2 move |  | lead |  |  | owner |  |  |  |  | 1h | owner steps at rel79/B5/owner-steps.md (fix, 2.0.1, PR); then lead revalidates and moves protection |
| B6 | #3256 nm000106, as B5 |  | lead |  |  | owner |  |  |  |  | 1h | owner steps at rel79/B6/owner-steps.md (fix, 2.0.1, PR); then lead revalidates and moves protection |
| B7 | #3257 nm000107, as B5 |  | lead |  |  | owner |  |  |  |  | 1h | owner steps at rel79/B7/owner-steps.md (fix, 2.0.1, PR); then lead revalidates and moves protection |
| M1 | Merge `dev` into the epic (dispatched when `dev` moves, and before GATE) |  | simple |  |  | done |  | 3294 | r1 merge integrity: clean (two parents; diff equals dev's; both sides kept; version from dev's bot) | 2026-12-17T22:50-08:00 | 2h | merged (merge commit); epic contains dev incl. #3292 |
| C1 | Checkpoint: outline cards E1, E4, E6 completed from L3-L5; anticipation pass |  | lead |  |  | done | L3,L4,L5 |  |  |  | 1d | E1 dropped; E4, E6 moved to 0.10.80 |
| F2 | #3260 The observation schema and queue template are vendored at a pinned nemar-process commit with a drift check |  | implement |  |  | done | T4 | 3278 | r1 code+errors+tests+comments: 1 Imp, 3 Mod, 1 residual fixed (922d21ba), verified by manager | 2026-12-17T19:35-08:00 | 1d | merged 311b3eb9e; #3260 closed |
| T3 | #3182, #2332 unit-pure shard 1's Miniflare deaths are diagnosed and fixed or quarantined with a measured cause |  | hard |  |  | done | F2 | 3297 | r1: 1 Crit, 1 Imp, 3 Mod fixed (5a67a92d), verified by manager | 2026-12-17T23:20-08:00 | 2d | merged 3ad30819a (diagnostics); #2332 open for #3298 in 0.10.80 |
| E1 | #2975 A parallel downloader of one dataset no longer overloads D1 for everyone (partly landed as ADR 0173; dropped if L3 shows the bursts gone) |  | hard |  |  | dropped | C1,E2a |  |  |  | 12h | C1: L3 shows bursts gone since ADR 0173; #2975 closed |
| E4 | #1806 Every served store has a verdict and an absent one shows as unverified |  | implement |  |  | dropped | C1,D1 |  |  |  | 1d | moved to 0.10.80 by the owner (Q5) |
| E6 | #3104 The largest unchecked-mirror-file reasons are measured and their readers fixed |  | implement |  |  | dropped | C1 |  |  |  | 12h | moved to 0.10.80 by the owner (Q5) |
| D6 | #3157 Versions get a branded type (bare against tag) at measured call sites |  | implement |  |  | done | D4,E2a | 3304 | r1 1 Imp 3 Mod fixed; r2 delta clean + 1 residual fixed (97b77a4c), verified by manager | 2026-12-18 | 1d | merged 029f83abf; #3157 closed |
| D8 | #1316 zod 4 across the repository with the OpenAPI generator working; runs alone, last |  | hard |  |  | done | A1,A2,A3,A4,A5,F1a,F1b,F2,F4,T1,T2,T3,T4,T5,D1,D2,D3,D4,D6,E2a,A6,S2 | 3306 | r1 panel 1 Imp 6 Mod fixed; r2 delta 1 Minor 3 Nit fixed (de3121c7), verified by manager | 2026-12-18 | 2d | merged 6a7c476c1; #1316 closed |
| GATE | Merge `dev` in (M1), seam review, epic PR into `dev`, full CI, owner merge |  | owner |  |  | owner | A1,A2,A3,A4,A5,F1a,F1b,F2,F4,T1,T2,T3,T4,T5,D1,D2,D3,D4,D6,D8,E1,E2a,E4,E6,M1,A6 | 3307 |  |  | 1d | seam fixes merged (9067be367); #3307 CI rerunning on the new head; then owner merges epic->dev |
| W2 | #1016 The website's invite form shows the attestation, offers read or write, and sends both |  | implement |  |  | todo | GATE |  |  |  | 4h |  |
| L6 | #1016 Count existing read-write collaborators; owner-approved conversion after REL |  | lead |  |  | todo | GATE |  |  |  | 1h |  |
| REL | Release PR `dev` to `main`, release review, owner merge; precondition: the website release with W2 in production (owner; check: the invite form on nem |  | owner |  |  | owner | GATE,W2 |  |  |  | 1d |  |
| POST | Close issues with evidence; the post-release owner steps (F1b switch PR, D1 switch decision, A2-post clearing, L6 conversion, E2b merge and backfill, |  | lead |  |  | todo | REL |  |  |  | 1d |  |
| A6 | #1016 GitHub role follows the tier (read->pull, write->push) |  | hard |  |  | done | A5 | 3279 | r1 panel: 8 Imp + 5 S fixed; r2 delta: 5 Mod fixed (b66d26b7), verified by manager (220 pass) |  | 2d | merged 573400456; #1016 open for W2 |
| T6 | Account-copy parity: pending mirror reported, release strict |  | implement | none | codex | done | none | 3285 | r1 code+errors+tests+comments: 2 Mod, 3 Low fixed (e97cb8ef), verified by manager (22 pass) | 2026-12-17T20:43-08:00 | 4h | merged; epic PRs: merge the epic in, then merge on green |
| H1 | Identifier scanner starts without dependencies (#3290; hotfix .github#192 pins CLI 5db55015) |  | implement | none |  | done | none | 3292 | r1 code+tests+errors: 1 Imp, 2 Mod fixed (ae010502), verified by manager (lazy-import mutation fails) |  | 4h | merged to dev 693b55658 (owner-authorized); POST: repin .github#192 to the release, delete the tag, close #3290 |
| R1 | Runner or host interruption is the platform's failure and retries (#3291) |  | implement | none |  | done | none | 3293 | r1 panel fixed (bd80e998); r2 delta 1 Mod + 1 Minor fixed (e48b7f1d), verified by manager (mutation caught) | 2026-12-17T22:30-08:00 | 1d | merged bb34b6b5; #3291 open until the R1p runner release |
| R1p | nemar-process: runner reports its own stop as runner_stopping |  | implement | none |  | review | none | 217 | r1: 3 Imp, 2 Mod + ruling fixed (5199dca3, ab07888a: drift parser resolves constants), verified by manager | 2026-12-17T22:30-08:00 | 6h | draft; POST: repin nemar-cli pin from epic commit bb34b6b5 to the 0.10.79 release, then owner merges and releases the runner |
| S2 | #3300 The zarr fidelity sweep completes its daily run again |  | hard |  |  | done |  | 3301 | r1 panel fixed (5aac76b1); r2 delta 3 Mod 2 Low fixed (cf723128), verified by manager | 2026-12-18 |  | merged 0c2f63d4a; #3300 closed |
| SH | #3305 Dataset pull_request_target shims fail to start (owner reads the startup error; lead fixes the template) |  | lead | owner |  | owner |  |  |  |  |  | owner opens nemarDatasets/nm000105 run 50272105969 in the browser for the error text |
| DOC | docs.nemar.org: collaboration guide and account-access page for read/write tiers and attestation; regenerate the CLI command reference |  | implement |  |  | todo | GATE |  |  |  |  | before REL, beside W2 (seam review finding 5) |
| SEAM | Seam-review fixes on the epic: 0.10.79 CHANGELOG, invocation-budget sections, AGENTS.md runner-feed switch, ADR 0121 index clause |  | implement |  |  | done |  | 3309 | r1: 1 Medium 9 Low/nit fixed (c0483ebe), verified by manager | 2026-12-18T06:39-08:00 |  | merged 9067be367 (CI flakes: DataCite timeout, annex adjusted-branch; one rerun green) |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | A5/A3 add account-copy sentences: parity vs website staging stays red until W2 mirrors them (ADR 0046; precedent #2915). Merge into the epic with only that test red? | Allow, only that test red (Recommended) / Hold until W2 copy is on staging | none | 2026-12-18T12:00 | answered | Allow, only that test red (owner, 2026-12-17T17:58-08:00) |
| Q3 | - | Merge nemarDatasets/.github#191 (records provenance fields + --missing backfill; reviewed twice, CI green) and then run the missing-records backfill? | Merge, then dry run first (Recommended) / Merge only / Hold | none | 2026-12-19T17:00:00-08:00 | open |  |
| Q4 | - | L2 (#3259): the stamp-to-job join is a primary-key lookup (514 stamps, 384 jobs); server timing not measured. Add a nullable image_digest stamp column, or keep the join? | Keep the join, close #3259 (Recommended) / Add the column / Measure server timing first | none | 2026-12-19T17:00:00-08:00 | answered | Keep the join, close #3259 (owner, 2026-12-18T00:13-08:00) |
| Q5 | - | C1: E4 (show a missing Zarr verdict as unverified in API and MCP) and E6 (fix the header-date and FIF person-field readers, 20 files) in 0.10.79, or move both to 0.10.80? | Move both to 0.10.80 (Recommended) / Keep both in 0.10.79 / Keep E4, move E6 | none | 2026-12-19T17:00:00-08:00 | answered | Move both to 0.10.80 (owner, 2026-12-18T01:49-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| codex-01a286c7-632c | implementer | codex | gpt-6.2-sol high | F1a | 2026-12-17T17:33 | done |
| codex-01a286c7-6f33 | implementer | codex | gpt-6.2-sol high | A1 | 2026-12-17T17:33 | done |
| codex-01a286c7-8122 | implementer | codex | gpt-6.2-sol high | A2 | 2026-12-17T17:33 | done |
| codex-01a286c7-93d0 | implementer | codex | gpt-6.2-sol high | A5 | 2026-12-17T17:33 | done |
| codex-01a286d1-3cfe | implementer | codex | gpt-6.2-sol medium | T4 | 2026-12-17T17:43 | running |
| codex-01a286d2-c506 | implementer | codex | gpt-6.2-sol medium | A3 | 2026-12-17T17:45 | running |
| codex-01a286dc-636b | implementer | codex | gpt-6.2-sol medium | N1 | 2026-12-17T17:55 | running |
| codex-01a286e4-56c9 | implementer | codex | gpt-6.2-sol high | F3 | 2026-12-17T18:04 | running |
| codex-01a286e4-6267 | implementer | codex | gpt-6-luna max | F4 | 2026-12-17T18:04 | running |
| codex-01a286f8-9e62 | implementer | codex | gpt-6.2-sol medium | W1 | 2026-12-17T18:26 | running |
