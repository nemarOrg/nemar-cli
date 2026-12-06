# G5a accounts and access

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
| Integration branch | feature/issue-2910-epic-g5a-accounts-access (the manager creates the epic for milestone 0.10.78 with /project:epic-dev) |
| Manager id | - |
| State | paused |
| Cadence | 30m with workers running, 60m waiting on people |
| Last tick | - |
| Next tick | - |
| Stop when | every step done, or all remaining work waits on the owner |
| Created | 2026-12-05T16:20-08:00 |

## Parity

| Tier | Claude | Codex | Copilot | Notes |
|---|---|---|---|---|
| simple | Haiku max | gpt-6-luna max | fastest coding model | brute-force, fully specified cards |
| implement | Opus medium | gpt-6.1-terra high | balanced coding model | straightforward cards from a detailed plan |
| hard | Opus high | gpt-6.2-sol high | strong reasoning model | protocol, concurrency, security, revocation, contract work |
| lead | Opus xhigh | gpt-6.2-sol xhigh | strongest model | manager, planning, design, first-level advice |
| frontier | Fable xhigh | gpt-6.2-astra xhigh | frontier model the owner names | only when the owner asks, or for a frontier trigger the plan lists |
| reviewer | Opus medium | gpt-6.2-sol medium | strong reasoning model | a different model family from the implementer when possible |

## Slots

| Slot | Platform | Tiers | Max | Can | Notes |
|---|---|---|---|---|---|
| claude-worker | Claude | simple, implement, hard | 3 | none | three implementer slots per manager (program plan, section 4); reviewers are not counted here |
| claude-opus | Claude | lead | 1 | none | advisor for C1, R1 and L1 before dispatch |
| codex | Codex | simple, implement, hard, lead | 0 | | owner opens this slot |

## Budget

| Item | Limit | Used | Resets | Notes |
|---|---|---|---|---|
| Agents today | 40 | 0 | daily | implementers, reviewers, advisors spawned; the plan approval covers this limit |
| Agents this wave | 15 | 0 | wave | items x (1 + review panel + 1 delta + fix rounds) + 1 advisor |
| Advisor consults | 3 | 0 | never | lead tier; one is reserved for L1 (who may sign in) |

## Waves

| Wave | Goal | Agents | State | Exit gate |
|---|---|---|---|---|
| W0 | pre-screen, sentences, the #1765 pin | 3 | planned | PS verdicts in; K1 merged; the lead has the six reads |
| W1 | grant after read-back, IAM record, no backfill mail | 3 | planned | C1, R1 and B1 merged into the epic branch |
| W2 | sweep, dataset commands, cancel on removal, recovery ladder | 4 | planned | C2, C3, C4 and L1 merged; Q4 to Q9 answered before L1 starts |
| W3 | admin commands, CLI recovery, the gate | 3 | planned | X1 and L2 merged; seam review converged; full CI green on the epic-to-dev PR |

## Steps

