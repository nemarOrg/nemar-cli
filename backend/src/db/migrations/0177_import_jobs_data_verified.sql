-- The server releases a held OpenNeuro mirror import when its verdict arrives (ADR 0156, #2714).
--
-- Approval does not check data in S3: no publication step gates on it, and `s3_public_read` only
-- probes. What proves a mirror's data is finalize's size-checked tree check (every annexed key of
-- the committed tree has an object of its declared size in the bucket). Finalize now reports that
-- check through the import-state callback, and these three columns hold it:
--
--   data_verified_at      when the callback recorded the check (the Worker's clock)
--   data_verified_commit  the commit whose tree the check read (40 hex digits)
--   data_verified_keys    how many annexed keys it proved present
--
-- The release requires `data_verified_commit` to be the screened commit, or an ancestor of it
-- that only NEMAR's own metadata writes moved past (`import-release.ts`).
--
-- `attempt_started_at` is stamped by the `preparing` callback, which starts every import attempt.
-- It says which attempt a publication request belongs to (recovery's `awaiting_publication`), and,
-- because no row carries it before this migration, which jobs the approval's `data_unverified`
-- refusal applies to: a job whose attempt began before this migration keeps the manual approval
-- it has today.
--
-- Plain nullable columns: no default, no backfill, no trigger. A fresh attempt clears the three
-- data columns in the same statement that stamps the attempt.

ALTER TABLE import_jobs ADD COLUMN data_verified_at TEXT;
ALTER TABLE import_jobs ADD COLUMN data_verified_commit TEXT;
ALTER TABLE import_jobs ADD COLUMN data_verified_keys INTEGER;
ALTER TABLE import_jobs ADD COLUMN attempt_started_at TEXT;

-- The release tick's rotation (ADR 0156): when the tick last tried to release this request. A
-- request whose outcome cannot change soon goes to the back of the tick's window once tried, so it
-- never holds the window against the requests behind it. Not `updated_at`, which is the approval
-- lease's heartbeat. NULL is never tried, first in line.
ALTER TABLE publication_requests ADD COLUMN auto_release_tried_at TEXT;
