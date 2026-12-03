# OpenNeuro 24-hour publication: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T08:56-08:00 | Lead and manager are one Opus xhigh session; owner's instruction 2026-12-03 | owner |  |
| 2026-12-03T08:56-08:00 | Scope current 646 first; auto-acknowledge unread formats and images on mirrors; no pace cap; FIF, NIfTI, MEF3 readers in TypeScript with biosigio as oracle | owner |  |
| 2026-12-03T09:13-08:00 | Photographs and faces on mirrors stay excluded from automatic acknowledgment (inside the ADR 0086 amendment); FIF anonymized-birthday rule goes to the owner with R1's measurement | lead |  |
| 2026-12-03T09:22-08:00 | P1: HTTP 500 cause waived for resilience (5xx then request-in-force is success, 5xx logged); data gate only for attempts after 0177; publish.ts and the finalize env line added to P1 Scope | lead |  |
| 2026-12-03T09:47-08:00 | P4 deviations accepted: auto-import.ts and import-coverage-sweep.ts one-line wiring; backlog = snapshot before MIN(first_seen_at) | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T08:56-08:00 | pack review dispatched: executability (Opus medium), design (Opus xhigh) |
| 2026-12-03T09:03-08:00 | executability review: 29 findings fixed in the pack |
| 2026-12-03T09:06-08:00 | held-import release: all 8 published (on009147 by the lead with a recorded acknowledgment); findings folded into P1, P3 and new card S1 |
| 2026-12-03T09:13-08:00 | design review: 22 findings accepted; P1-P4 designs rewritten, readers updated |
| 2026-12-03T09:14-08:00 | tick 1: dispatched P1, P4, R1 |
| 2026-12-03T09:22-08:00 | impl-P1 stopped on two stop conditions; card amended; continued |
| 2026-12-03T09:47-08:00 | P4 PR 2722 verified (typecheck, 42 acceptance tests on head); r1 panel started; R2 dispatched |
