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
| 2026-12-03T16:03-08:00 | D6: lead ruling 16:10: Q1 to Q3 change how a production host deploys, so no default at deadline; the lead asks the owner. Q4 may take its default at 2026-12-05 16:00 | lead |  |
| 2026-12-03T16:03-08:00 | D7: ADR 0154 assigned to A1; the ADR index is a shared append-only hot file (one row per new ADR, no token) | lead |  |
| 2026-12-03T16:05-08:00 | D8: Q1 (#1803) design: the push webhook stamps the existing zarr_requeue_at lever when isZarrTriggerPath matches on main; a read-only find_source_drift.py lists drift (recording_changed, metadata_only, source_unreachable, unchecked) for the owner's one-time requeue; no hallu-zarr.sh change, so Q1 no longer waits on A1 | manager |  |
| 2026-12-03T16:12-08:00 | D9: C3 amended per advisor ruling: remove-all guard counts at the index level (dry merge_index), shared raw-store helper, publish-retry abandon, node refusal still guarded, deterministic forced per error, three more tests | advisor |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T16:02-08:00 | 16:06 epic #2754 and branch created; advisor ruled on #1379; A1 (Opus high) and C1 (Opus medium) dispatched |
| 2026-12-03T16:03-08:00 | 16:12 lead: ADR 0154 to A1 (forwarded); R1, R2, R3 D1 part, R3 host, R4, R5 go to the owner via the program board; B3 waits on R1 |
| 2026-12-03T16:07-08:00 | 16:35 cards B1, Q1, C3 written; advisor check of C3 started (rule 19) |
| 2026-12-03T16:07-08:00 | 16:07 correction: the previous line's time is 16:07, not 16:35 |
| 2026-12-03T16:08-08:00 | 16:15 pre-screen #2292: zarr_queue.reconcile never requeues a failed or data_failed row except on a dataset version change or an explicit request, so a failure stays after the code that caused it is fixed (P6); outline step Q2 |
| 2026-12-03T16:08-08:00 | 16:15 #1122: nemarDatasets/.github#103 merged 2026-09-29 (done); zarr-python-test is a required check on neither dev nor main (GitHub setting, owner); the rest are host steps (R5) |
| 2026-12-03T16:12-08:00 | 16:20 C3 advisor ruling in and applied to the card; new outline C5 for the --clean index gap the advisor found (tracked on the board, not a new issue, per the follow-up budget) |
