-- The promotion of a dataset from prepublish/<id>/ to <id>/ (ADR 0194, #3322), one row a dataset.
-- `datasets.storage_location` says THAT one is running; this says what it needs to go on and what is
-- left to do afterwards.
--
-- `run_id` ties a continuation to the promotion it was issued for. `stopped_*` is what the last attempt
-- stopped at, NULL while nothing is wrong; the object's key is kept here and nowhere a public log reads.
-- `multipart` is the one unfinished multipart copy (its upload id and the parts done), because the
-- Worker may not list the parts of an upload.
-- `finished_at` starts the 14 days after which the staged copy may be deleted. `late_checked_at` is when
-- the source was looked at once more, after every upload session from before had ended, and
-- `late_cursor` how far that look got.
CREATE TABLE dataset_promotions (
  dataset_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  stopped_at TEXT,
  stopped_phase TEXT,
  stopped_key TEXT,
  stopped_reason TEXT,
  multipart TEXT,
  late_cursor TEXT,
  late_checked_at TEXT
);

CREATE INDEX idx_dataset_promotions_late ON dataset_promotions(finished_at)
  WHERE late_checked_at IS NULL;
