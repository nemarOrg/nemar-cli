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
| 2026-12-14T20:24-08:00 | OQ1: the automatic re-pull merge may proceed when the only screen gap is the exact attested unread FIF set (ADR 0111 decision 7 amended); planner carries ADR 0183 note and provenance key (card B3c) | owner |  |
| 2026-12-14T20:24-08:00 | OQ2: a corrected SourceDatasets replaces upstream_source automatically, even a different record; previous value kept in the attestation JSON | owner |  |
| 2026-12-14T20:24-08:00 | Q9 R1 may delete the private archive too; Q10 P1 engine move only | owner |  |
| 2026-12-14T20:41-08:00 | #3151 must be in effect with 0.10.76: R1's .github PR merges at REL right after the production deploy, not at POST; owner reconcile follows (O10) | owner |  |
| 2026-12-14T20:44-08:00 | Pack review dispositions applied (pack-dispositions.md): board timeboxes authoritative (K steps 3d); A1 after K6,C2,B3; N1 after K9; H5 after G3; B4 after B1,OS; P2 dispatch now, merge after OS | lead |  |
| 2026-12-14T20:44-08:00 | K11 lineage budget 200 -> 300 (per-member DataCite fallback counted: 203 first reads + 60); E1 withholds tree-derived fields on unchecked, update_readme reads the root only, early walk-bound, lead measures before merge | lead |  |
| 2026-12-14T20:44-08:00 | F1 adoption widened to origin records no nemar-s3 (no git-annex branch), manual initremote uuid= procedure in refusals; R1 absent D1 row keeps tagging on merge; B3c enforced by B3b (fif_attestation_carried) | lead |  |
| 2026-12-14T20:44-08:00 | No direct manager pushes: K3 and K11 ADR amendments go through one-reviewer docs PRs; contributor carries on new branches by an implementer, never pushes to forks | lead |  |
| 2026-12-14T20:47-08:00 | Lead and manager are one agent this session (owner asked this session to run the manager loop); judgment calls recorded with decide | owner |  |

## Log

| Time | Event |
|---|---|
| 2026-12-14T18:56-08:00 | Board created; epic #3153, branch feature/epic-0.10.76 at f527279; M4b filed #3152; 8 issues milestoned |
