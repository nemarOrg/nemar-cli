# MeSH mirror epic #2731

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
| Plan | .context/plans/mesh-mirror/plan.md |
| Repo | nemarOrg/nemar-cli |
| Integration branch | feature/issue-2731-epic-mesh-mirror |
| Manager id | mesh-mirror-manager |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-03T20:46-08:00 |
| Next tick | 2026-12-03T21:16-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-03T15:07-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| worker-light | Haiku max | gpt-6-luna max | cost-efficient coding model | clear, repeatable cards from a fully specified brief |
| worker | Opus medium | gpt-6-luna max | balanced coding model | routine cards from a detailed plan |
| worker-hard | Opus high | gpt-6.1-terra xhigh | balanced reasoning model | owner 2026-12-03: Opus high for hard cards |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strong reasoning model | default for planning, design, first-level advice |
| frontier | Fable | gpt-6.2-astra xhigh | strongest model | only when the owner asks, for long-horizon planning, or a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6-luna max | balanced coding model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | worker-light, worker, worker-hard | 3 | gui, browser | owner cap: at most 3 agents at once, implementers and reviewers counted together |
| claude-opus | Claude | lead | 0 | gui, browser | the manager is the lead (owner grant) |
| codex | Codex | worker-light, worker, worker-hard, lead | 0 | | owner opens this slot; never computer use or visible runs |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 40 | 28 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | [#2730 tri-state live lookups](cards/P1.md) | - | worker |  | claude-worker | done |  | 2750 | r1 contract+verification: 1 Imp, 2 Mod, 1 Sug, all fixed (ef0995b0); no r2 (not substantial) | 2026-12-03T15:12 | 3h | merged b7367b63; worktree removed |
| P2 | [#2732 schema, parser, store](cards/P2.md) | - | worker-hard |  | claude-worker | done |  | 2756 | r1 contract+verification: 2 Imp, 4 Sug fixed; r2 delta clean | 2026-12-03T15:40 | 1d | merged 19290bdc; worktree removed |
| P3 | [#2733 sync step, admin, CLI](cards/P3.md) | - | worker-hard |  | claude-worker | done | P2 | 2780 | r1 contract+verification: 2 Imp, 1 Mod, 2 residual, 1 Sug + probe decision fixed; r2 1 Imp fixed (4df3cd27), verified | 2026-12-03T17:35 | 1d | merged 7c6e8180 (checks green on b7cda217); worktree removed |
| P4 | [#2734 validator mirror first](cards/P4.md) | - | worker |  | claude-worker | done | P1,P2 | 2779 | r1 contract+verification: 1 Imp, 2 Mod, 1 Sug + 2 rulings fixed; r2 delta clean | 2026-12-03T17:35 | 5h | merged 604ac640 (checks green on f4dbe25e); worktree removed |
| P5 | [#2735 public lookup](cards/P5.md) | - | worker |  | claude-worker | done | P4 | 2787 | r1 contract+verification: 2 Imp, 2 Mod, 1 Sug fixed, 1 Sug rejected; r2 delta clean (+1 optional taken) | 2026-12-03T18:15 | 5h | merged 5f99df66 (checks green on a298adc3); worktree removed |
| P6 | [#2736 cron and alert](cards/P6.md) | - | worker |  | claude-worker | done | P3 | 2794 | r1 contract+verification: 4 Imp, 2 Sug, 2 decisions, 1 check fixed; r2 1 Imp fixed (bfbc37d8), verified | 2026-12-03T18:40 | 6h | merged f9343ea7 (Tests completed/success on 707da164, attempt 2 after a locale-install fault) |
| F1 | Finalize: merge dev, ADR, seam review, epic PR | - | lead |  | claude-worker | review | P1,P2,P3,P4,P5,P6 | 2807 | seam r1: ready-with-fixes; 2 Imp (trigram gate wording, docs untracked) fixed in PR body + docs#162; 3 Mod in fix PR F2 | 2026-12-03T19:30 | 4h | epic at cd43a435 (G1a merged; migration-number guard passes: 0180 above 0176); F2 adding hook timeouts, then PR; #2807 waits on owner Q3 |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | F1 | Backup must skip mirror rows and FTS shadow tables before the migration reaches prod (owner-items.md Q1 has the drafted lib.sh change). Who applies it? | Owner applies the drafted lib.sh change before the release (Recommended) / Manager opens a PR on nemar-db-backup for owner review | none | 2026-12-10T17:00 | closed | lead passed the backup exclusion to G2, whose D1 backup change owns it |
| Q2 | P5 | docs.nemar.org page for the public MeSH lookup lives in nemarOrg/docs, outside this workspace. How to cover it? | Owner adds a short API-reference section after release, from OpenAPI (Recommended) / Manager drafts the page text in the plan pack for the owner to paste | none | 2026-12-10T17:00 | closed | tracked as nemarOrg/docs#162 |
| Q3 | F1 | Verify the FTS5 trigram tokenizer on a scratch remote D1 before the epic merges into dev (owner-items.md Q3 has the three commands). | Owner runs the scratch-D1 probe before the dev merge (Recommended) / Owner accepts the risk and lets the dev deploy be the probe | none | 2026-12-10T17:00 | closed | 2026-12-04 lead ran the probe with owner approval: trigram accepted, MATCH returned [{rowid:1}]; probe DB deleted |
| Q4 | F1 | Re-enrich datasets whose MeSH tags were stripped during the 2026-12-03 NLM outage? No epic goal covers repairing past output. | Owner decides after release; manager lists affected runs from logs if asked (Recommended) / Out of scope | none | 2026-12-10T17:00 | closed | lead: out of scope; filed #2812 for the owner |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
| impl-P1 | implementer | claude-worker | Opus medium | P1 | 2026-12-03T15:12 | closed |
| pack-review | reviewer | claude-worker | Opus high | F1 | 2026-12-03T15:12 | done |
| rev-P1-contract | reviewer | claude-worker | Opus medium | P1 | 2026-12-03T15:25 | done |
| rev-P1-verification | reviewer | claude-worker | Opus medium | P1 | 2026-12-03T15:25 | done |
| impl-P2 | implementer | claude-worker | Opus high | P2 | 2026-12-03T15:40 | closed |
| rev-P2-contract | reviewer | claude-worker | Opus medium | P2 | 2026-12-03T16:25 | done |
| rev-P2-verification | reviewer | claude-worker | Opus medium | P2 | 2026-12-03T16:25 | done |
| rev-P2-delta | reviewer | claude-worker | Opus medium | P2 | 2026-12-03T17:00 | done |
| impl-P3 | implementer | claude-worker | Opus high | P3 | 2026-12-03T17:35 | closed |
| impl-P4 | implementer | claude-worker | Opus medium | P4 | 2026-12-03T17:35 | closed |
| rev-P4-contract | reviewer | claude-worker | Opus medium | P4 | 2026-12-03T17:20 | done |
| rev-P4-verification | reviewer | claude-worker | Opus medium | P4 | 2026-12-03T17:20 | done |
| rev-P3-contract | reviewer | claude-worker | Opus medium | P3 | 2026-12-03T17:20 | done |
| rev-P3-verification | reviewer | claude-worker | Opus medium | P3 | 2026-12-03T17:35 | done |
| rev-P4-delta | reviewer | claude-worker | Opus medium | P4 | 2026-12-03T18:05 | done |
| rev-P3-delta | reviewer | claude-worker | Opus medium | P3 | 2026-12-03T18:30 | done |
| impl-P5 | implementer | claude-worker | Opus medium | P5 | 2026-12-03T18:15 | closed |
| rev-P5-contract | reviewer | claude-worker | Opus medium | P5 | 2026-12-03T18:30 | done |
| rev-P5-verification | reviewer | claude-worker | Opus medium | P5 | 2026-12-03T18:30 | done |
| rev-P5-delta | reviewer | claude-worker | Opus medium | P5 | 2026-12-03T19:00 | done |
| impl-P6 | implementer | claude-worker | Opus medium | P6 | 2026-12-03T18:40 | closed |
| rev-P6-contract | reviewer | claude-worker | Opus medium | P6 | 2026-12-03T19:10 | done |
| rev-P6-verification | reviewer | claude-worker | Opus medium | P6 | 2026-12-03T19:10 | done |
| impl-F1 | implementer | claude-worker | Opus medium | F1 | 2026-12-03T19:30 | closed |
| rev-F1 | reviewer | claude-worker | Opus medium | F1 | 2026-12-03T19:50 | done |
| rev-P6-delta | reviewer | claude-worker | Opus medium | P6 | 2026-12-03T20:30 | done |
| rev-seam | reviewer | claude-worker | Opus medium | F1 | 2026-12-03T21:20 | done |
| impl-F2 | implementer | claude-worker | Opus medium | F1 | 2026-12-03T21:45 | fixing |
