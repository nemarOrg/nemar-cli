# Queue and collisions

Slots, not waves: a step starts when its dependencies are `done` and a fitting slot is free.
`claude-worker` (max 2) takes S1R, S1, S1E, S4, S8, L1a, L2, S2C, S9, S10, S3, S5, S6, S7 and S11; `claude-opus` (max 1) takes S2, L1 and L2.
The board's Steps order is the priority order: S1R first (it guards the dashboard's 20% against the next deploy), then S1, S1E, S4 and S8; S2 waits for S4.

## Collisions inside this plan

Every "after" rule is a `Depends` on the board.

| Pair | Shared | Rule |
| --- | --- | --- |
| S1E, S1R | `backend/wrangler-sccn.toml` (S1E adds two `analytics_engine_datasets` tables; S1R edits only the `[observability]` block) | may run together; the second to merge merges `origin/dev` in and reruns its gates |
| S1, S1E | `backend/src/index.ts`, `backend/test/access-log.test.ts` neighbors | S1E after S1 |
| S1E, S2C, S5 | `backend/src/routes/data.ts` `fileOrIndexHandler` (S1E only the annex failure branches; S2C and S5 the manifest read) | S2C after S2 and L1a, on `dev`; S5 after S2C (or S2C dropped) and the epic merges `origin/dev` before S5 starts |
| S2C, S5 | `backend/src/services/manifest-source.ts`, `ManifestReadSource` | S5 after S2C; L1 writes the layer order into S5 |
| S2C, S9 | `backend/src/routes/data.ts` `fileOrIndexHandler` (S2C the manifest read; S9 the annex failure log line) | may run together; whichever merges second merges `origin/dev` first and reruns its gates |
| S3, S5 | `backend/src/services/manifest-source.ts`, the new index module | S5 after S3 |
| S4, S2 | S4's measurements feed the design | S2 after S4 |
| S2, L1a | the ADR and card S2C | L1a reads #2664's head; S2C after S2 merges |
| S2, L1 | the ADR and the S3, S5 and O4 cards | L1 after S2 and O7 |

## Collisions with the quick-wins loop (`quick-wins-2026-12`, read only)

Its board: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/board.md`.
Checked on 2026-12-02 against its cards and its open pull requests #2630, #2628, #2610 and #2631: they overlap this plan only in `test/unit-pure-timings.json` (#2630, #2610, #2631) and the ADR index `.context/decisions/README.md` (#2631, ADR 0149); both rules are below.

| Their step | Shared | Rule |
| --- | --- | --- |
| D9c, D9b | `backend/src/middleware/rateLimit.ts` | this plan never edits it (S1's Scope excludes it); a needed change becomes a patch note for their manager |
| E9 | `backend/src/services/manifest.ts` | S3 and S5 never edit it; if a phase needs it, it waits for E9 `done`, and the epic merges `origin/dev` first |
| D22b | `backend/src/services/manifest-coverage.ts`, `page-bundle.ts` | no overlap expected; a worker that needs either stops |
| B11, B12 | files across the whole tree (Biome safe fixes; test type fixes) | this plan dispatches nothing while either is `active` or `review` (runbook, cross-loop check); after either merges, open PRs of this plan merge `origin/dev` and rerun gates |
| any new unit-pure test file, in either loop | `test/unit-pure-timings.json` | on a conflict keep both entries in sorted order |
| X1 (#2631, ADR 0149), draft #1641 (ADR number not yet taken) | the next ADR number and `.context/decisions/README.md` | S2 takes the next number above the highest on `origin/dev` and in open pull requests when it opens its PR (0150 on 2026-12-02), and rechecks before its final push; `test/adr-index.unit.test.ts` enforces agreement |

Two steps not listed here that turn out to share a file: the second to merge takes `origin/dev` in and reruns its gates; the manager logs the pair so the lead adds it here at the next checkpoint.
