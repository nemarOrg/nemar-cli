# Card A1b: the daily export skips the MeSH mirror's derived tables

Status: ready
Tier: worker
Timebox: S, half a day; escalate at 1 day or two failed approaches
Needs: none
Depends: A1 (done: nemar-cli #2761 merged into the epic; nemarOrg/nemar-db-backup#6 open)
Branch: in nemarOrg/nemar-db-backup, the existing branch of PR #6 (`feature/issue-1508-a1-backup-time-travel`); in nemar-cli, feature/issue-1508-a1b-backup-mesh-exclusion
Worktree: nemar-cli: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g2-a1b-mesh-exclusion; nemar-db-backup: the clone at /private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g2/A1/nemar-db-backup (fetch first; PR #6's branch)
Plan: program plan section 1, P1; epic #2757; cross-stream request from the lead (MeSH mirror epic, migration 0180, ADR 0155)

## Goal

The backup keeps the MeSH mirror's schema and skips its rows and its FTS5 shadow tables, so the mirror's migration cannot break the export or push `data.sql` toward GitHub's 100 MB file limit, and ADR 0004's amendment says so.

## Context

- The MeSH mirror epic (branch `feature/issue-2731-epic-mesh-mirror`, migration 0180, ADR 0155) adds derived tables (`mesh_*`, about 31,000 descriptors and 267,000 terms per generation, two during a swap) and an FTS5 table `mesh_label_fts` with shadow tables. Read its analysis and drafted filter: `git -C /Users/yahya/Documents/git/nemar/nemar-cli show origin/feature/issue-2731-epic-mesh-mirror:.context/plans/mesh-mirror/owner-items.md` (section Q1).
- Without the change: `mesh_label_fts` would be enumerated as a data table and `wrangler d1 export --table` refuses virtual tables (the run dies); its shadow tables' `CREATE` statements would be captured and the verify step's schema load would fail ("table already exists"); and the rows would add about 35 to 70 MB to `data.sql` (43.5 MB today).
- The mirror is rebuilt from NLM by `nemar admin mesh sync` or its daily cron, and a restored database with no mirror rows is treated as an empty mirror.
- Read in nemar-db-backup: `scripts/lib.sh` (`DATA_TABLE_FILTER`, `SCHEMA_OBJECT_FILTER`), `scripts/backup.sh`, `test/backup-retry.sh`, `README.md`.

## Scope

- nemar-db-backup, PR #6's branch: `scripts/lib.sh`, `test/backup-retry.sh` (or a new `test/backup-filter.sh` run by the same workflow), `README.md`. Open no new PR; push to #6's branch and update its body.
- nemar-cli (new PR into `feature/issue-2757-epic-reliability-floor`): `.context/decisions/0004-d1-backup-to-a-private-repo-hourly.md` only, one paragraph added to the 2026-12-03 amendment.

## Decided design

Settled:
- Use the drafted filters from the MeSH owner item verbatim (`DATA_TABLE_FILTER` adds `AND name NOT LIKE 'mesh\_%' ESCAPE '\'`; `SCHEMA_OBJECT_FILTER` excludes the five `mesh_label_fts_*` shadow tables), with a comment naming the mirror tables as derived and rebuilt by `nemar admin mesh sync` or the daily cron after a restore, and citing ADR 0155 by its title as written on that branch.
- The schema of every `mesh_*` table and of `mesh_label_fts` itself is still captured; only rows and shadow tables are skipped.
- The manifest records the skipped tables by name (`skipped_derived_tables`), so a restore reader knows they are empty on purpose.
- The ADR paragraph: derived tables (the MeSH mirror) are kept as schema and skipped as rows, because they are rebuilt from NLM; this shortens nothing that cannot be rebuilt.

The implementer may choose: whether the filter test lives in `backup-retry.sh` or a new script (if new, add it to `.github/workflows/test.yml` in that repo).

## Acceptance

- A test in nemar-db-backup runs `scripts/backup.sh` end to end against the stand-in `wrangler` with a fixture database that holds a `mesh_descriptors` row table and an FTS5 `mesh_label_fts`: the run succeeds, `data.sql` holds no `INSERT INTO "mesh_` line, `schema.sql` holds `CREATE TABLE ... mesh_descriptors` and `CREATE VIRTUAL TABLE ... mesh_label_fts` and none of the five shadow tables, the verify step passes, and `manifest.json` lists the skipped tables. Revert check: with the old filters, the same test fails (quote it).
- `bash -n`, `shellcheck` and every existing case of `test/backup-retry.sh` pass.
- nemar-cli: `bun test test/adr-index.unit.test.ts` passes.

## Gates

nemar-db-backup: `bash -n` and `shellcheck` on changed scripts, the tests above. nemar-cli: `bun run lint`, `bun test test/adr-index.unit.test.ts`.

## Stop conditions

- The drafted filter does not match the mirror's real table names on its branch (`git show origin/feature/issue-2731-epic-mesh-mirror:backend/src/db/migrations/` and the 0180 file): stop and report the names.
- Skipping a table would lose data that is not rebuilt from NLM: stop.

## Report

The nemar-db-backup head commit on #6 and the nemar-cli PR number and head; gates with quoted last lines; the revert check; deviations; questions.
