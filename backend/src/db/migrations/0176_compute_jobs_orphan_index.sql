-- A partial index of the rows that record an orphaned platform job (#2131).
--
-- Two statements read exactly those rows with a plain `orphan_tapis_uuid IS NOT NULL`: the orphan leg of
-- the tenant guard (`TENANT_COUNTS_SQL` and the hold guard in `services/compute-tenant.ts`, asked on every
-- hold and again on a refused one) and the orphan sweep (`ORPHAN_ROWS_SQL` in `services/compute-advance.ts`,
-- every tick, in rotation by `examined_at`, then `created_at`). No index served either, so each read was a
-- scan of `compute_jobs`, a table whose rows are never deleted (retention only marks `records_deleted_at`).
-- Measured in #2131 on 100,001 rows: about 10 ms per guard evaluation on Miniflare D1, 5.9 ms on bun:sqlite.
--
-- The index's WHERE is the statements' own predicate, so the planner uses it for both; its columns are the
-- sweep's ORDER BY, so the sweep reads the rotation from the index without a sort, and the guard counts
-- from the index alone. Few rows ever carry an orphan, so the index is small. Neither statement's result
-- changes. IF NOT EXISTS so a replay is harmless; an index changes no row and fires no trigger.

CREATE INDEX IF NOT EXISTS compute_jobs_orphan ON compute_jobs (examined_at, created_at)
  WHERE orphan_tapis_uuid IS NOT NULL;
