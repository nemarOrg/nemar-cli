-- One published measurement per dataset, keyed by dataset_id.
CREATE TABLE dataset_availability_published (
  dataset_id TEXT PRIMARY KEY REFERENCES datasets(dataset_id) ON DELETE CASCADE,
  keys_present INTEGER NOT NULL,
  keys_total INTEGER NOT NULL,
  measured_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('import_check', 'content_recovery')),
  version TEXT,
  updated_at TEXT NOT NULL,
  CHECK (keys_total >= 0 AND keys_present BETWEEN 0 AND keys_total)
);
