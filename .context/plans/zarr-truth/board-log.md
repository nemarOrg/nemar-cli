# G8 wave 1: Zarr conversion truth (0.10.75): log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T16:01-08:00 | D1: board Parity worker-hard = Opus high and claude-worker Max = 2, per the owner's program routing of 2026-12-03 and this manager's two slots | owner |  |
| 2026-12-03T16:01-08:00 | D2: #2192 stays in wave 1; the finite check changes output only where today's store root is not valid JSON, no store that converts today changes a byte (C1 acceptance pins byte identity for finite values) | manager |  |
| 2026-12-03T16:01-08:00 | D3: C1 carries #1833 and #2192 together (same file, one writer, one review cycle), two atomic commits | manager |  |
| 2026-12-03T16:01-08:00 | D4: #1379 design is the advisor ruling: owner-signed deploy/vX.Y.Z tags, allowed-signers anchor outside the clone, fail closed (exit 77) on a missing anchor, keep converting on a re-verified checkout when a newer tag is rejected | advisor |  |
| 2026-12-03T16:01-08:00 | D5: pre-screen of 2026-12-03 found all ten code issues open on origin/dev 1ccc01e8; nothing closed as already fixed | manager |  |

## Log

| Time | Event |
|---|---|
