# G4a deposit path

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
| Integration branch | feature/issue-2911-epic-g4a-deposit-path (named when the epic issue exists; form feature/issue-N-epic-g4a-deposit-path) |
| Manager id | mba-claude-opus |
| State | running |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | 2026-12-07T21:24-08:00 |
| Next tick | 2026-12-07T21:54-08:00 |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-05T16:14-08:00 |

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
| Agents today | 40 | 0 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; frontier only when the owner or the plan says |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|
| W0 | pre-screen: every issue re-measured on origin/dev | 1 | done | research/remeasure-2026-12-05.md written; PS posts it |
| W1 | six cards with disjoint files, security first (D1, S0, P1, then A1, C1, U1) | 15 | done | six phase PRs merged into the epic branch |
| W2 | the transfer.ts chain (D2, L1, S1) and P2 beside it | 12 | done | D2, L1, S1, P2 merged; no copy without --fast left in upload, push, update |
| W3 | prefix-only credentials (S2, S3), only if Q3 and Q4 are answered and O3 ran | 8 | hold | merged, or left out of the epic by program rule 17 |
| W4 | close out: T1, DOC, GATE | 6 | done | epic-to-dev PR open with the twelve seam checks recorded |

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PS | [Post the pre-screen](cards/PS.md) | W0 | lead | none | claude-opus | done | - | - | - | - | 1h | - |
| D1 | [Size check before complete 1934](cards/D1.md) | W1 | hard | none | claude-worker | done | - | 2924 | reviewed on PR | - | 1d | - |
| S0 | [Request shape, canary, decision record 941](cards/S0.md) | W1 | hard | none | claude-worker | done | - | 2921 | reviewed on PR | - | 1d | - |
| P1 | [Refused annex branch push fails the step 2600](cards/P1.md) | W1 | implement | none | claude-worker | done | - | 2917 | reviewed on PR; +2961 | - | 4h | - |
| A1 | [Signed-out admin and sandbox exit 1 2669](cards/A1.md) | W1 | simple | none | claude-worker | done | - | 2918 | reviewed on PR; +2967,2969 | - | 3h | - |
| C1 | [Corrupt config reported before commands 2607](cards/C1.md) | W1 | implement | none | claude-worker | done | - | 2914 | reviewed on PR | - | 3h | - |
| U1 | [One update command that crosses a minor 2212](cards/U1.md) | W1 | implement | none | claude-worker | done | - | 2916 | reviewed on PR | - | 5h | - |
| D2 | [Retract and resend a wrong-size object 1934](cards/D2.md) | W2 | hard | none | claude-worker | done | D1 | 2940 | reviewed on PR | - | 1d | - |
| L1 | [Name the file that outlasts a lease 2219](cards/L1.md) | W2 | implement | none | claude-worker | done | D2 | 2943 | reviewed on PR | - | 4h | - |
| S1 | [Copy path needs no bucket read 941](cards/S1.md) | W2 | hard | none | claude-worker | done | D2,L1 | 2953 | reviewed on PR | - | 1d | - |
| P2 | [dataset update copies through the checked path](cards/P2.md) | W2 | implement | none | claude-worker | done | D2 | 2944 | reviewed on PR | - | 6h | - |
| S2 | [Prefix-only session policies, Worker 941](cards/S2.md) | W3 | hard | none | claude-worker | owner | S0 | - | - | - | 1d | waits on owner canary O3, then Q3 re-asked; lead completes card |
| S3 | [Remote setup without a bucket read, CLI 941](cards/S3.md) | W3 | hard | none | claude-worker | owner | S1,S2 | - | - | - | 1d | after S2 and Q3 |
| T1 | [annex-gate list and timings rows](cards/T1.md) | W4 | simple | none | claude-worker | done | D1,D2,P1,P2,L1,S0,S1 | 2955 | reviewed on PR | - | 2h | - |
| DOC | [Documentation and changelog](cards/DOC.md) | W4 | implement | none | claude-worker | done | D1,D2,P1,P2,A1,C1,U1,L1,S1 | 2954 | reviewed on PR | - | 3h | - |
| GATE | [Seam review and epic-to-dev PR](cards/GATE.md) | W4 | hard | none | claude-worker | done | T1,DOC | 2956 | seam review on PR; +2971 | - | 6h | - |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | D2 | 1934: when an object is at the wrong size, may the CLI withdraw the location-log record and send the file again through git-annex (a new version over the short object), once per run, with the uploader's ordinary credentials? | Yes, retract and resend once (Recommended) / Detect and stop only; an administrator removes the object by hand | none | 2026-12-08T17:00 | closed | yes (owner, 2026-12-07T10:06-08:00) |
| Q2 | D1 | 1934: will the owner run the read-only fleet audit for recorded keys at the wrong size (nemar admin rework annex key-registration, no --apply), and may the manager ask the reporter to report the multipart truncation to git-annex upstream? | Yes to both (Recommended) / Audit only / Neither for now | none | 2026-12-09T17:00 | open |  |
| Q4 | S2 | 941: roll out as download policy for everyone at once, prefix-only upload policy for a CLI that asks for it, then an owner switch that makes it unconditional (old CLIs such as 0.8.75 break at the switch)? | Yes, switch 30 days after 0.10.77 with a notice (Recommended) / Yes, but the switch date is set later / Unconditional at 0.10.77 by raising the minimum CLI version for upload credentials | none | 2026-12-10T17:00 | closed | recommended rollout; owner switch 30 days after 0.10.77 (owner, 2026-12-07T10:07-08:00) |
| Q5 | L1 | 2219: raise the longest upload lease above 2 hours for a batch that holds a very large file (a federation token may last 36 hours)? | Not in 0.10.77; name the file and ask the reporter first (Recommended) / Allow up to 12 hours on request | none | 2026-12-09T17:00 | closed | accept: no lease raise (owner, 2026-12-07T10:10-08:00) |
| Q6 | U1 | 2212: add a nemar update command, as the issue suggests, beside fixing the banner? | No, the banner names the command (Recommended) / Yes, a command that prints it / Yes, a command that runs it | none | 2026-12-09T17:00 | closed | accept: no update command (owner, 2026-12-07T10:10-08:00) |
| Q7 | A1 | 2669: should nemar sandbox, sandbox status and sandbox reset also exit 1 when nobody is signed in, while queries such as nemar auth status keep exit 0? | Yes to both (Recommended) / Admin commands only | none | 2026-12-08T17:00 | closed | yes to both (owner, 2026-12-07T10:07-08:00) |
| Q8 | C1 | 2607: refuse every command before it starts while config.json is not valid JSON (help, version and completion excepted), instead of patching each catch? | Yes, one check before any command (Recommended) / Rethrow in the dataset commands only, as the issue words it | none | 2026-12-08T17:00 | closed | yes, one check (owner, 2026-12-07T10:07-08:00) |
| Q9 | - | 2141: parts 1 and 2 are on dev. Move the rest (reuse a passing BIDS validation for an unchanged tree, --resume-data-only) to milestone 0.10.80, and never reuse the identifier preflight (ADR 0087)? | Move to 0.10.80 (Recommended) / Build the validation reuse in 0.10.77 / Close the remainder as not planned | Move to 0.10.80 | 2026-12-09T17:00 | closed | move remainder to 0.10.80 (owner, 2026-12-07T10:07-08:00) |
| Q10 | P2 | dataset update: once upload credentials were issued, should a failed copy or a refused git-annex branch push stop before the pull request with exit 1, as dataset push does, while a contributor refused credentials continues as today? | Yes (Recommended) / Keep the warnings | none | 2026-12-08T17:00 | closed | yes (2026-12-06) (owner, 2026-12-07T10:07-08:00) |
| Q11 | U1 | 2212: installed CLIs older than 0.10.77 keep printing the old banner. Will the owner publish one system notice naming bun install -g nemar-cli@latest after 0.10.77 is on npm (notices have no version filter, so everyone sees it)? | Yes, once, with an expiry (Recommended) / No notice | none | 2026-12-12T17:00 | closed | No system notice for the CLI update (owner, 2026-12-07T23:01-08:00) |
| Q3 | S2 | 941: how is a new dataset's first initremote run once credentials no longer list the bucket? Options (a) to (c) and the evidence are in plan section 4 and S0's decision record. | (a) An empty bucket for that one command (Recommended) / (b) A second 15-minute credential that may list / (c) The Worker writes the marker and remote record / Leave the policy as it is | none | 2026-12-10T17:00 | open |  |
| Q12 | - | #2957 dev half: add abort-incomplete-multipart-uploads (7 days) to bucket nemar-dev, the same rule production has? Owner runs the put. | Yes (Recommended) / No, dev only, leave it | none | 2026-12-14 | closed | yes, owner runs the put on nemar-dev (owner, 2026-12-07T10:10-08:00) |
| Q13 | - | Owner canaries: run O3 (session-policy canary, dev bucket, runbook .context/sts-policy-canary-runbook.md) and O5 (real dev upload canary with a >1 GiB file) now that the epic is on dev? | Run both this week (Recommended) / O5 only / Later | none | 2026-12-14 | answered | both this week (owner, 2026-12-07T10:10-08:00) |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
