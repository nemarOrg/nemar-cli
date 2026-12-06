-- An OpenNeuro mirror passes the import tree gate after content recovery (ADR 0164, #2868).
--
-- content_recovery_reports: the recorded fact that content recovery was attempted for a mirror
-- and reported what it cannot get. One row per dataset, replaced by each APPLIED run of
-- `nemar admin rework annex content-recovery <id> --apply` (a read-only run records nothing: its
-- probe cannot tell a refusal from a failed read). The counts are that run's; the digest is the
-- SHA-256 of the sorted set of keys it reported unrecoverable. The import tree gate, the
-- import-state callback and the approval let a mirror with missing keys through only when the
-- keys the bucket cannot back are exactly that set (`recoveryCovers`,
-- shared/content-recovery-report.ts), in a tree of exactly the keys the run measured
-- (`tree_keys`, `tree_digest`: the digest of every annexed key the tree named), so a report of an
-- earlier snapshot never covers a later import. A row is an administrator's recorded statement,
-- audited (`content_recovery_reported`), not proof that the run happened. The CHECKs hold the
-- counts non-negative and each digest to 64 lower-case hex digits.
--
-- import_jobs.data_keys_missing / data_missing_digest / data_tree_digest: the availability
-- finalize recorded with its tree check (ADR 0156). `data_verified_keys` is how many annexed keys
-- it proved present; `data_keys_missing` is how many the tree names that the bucket cannot back,
-- `data_missing_digest` is of their set and `data_tree_digest` of the whole tree's key set. NULL
-- on all three is a full check (nothing missing), which is also every check
-- recorded before this migration. A dataset's availability is
-- data_verified_keys / (data_verified_keys + data_keys_missing); 0 present is "no data available
-- from the source".
--
-- Plain job columns: no default, no backfill, no trigger. A fresh attempt clears the three job columns
-- with the rest of the data check (`ATTEMPT_START_SET_SQL`); a recovery report is about the
-- source, not an attempt, and stays until the next applied run replaces it.

CREATE TABLE content_recovery_reports (
  dataset_id TEXT PRIMARY KEY,
  reported_at TEXT NOT NULL DEFAULT (datetime('now')),
  reported_by INTEGER,
  missing INTEGER NOT NULL CHECK (missing >= 0),
  recovered INTEGER NOT NULL CHECK (recovered >= 0),
  unrecoverable INTEGER NOT NULL CHECK (unrecoverable >= 0),
  failed INTEGER NOT NULL CHECK (failed >= 0),
  unrecoverable_bytes INTEGER NOT NULL CHECK (unrecoverable_bytes >= 0),
  unrecoverable_digest TEXT NOT NULL
    CHECK (length(unrecoverable_digest) = 64 AND unrecoverable_digest NOT GLOB '*[^0-9a-f]*'),
  tree_keys INTEGER NOT NULL CHECK (tree_keys >= 0),
  tree_digest TEXT NOT NULL
    CHECK (length(tree_digest) = 64 AND tree_digest NOT GLOB '*[^0-9a-f]*')
);

ALTER TABLE import_jobs ADD COLUMN data_keys_missing INTEGER;
ALTER TABLE import_jobs ADD COLUMN data_missing_digest TEXT;
ALTER TABLE import_jobs ADD COLUMN data_tree_digest TEXT;
