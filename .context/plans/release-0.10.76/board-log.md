# 0.10.76 (epic #3153): log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-14T18:56-08:00 | Plan approved as written; defaults (Parity, Slots, Budget, merge authority) as 0.10.75 | owner |  |
| 2026-12-14T18:56-08:00 | Q1 EEGDash (a) now, (b) later, never (c); close #3083-#3086 with pointers | owner |  |
| 2026-12-14T18:56-08:00 | Q2 upstream_source derived from SourceDatasets at publish request; close #3091 -> N1 | owner |  |
| 2026-12-14T18:56-08:00 | Q3 figshare: pagination to 100 members + DataCite rightsList fallback (recognized license only); ADR 0139 amendment, license-lineage/9 | owner |  |
| 2026-12-14T18:56-08:00 | Q4 M4b: acknowledge only on exact attested key-set match; re-pull carries unchanged keys only | owner |  |
| 2026-12-14T18:56-08:00 | Q5 #2292 silent-conversion bound 24 h; Q6/Q7 C2 ruleset move (owner, post-release), P1 recipe+registry together, P2 drop after parity read | owner |  |
| 2026-12-14T18:56-08:00 | Q8 R1 no tag before first publication + reconcile route; #3013 closes as not applicable | owner |  |
| 2026-12-14T19:17-08:00 | Q4 covers re-pulls: B3b acknowledges a re-pull screen whose unread keys are all in the import's attested set (lead reading of owner intent) | lead |  |
| 2026-12-14T19:24-08:00 | H7 finding: Worker runtime advisories (MCP SDK 2.0.0 high, hono CORS high, zod4 < 4.6.6) get card H8 in 0.10.76; #1316 stays moved (zod 3 path authenticated only) | lead |  |
| 2026-12-14T19:27-08:00 | Moves to 0.10.79 (0.10.77/0.10.78 skipped); EEGDash issue A in 0.10.79, B unmilestoned; K11 lineage budget 60->200 accepted (needed for 100 members); K10 job on the held-import invocation; K8 asks a rule for old stamps | lead |  |
| 2026-12-14T19:35-08:00 | G4: re-pull CLI failures were the aws-chunked stand-in bug fixed by #2410 (CI evidence, last 2026-11-26); no budgets added; row closes fixed (#2410); G4 fixes the zarr clock | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-14T18:56-08:00 | Board created; epic #3153, branch feature/epic-0.10.76 at f527279; M4b filed #3152; 8 issues milestoned |
