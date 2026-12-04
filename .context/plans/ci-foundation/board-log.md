# G1 CI and test foundation: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T15:57-08:00 | Parity: worker-hard Opus high, worker Opus medium, worker-light Haiku max, never Sonnet | owner | owner rule of 2026-12-02, program board |
| 2026-12-03T15:57-08:00 | Lead granted G1 the test.yml token exclusively until the G1a epic-to-dev PR merges; unit-pure-timings.json is shared append-only | lead |  |
| 2026-12-03T15:57-08:00 | Dev D1 read: only test-user (id 3) holds test-user-gh; no row holds nemarAdmin, so the #1057 seed points test-user at nemarAdmin, seeding path only | lead |  |
| 2026-12-03T15:57-08:00 | One epic per milestone: #2755 G1a first; G1b and G1c epics open after G1a's guards are on dev | manager | brief: G1a merges to dev before any other new epic reaches the dev gate |
| 2026-12-03T15:57-08:00 | Unit-tier guards run in CI around the unit-pure shard command (loopback-only network namespace, then a read-only sentinel home config), A3 after A2 since both edit that step | manager | plan G1: loopback and home guards for the unit tier; one writer of the step |

## Log

| Time | Event |
|---|---|
| 2026-12-03T16:00-08:00 | dispatched ps-a, ps-b (W0), impl-a1 (A1), and the 2709 review panel |
| 2026-12-03T16:07-08:00 | W0 done: 18 issues closed with evidence, 7 moved out of 0.10.70 with re-measure comments, 7 prod reads sent to lead; 2709 r1 posted (changes requested) |