| ID | Title | Wave | Tier | Needs | Slot | State | Depends | PR | Review | Started | Timebox | Next |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PS | [Pre-screen and the lead's reads](cards/PS.md) | W0 | implement | none | claude-worker | todo | - | - | - | - | 2h | read-only; closes 1765 with read 1 |
| K1 | [Account sentences declared once](cards/K1.md) | W0 | implement | none | claude-worker | todo | - | - | - | - | 3h | holds the account-copy token; website transcription is the lead's |
| E1 | [Pin the 1765 sequence](cards/E1.md) | W0 | simple | none | claude-worker | todo | - | - | - | - | 2h | test only |
| C1 | [Grant after GitHub read-back](cards/C1.md) | W1 | hard | none | claude-worker | todo | K1 | - | - | - | 2d | advisor read first; needs read 6 from the lead |
| R1 | [IAM cleanup is a record](cards/R1.md) | W1 | hard | none | claude-worker | todo | - | - | - | - | 1d | Q10 default: a table |
| B1 | [Backfill sends no mail](cards/B1.md) | W1 | implement | none | claude-worker | owner | - | - | - | - | 4h | waits on Q11; holds the admin.ts token in W1 |
| C2 | [Reconcile sweep and admin route](cards/C2.md) | W2 | hard | none | claude-worker | todo | C1 | - | - | - | 2d | holds the index.ts token |
| C3 | [Dataset collaborator commands](cards/C3.md) | W2 | implement | none | claude-worker | todo | C1 | - | - | - | 6h | beside C2 |
| C4 | [Cancel an open invitation on removal](cards/C4.md) | W2 | hard | none | claude-worker | todo | C1, R1 | - | - | - | 1d | never beside R1 or L1 |
| L1 | [Account recovery ladder](cards/L1.md) | W2 | hard | none | claude-worker | owner | K1, R1, C4 | - | - | - | 2d | waits on Q4 to Q9; advisor consult before dispatch |
| L2 | [CLI recovery and device sign-in](cards/L2.md) | W3 | implement | none | claude-worker | todo | L1 | - | - | - | 5h | - |
| X1 | [Admin collaborations and IAM cleanup commands](cards/X1.md) | W3 | implement | none | claude-worker | todo | C2, R1, B1 | - | - | - | 6h | holds the admin.ts token in W3; writes the 2196 runbook |
| L4 | [Legacy import](cards/L4.md) | - | hard | none | claude-worker | outline | L1 | - | - | - | 1d | not dispatchable; Q12 |
| GATE | Epic-to-dev seam review | W3 | reviewer | none | - | todo | PS, K1, E1, C1, R1, B1, C2, C3, C4, L1, L2, X1 | - | - | - | 1d | plan section 7; renumber migrations; then report to the lead |

## Questions

| ID | Step | Question | Options | Default | Needed by | State | Answer |
|---|---|---|---|---|---|---|---|
| Q1 | C1 | Does the NEMAR-side grant stay active while the GitHub invitation is pending or expired, as today? | Yes, unchanged (Recommended) / Wait for acceptance | Yes, unchanged | 2026-12-08T17:00 | open | |
| Q2 | C2 | May the sweep re-invite or remove grants by itself? | No, read and record only (Recommended) / Re-invite expired / Remove absent | No, read and record only | 2026-12-08T17:00 | open | |
| Q3 | X1 | After release, will the owner run the prepared re-invite for the collaborator of 2196 (322 datasets, batches of 50)? Program Q10. | Yes, after the lead's read 3 (Recommended) / No, clear the records | Yes, after the lead's read 3 | 2026-12-12T17:00 | open | |
| Q4 | L1 | May a listed, unproven iD be completed by ORCID sign-in plus a code to the account's address on record? | Yes (Recommended) / No, support only | none: who may sign in is the owner's | 2026-12-09T17:00 | open | |
| Q5 | L1 | May an owner-attested iD complete on the ORCID sign-in alone, with no code? | Yes (Recommended) / Also require the code | none: who may sign in is the owner's | 2026-12-09T17:00 | open | |
| Q6 | L1 | An existing account with no iD: self-service by inbox code, or support plus attestation? | Support plus attestation (Recommended) / Self-service code | none: who may sign in is the owner's | 2026-12-09T17:00 | open | |
| Q7 | L1 | Approve the claim-code mail (production only, fenced elsewhere, 1 a minute and 5 an hour per account) and its wording? | Yes (Recommended) / No | none: mail to real people is the owner's | 2026-12-09T17:00 | open | |
| Q8 | L1 | Which accounts may be claimed? | Person accounts, role member or admin (Recommended) / Members only / Every role | none: access is the owner's | 2026-12-09T17:00 | open | |
| Q9 | C1 | Accept two ADRs as drafted in the PRs of C1 and L1 (grant records what GitHub confirmed; account recovery by the listed iD)? | Accept after reading (Recommended) / Change | none: an ADR is the owner's | 2026-12-10T17:00 | open | |
| Q10 | R1 | Record a deferred IAM cleanup in its own table and keep revoked the only revoked status? Program Q12, as a table. | Table (Recommended) / Column on users / Widen the CHECK | Table | 2026-12-08T17:00 | open | |
| Q11 | B1 | Remove all mail from backfill-usernames (the retry pass and the message per assigned row)? | Remove all (Recommended) / Keep as a named flag with its own dry run | none: mail to real people is the owner's | 2026-12-08T17:00 | open | |
| Q12 | L4 | Close 833 as superseded and take up an import only when the export exists, as a new issue? | Yes (Recommended) / Import now | Yes | 2026-12-12T17:00 | open | |

## Proposals

| ID | Time | Proposal | Why | State |
|---|---|---|---|---|

## Agents

| Agent | Role | Slot | Model | Step | Started | State |
|---|---|---|---|---|---|---|
