-- Time to publish and fleet availability (epic #2713, issue #2717).
--
-- Four tables, each written by the one job that knows its facts, and read by
-- `services/publish-metrics.ts`, the admin route, the public stats route and the weekly report.
--
-- openneuro_snapshot_times: when OpenNeuro made a snapshot, and when NEMAR first saw it.
--   * Written by discovery on every scan, for every in-scope dataset whether or not it is
--     dispatched (no `import_jobs` row exists at dispatch, so the time cannot live there).
--     Discovery never moves `first_seen_at`: the first scan that saw a tag is the only one that
--     can say when NEMAR saw it.
--   * `tag` is OpenNeuro's snapshot tag as upstream wrote it, the same string
--     `dataset_versions.source_version` records (migration 0104), so a mirror's first version
--     joins to the snapshot it came from.
--   * `created_at`: OpenNeuro's `created` for the snapshot, ISO 8601, or NULL when upstream gave
--     none, or when the backfill examined the dataset and could not find the tag (a deleted or
--     missing dataset, a tag no longer listed). NULL is unknown, never "now" and never zero.
--   * `first_seen_at`: ISO 8601, when a discovery scan first returned this tag. NULL on a row the
--     metrics service backfilled for an older mirror through the snapshot reader: no scan saw it,
--     so its clock starts at `created_at` alone.
--
-- openneuro_discovery_scans: one row per discovery scan whose snapshot times were written. A
-- snapshot first seen later than it was created started its clock late only if a recorded scan in
-- between did not return it (it was out of scope then); with no recorded scan in between, the scans
-- were failing or not running, and the clock starts at `created`. `in_scope` is how many datasets
-- the scan returned.
--
-- openneuro_snapshot_backfill_attempts: when the metrics service last asked OpenNeuro about an
-- older mirror's tag and got no answer, so the next run asks the least recently tried first and a
-- block of failing ids cannot hold every run's slots.
--
-- dataset_availability: the summary of a dataset's latest `.nemar/availability-report.json`,
-- written by the availability report whenever it commits the JSON, so fleet figures are a query
-- and not a read of hundreds of repositories. It does not replace `datasets.data_complete`.
--   * `complete` is 0 or 1; `pct_bytes` is bytes present over bytes declared, NULL when nothing
--     was declared or no manifest could be read (unknown, never 0).
--   * `generated_at` is the report's own timestamp, so a reader can say how old a figure is.
--
-- Neither table has a foreign key: a dataset row deleted by a sandbox cleanup must not be refused
-- because a summary exists, and every reader joins to `datasets`, so an orphan row is never read.
-- IF NOT EXISTS so a replay is harmless.

CREATE TABLE IF NOT EXISTS openneuro_snapshot_times (
  source_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at TEXT,
  first_seen_at TEXT,
  PRIMARY KEY (source_id, tag)
);

CREATE TABLE IF NOT EXISTS openneuro_discovery_scans (
  scanned_at TEXT NOT NULL PRIMARY KEY,
  in_scope INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS openneuro_snapshot_backfill_attempts (
  source_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  PRIMARY KEY (source_id, tag)
);

CREATE TABLE IF NOT EXISTS dataset_availability (
  dataset_id TEXT NOT NULL PRIMARY KEY,
  version TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  pct_bytes REAL,
  files_present INTEGER NOT NULL,
  files_declared INTEGER NOT NULL,
  generated_at TEXT NOT NULL
);
