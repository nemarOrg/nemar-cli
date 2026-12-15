# 0.10.76 (epic #3153)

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
| Plan | .context/plans/release-0.10.76/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/epic-0.10.76 |
| Manager id | - |
| State | paused |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | - |
| Next tick | - |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-14T18:56-08:00 |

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
| Agents today | 120 | 0 | daily | implementers and advisors spawned; PR reviews and review-fix rounds do not count (owner standing rule 2026-12-12) |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 10 | 0 | never | lead tier; limit carried from 0.10.75 (owner, 2026-12-13); plan approved 2026-12-14 |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| K1 | [PR #3087 GH013 push, fixes #3102](cards/K1.md) |  | reviewer |  |  | todo |  | 3087 |  |  | 1d |  |
| K2 | [PR #3092 truncated tree subject_count](cards/K2.md) |  | reviewer |  |  | todo |  | 3092 |  |  | 1d |  |
| K3 | [PRs #3077 + #3106 denial codes, 429](cards/K3.md) |  | reviewer |  |  | todo |  | 3077 |  |  | 1d |  |
| K4 | [PR #3075 recordings by stem](cards/K4.md) |  | reviewer |  |  | todo |  | 3075 |  |  | 1d |  |
| K5 | [PR #3078 dataset get --all (#3070)](cards/K5.md) |  | reviewer |  |  | todo |  | 3078 |  |  | 1d |  |
| K6 | [PR #3076 one JSON writer](cards/K6.md) |  | reviewer |  |  | todo | K1,K3,K5 | 3076 |  |  | 1d |  |
| K7 | [PR #3080 partial clones](cards/K7.md) |  | reviewer |  |  | todo | K5,K6 | 3080 |  |  | 2d | contributor: drop workflow-sync commit |
| K8 | [PR #3093 availability on version change](cards/K8.md) |  | reviewer |  |  | todo |  | 3093 |  |  | 2d | contributor: drop workflow-sync commit |
| K11 | [PR #3082 figshare lineage + ADR 0139 amendment](cards/K11.md) |  | reviewer |  |  | todo |  | 3082 |  |  | 2d | commit amendment on epic, then contributor rebases |
| K12 | [Close PR #3091, pointer to N1](cards/K12.md) |  | manager |  |  | todo |  | 3091 |  |  | 1h |  |
| K13 | [Close PRs #3083-#3086 with pointers](cards/K13.md) |  | manager |  |  | todo |  |  |  |  | 1h |  |
| A1 | [#3138 + #3123 admin.ts help, stderr](cards/A1.md) |  | implement |  |  | todo | K6 |  |  |  | 6h |  |
| B1 | [#3112 FIF person-field cut parity](cards/B1.md) |  | hard |  |  | todo |  |  |  |  | 6h |  |
| B2 | [#3116 listAnnexedKeys NUL-separated](cards/B2.md) |  | implement |  |  | todo | K5 |  |  |  | 2h |  |
| B3 | [#3152 mirror ack by attested key set](cards/B3.md) |  | hard |  |  | todo | B1,B2 |  |  |  | 1.5d |  |
| B4 | [#3104 unchecked coverage report](cards/B4.md) |  | hard |  |  | outline | B1 |  |  |  | 1d | lead rewrites after B1 and owner read |
| C1 | [#3139 re-dispatch stuck checks on PR heads](cards/C1.md) |  | hard |  |  | todo |  |  |  |  | 6h |  |
| C2 | [#3105 retire LEGACY_INLINE_BIDS_REPOS](cards/C2.md) |  | hard |  |  | todo | C1 |  |  |  | 6h |  |
| C3 | [#3100 validator arguments declared once](cards/C3.md) |  | implement |  |  | todo |  |  |  |  | 6h |  |
| E1 | [#3101 truncated tree is never complete](cards/E1.md) |  | hard |  |  | todo | K2 |  |  |  | 1.5d |  |
| F1 | [#3062 + #3069 adopt orphan annex-uuid](cards/F1.md) |  | hard |  |  | todo |  |  |  |  | 6h |  |
| G1 | [#3128 #2332 #3056 Miniflare template D1](cards/G1.md) |  | hard |  |  | todo |  |  |  |  | 1.5d |  |
| G2 | [#3103 test schemas from migrations](cards/G2.md) |  | implement |  |  | todo | G1 |  |  |  | 6h |  |
| G3 | [#3015 outbound network guard for tests](cards/G3.md) |  | hard |  |  | todo |  |  |  |  | 1d |  |
| Z1 | [#2292 stale conversion sweep 24 h](cards/Z1.md) |  | hard |  |  | todo | Z2 |  |  |  | 1.5d |  |
| Z2 | [#2980 scripts/zarr ruff clean, in CI](cards/Z2.md) |  | implement |  |  | todo |  |  |  |  | 6h |  |
| H1 | [#3149 publish list withholds previous_request_id](cards/H1.md) |  | implement |  |  | todo |  |  |  |  | 2h |  |
| H2 | [#3125 drift scanner non-UTF-8](cards/H2.md) |  | implement |  |  | todo | Z2 |  |  |  | 2h |  |
| H3 | [#3044 git-annex install flake](cards/H3.md) |  | implement |  |  | todo |  |  |  |  | 4h |  |
| H4 | [#1056 review test gaps](cards/H4.md) |  | implement |  |  | todo |  |  |  |  | 6h |  |
| H5 | [#308 download STS GetObject live check](cards/H5.md) |  | implement |  |  | todo |  |  |  |  | 2h |  |
| H6 | [#1533a ArchiveSkipDecision union](cards/H6.md) |  | implement |  |  | todo |  |  |  |  | 2h |  |
| H7 | [#2129 bun audit triage](cards/H7.md) |  | implement |  |  | todo |  |  |  |  | 2h | no PR: manager posts the triage on #2129 |
| N1 | [#3061 upstream_source from SourceDatasets](cards/N1.md) |  | hard |  |  | todo |  |  |  |  | 6h |  |
| P1 | [#3146 floor recipe and registry together](cards/P1.md) |  | hard |  |  | outline |  |  |  |  | 6h | waits on Q10 (recipe version bump or engine move only) |
| R1 | [#3151 no tag before first publication](cards/R1.md) |  | hard |  |  | todo | K6 |  |  |  | 1.5d | .github PR merges at POST, not in the epic |
| CLOSE | [Close with evidence; moves](cards/CLOSE.md) |  | manager |  |  | todo |  |  |  |  | 1h |  |
| OS | Owner reads: #2975 AE, #1806 R1, #3104, P2 parity, #1515, #2292 log, #1977 |  | lead |  |  | owner |  |  |  |  |  | owner session |
| O2 | D3 shim sweep after CENTRAL_CHECK_DISPATCH flip (from 0.10.75) |  | lead |  |  | owner |  |  |  |  |  | 30/h for 100 repos, then 60/h (Q19) |
| O3 | #1379 signed deploy tag, --verify-deploy on Hallu |  | lead |  |  | owner |  |  |  |  |  | owner |
| O4 | #1122 on007808 store check, then close |  | lead |  |  | owner |  |  |  |  |  | owner |
| O5 | #1545 nm000110 requeue, collapsed-store sweep |  | lead |  |  | owner | O3 |  |  |  |  | owner |
| O6 | Delete Hallu webhook token backup |  | lead |  |  | owner |  |  |  |  |  | owner |
| O7 | OpenNeuro message draft: review and send |  | lead |  |  | owner |  |  |  |  |  | owner |
| K9 | [PR #3090 minimums on changed head](cards/K9.md) |  | reviewer |  |  | todo | C1 | 3090 |  |  | 2d | contributor: drop sync commit; migration renumber |
| K10 | [PR #3095 CI-pending retry on tick](cards/K10.md) |  | reviewer |  |  | todo | K9 | 3095 |  |  | 2d | after K9 |
| G4 | [#2377 re-pull CLI budgets, zarr clock](cards/G4.md) |  | implement |  |  | todo | Z2 |  |  |  | 6h |  |
| P2 | [#3038 drop merged stamp tables](cards/P2.md) |  | hard |  |  | todo | OS |  |  |  | 6h | waits for owner row-parity read |
| GATE | Seam review, epic to dev |  | lead |  |  | todo | K1,K2,K3,K4,K5,K6,K7,K8,K9,K10,K11,A1,B1,B2,B3,B3b,C1,C2,C3,E1,F1,G1,G2,G3,G4,Z1,Z2,H1,H2,H3,H4,H5,H6,H7,H8,N1,P1,P2,R1 |  |  |  | 1d |  |
| REL | Release PR dev to main |  | lead |  |  | todo | GATE |  |  |  | 1d |  |
| POST | Close milestone issues; R1 .github PR; owner post-release steps (C2 ruleset, signed deploy) |  | lead |  |  | todo | REL |  |  |  | 7d |  |
| B3b | [#3152 re-pull screen ack by attested key set](cards/B3b.md) |  | hard |  |  | todo | B3 |  |  |  | 6h |  |
| H8 | [Worker runtime advisories: MCP SDK, zod4, hono](cards/H8.md) |  | hard |  |  | todo |  |  |  |  | 6h |  |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q9 | - | R1 (#3151): the reconcile route also deletes the S3 archive built from the early tag of a never-published private version (beyond the tag and release Q8 named). Allow? | Allow, same checks: no published version, no DOI (Recommended) / Tag and release only; keep the archive | none | 2026-12-17T17:00 | open |  |
| Q10 | P1 | P1 (#3146): nemar-process says an eegprep move is not a new RECIPE_VERSION. Move RECIPE_ENGINE only, or bump the floor to b7 (cascades to nemar-ica)? Both need a released nemar-process image. | A: engine move only (Recommended) / B: bump floor to b7 | none | 2026-12-17T17:00 | open |  |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
