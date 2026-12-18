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
| Last tick | 2026-12-17T21:07-08:00 |
| Next tick | 2026-12-17T21:37-08:00 |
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
| Agents today | 120 | 16 | daily | implementers and advisors spawned; PR reviews and review-fix rounds do not count (owner standing rule 2026-12-12) |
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
| A4 | #1354 ADR 0098 records why the strict bucket stays keyed on the visitor's address; #1354 closes |  | simple |  |  | todo | A2 |  |  |  | 2h |  |
| A5 | #1016 A collaborator grant records the owner's attestation and is read (default) or write; upload needs write plus service access |  | hard |  |  | done |  | 3274 | r1 security+errors/types+tests: 5 Imp, ~15 Mod/Low fixed (1a53a6b3); r2 delta (2): all resolved; 2 Low, 1 Sug, 3 Nit to fix (no r3) | 2026-12-17T17:33 | 2d | merged f079457bb (parity red per Q1); #1016 open for A6 + W2; owner step L6 (convert old rows) at POST |
| F1a | #3268 An administrator's `--eligible` fills the runners from the eligible queue (dry run lists memory) |  | hard |  |  | done |  | 3272 | r1 panel (1 Crit, 5 Imp, 10 Mod, 4 Sug) fixed; r2 delta: 2 Mod, 4 Low fixed (e48f20ba), verified by manager (463/0) | 2026-12-17T17:33 | 12h | merged 2be81f43a; #3268 stays open for F1b |
| F1b | #3268 A production tick on its own trigger feeds the runners under the owner's new switch |  | hard |  |  | review | F1a | 3281 | r1 panel fixed (6a100756); r2 delta: 1 Imp, 1 Med, 1 Low fixed (42ee0fd0), verified by manager (78 + 263 pass) | 2026-12-17T19:43-08:00 | 12h | merge on green after T6 |
| F3 | #3261 `nemar-runner image pull/check` stages a release's SIF by digest with the job's verified path |  | hard |  |  | done |  |  | r1 panel: 2 Imp, ~8 Mod/Minor fixed; r2 delta: 1 Mod, 2 Minor fixed (356ff732), verified by manager | 2026-12-17T18:04 | 12h | merged nemar-process dev 19fff131a; #3261 closed |
| F4 | #3251 A signed CUDA image's recipe-version print is a fixture asserted like the CPU print |  | simple |  |  | done |  | 3276 | r1 tests: 3 Minor, 2 Nit fixed (a436528a) | 2026-12-17T18:04 | 4h | merged 801378845; #3251 closed |
| W1 | website#658 The admin coverage view accepts `offered: false` entries |  | implement |  |  | done |  | website#659 | r1 code+tests: 1 Imp, 7 Mod/Low fixed (bcc6b58b), verified by manager | 2026-12-17T18:26 | 4h | merged website staging 8478b1dd; website#658 closed |
| N1 | #3155 neuroschema 0.8.1: `signal_summary.channel_names`, `provenance.version`, `provenance.source_commit` (owner merges and tags) |  | implement |  |  | done |  | neuroschema#53 | r1 code+types+tests+docs: 2 Imp, 1 Mod, 2 Low fixed (82420f13); no r2 (docs/rules/test) | 2026-12-17T17:55 | 1d | neuroschema#53 merged 398da07d; v0.8.1 tagged (dab481ca) by lead at owner request |
| T1 | #3245 The ledger concurrency failures are reproduced under load and fixed at their cause, or proven test timing and made deterministic |  | hard |  |  | review |  | 3283 | r1 tests+code: 1 Mod, 3 Low fixed (58b5e8d8 + lead 2022b781), verified by manager | 2026-12-17T19:13-08:00 | 1d | merge on green after T6 |
| T2 | #3244 `compute-derivatives.test.ts` is inside the default typecheck with its errors fixed |  | implement |  |  | review |  | 3277 | r1 types+code+tests: 2 Minor fixed (ee3d9501), verified by manager (178 pass) | 2026-12-17T19:09-08:00 | 4h | merge after T6 makes parity green |
| T4 | #3154 The onboarding workflow parity check compares a PR against the deployed copy at its base, strict on pushes |  | implement |  |  | done |  | 3273 | r1 panel: 1 Imp (redesign), 8 Mod/Minor fixed (a270debc); r2 delta: 1 Mod, 1 Minor fixed (ef49e08f), verified by manager | 2026-12-17T17:43 | 1d | merged ; #3154 closed; F2 unblocked |
| T5 | #2666 Eight re-pull test headers are proven by mutation or narrowed |  | implement |  | codex | active |  |  |  | 2026-12-17T20:13-08:00 | 20h | r2 resumed with the settle fix (#3286) and remaining headers |
| D1 | #3228 A daily sweep reports a merged dataset PR left untagged; re-dispatch only under a new owner switch and only on an unmoved `main` |  | hard |  |  | todo | F1b |  |  |  | 12h |  |
| D2 | #3236 The strip script pages the whole catalog and fails loudly on truncation |  | simple |  |  | review |  | 3282 | r1 code+errors+tests: 2 Imp, 1 Mod fixed (2658f362), verified by manager (52 pass) | 2026-12-17T19:35-08:00 | 2h | merge on green after T6 |
| D3 | #3195 `admin doctor` fix mode under `--json` prints exactly one JSON document |  | simple |  |  | review |  | 3284 | r1 code+tests: 1 Med, 3 Low fixed (4f5be50f), verified by manager (15 pass) | 2026-12-17T20:13-08:00 | 2h | merge on green after T6 |
| D4 | #3167 The Zarr source check reads a truncated listing as unverifiable; the other two readers are pinned by tests |  | implement |  |  | active |  |  |  | 2026-12-17T21:10-08:00 | 4h | stopped at stamp condition; lead widened scope to runner replay; resume on a free slot |
| D5 | #1533 Every 0.10.8 review item is already done, declined or split (union merged in #3173): the lead verifies, comments and closes |  | lead |  |  | done |  |  |  |  | 1h | #1533 closed with evidence (4/4 checks) |
| D7 | #1515 The fix shipped in #1517 and #2865: the lead reads nm000284's stored finding (read-only) and closes |  | lead |  |  | todo |  |  |  |  | 1h |  |
| E2a | #3155 records.json served with an ETag and edge cache |  | implement |  | codex | active |  |  |  | 2026-12-17T21:12-08:00 | 1d | worker r1 running |
| E2b | #3155 The records emitter fills the three neuroschema 0.8.1 fields and pins 0.8.1; backfill `--missing` (owner merges and runs) |  | implement |  | codex | active | N1 |  |  | 2026-12-17T21:18-08:00 | 1d | worker r1 running |
| E2c | #3155 The docs.nemar.org page for records.json |  | simple |  |  | todo | E2a,E2b |  |  |  | 4h |  |
| E3 | #1977 Delivered by #1978 (ADR 0114); the lead records a staging clone and annex get, or moves #1977 to 0.11.0 if staging holds no such dataset |  | lead |  |  | todo |  |  |  |  | 4h |  |
| E5 | #1545 nm000110 requeued and the catalog swept for collapsed stores |  | lead |  |  | todo |  |  |  |  | 4h |  |
| L2 | #3259 Measure the stamp-to-job join; close or ask per ruling 1 |  | lead |  |  | todo |  |  |  |  | 2h |  |
| L3 | #2975 Measure the data host's D1 overloads since ADR 0173 (read-only) |  | lead |  |  | todo |  |  |  |  | 2h |  |
| L4 | #1806 Break down the NULL-verdict cohort by reason (read-only) |  | lead |  |  | todo |  |  |  |  | 2h |  |
| L5 | #3104 Count unchecked mirror files by reason word and dataset (read-only) |  | lead |  |  | todo |  |  |  |  | 2h |  |
| L7 | #1286, #3228 Read ISO-shaped expiry counts (before A1 merges) and the dataset merge rate (before D1 merges) |  | lead |  |  | done |  |  |  | 2026-12-17T17:43-08:00 | 2h | expiry shapes (225/1/0) and merge rate (max 8, median 3 per 72 h): D1 caps stand |
| B5 | #3255 nm000105 fixed in a patch version (owner merge), revalidated, C2 move |  | lead |  |  | todo |  |  |  |  | 1h |  |
| B6 | #3256 nm000106, as B5 |  | lead |  |  | todo |  |  |  |  | 1h |  |
| B7 | #3257 nm000107, as B5 |  | lead |  |  | todo |  |  |  |  | 1h |  |
| M1 | Merge `dev` into the epic (dispatched when `dev` moves, and before GATE) |  | simple |  |  | todo |  |  |  |  | 2h |  |
| C1 | Checkpoint: outline cards E1, E4, E6 completed from L3-L5; anticipation pass |  | lead |  |  | todo | L3,L4,L5 |  |  |  | 1d |  |
| F2 | #3260 The observation schema and queue template are vendored at a pinned nemar-process commit with a drift check |  | implement |  |  | review | T4 | 3278 | r1 code+errors+tests+comments: 1 Imp, 3 Mod, 1 residual fixed (922d21ba), verified by manager | 2026-12-17T19:35-08:00 | 1d | merge on green after T6 |
| T3 | #3182, #2332 unit-pure shard 1's Miniflare deaths are diagnosed and fixed or quarantined with a measured cause |  | hard |  |  | todo | F2 |  |  |  | 2d |  |
| E1 | #2975 A parallel downloader of one dataset no longer overloads D1 for everyone (partly landed as ADR 0173; dropped if L3 shows the bursts gone) |  | hard |  |  | outline | C1,E2a |  |  |  | 12h |  |
| E4 | #1806 Every served store has a verdict and an absent one shows as unverified |  | implement |  |  | outline | C1,D1 |  |  |  | 1d |  |
| E6 | #3104 The largest unchecked-mirror-file reasons are measured and their readers fixed |  | implement |  |  | outline | C1 |  |  |  | 12h |  |
| D6 | #3157 Versions get a branded type (bare against tag) at measured call sites |  | implement |  |  | todo | D4,E1,E2a |  |  |  | 1d |  |
| D8 | #1316 zod 4 across the repository with the OpenAPI generator working; runs alone, last |  | hard |  |  | todo | A1,A2,A3,A4,A5,F1a,F1b,F2,F4,T1,T2,T3,T4,T5,D1,D2,D3,D4,D6,E1,E2a,E4,E6,A6 |  |  |  | 2d |  |
| GATE | Merge `dev` in (M1), seam review, epic PR into `dev`, full CI, owner merge |  | owner |  |  | owner | A1,A2,A3,A4,A5,F1a,F1b,F2,F4,T1,T2,T3,T4,T5,D1,D2,D3,D4,D6,D8,E1,E2a,E4,E6,M1,A6 |  |  |  | 1d |  |
| W2 | #1016 The website's invite form shows the attestation, offers read or write, and sends both |  | implement |  |  | todo | GATE |  |  |  | 4h |  |
| L6 | #1016 Count existing read-write collaborators; owner-approved conversion after REL |  | lead |  |  | todo | GATE |  |  |  | 1h |  |
| REL | Release PR `dev` to `main`, release review, owner merge; precondition: the website release with W2 in production (owner; check: the invite form on nem |  | owner |  |  | owner | GATE,W2 |  |  |  | 1d |  |
| POST | Close issues with evidence; the post-release owner steps (F1b switch PR, D1 switch decision, A2-post clearing, L6 conversion, E2b merge and backfill, |  | lead |  |  | todo | REL |  |  |  | 1d |  |
| A6 | #1016 GitHub role follows the tier (read->pull, write->push) |  | hard |  |  | review | A5 | 3279 | r1 panel: 8 Imp + 5 S fixed; r2 delta: 5 Mod fixed (b66d26b7), verified by manager (220 pass) |  | 2d | merge on green after T6 |
| T6 | Account-copy parity: pending mirror reported, release strict |  | implement | none | codex | review | none | 3285 | r1 code+errors+tests+comments: 2 Mod, 3 Low fixed (e97cb8ef), verified by manager (22 pass) | 2026-12-17T20:43-08:00 | 4h | merge on green; then rerun CI on T1 T2 D2 F2 A6 D3 |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | - | A5/A3 add account-copy sentences: parity vs website staging stays red until W2 mirrors them (ADR 0046; precedent #2915). Merge into the epic with only that test red? | Allow, only that test red (Recommended) / Hold until W2 copy is on staging | none | 2026-12-18T12:00 | answered | Allow, only that test red (owner, 2026-12-17T17:58-08:00) |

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
