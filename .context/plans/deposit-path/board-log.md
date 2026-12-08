# G4a deposit path: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-07T10:10-08:00 | Q12, Q13, Q5, Q6 answered in session 2026-12-07 | owner |  |
| 2026-12-07T13:32-08:00 | fold G4a and G5a into milestone 0.10.73 (next release); numbers 0.10.77/0.10.78 skipped and closed; #941 to 0.10.80; epic titles say 0.10.73 | owner |  |
| 2026-12-07T23:01-08:00 | No system notice about updating the CLI after 0.10.73 | owner |  |

## Log

| Time | Event |
|---|---|
| 2026-12-07T10:07-08:00 | reconcile: board never ticked; W1/W2/W4 steps merged via epic-dev into dev (#2956, #2971); S2/S3 held on O3; Q3 (a) came from an outdated list, re-ask after O3 |
| 2026-12-07T10:07-08:00 | #2957: prod bucket nemar has abort-incomplete-multipart-uploads (7 days); nemar-dev has no lifecycle config; owner put prepared |
| 2026-12-07T11:10-08:00 | tick: nemar-dev lifecycle rule still absent (Q12 open); no O3/O5 results yet; milestone unchanged |
| 2026-12-07T12:10-08:00 | tick 12:10: no change; nemar-dev rule absent; ADR 0165 canary table still unfilled (line 95); 0.10.77 open 2957,2911,941 |
| 2026-12-07T12:20-08:00 | nemar-dev lifecycle rule applied (owner asked in session) and read back; #2957 closed |
| 2026-12-07T13:09-08:00 | tick 13:09: no change; ADR 0165 canary table unfilled; 0.10.77 open 2911,941 |
| 2026-12-07T14:38-08:00 | tick 14:37: no owner event (ADR 0165 canary table still empty; Q14 open) |
| 2026-12-07T16:12-08:00 | Tick 16:12: no owner answers; ADR 0165 canary table still empty (O3 not run) |
