-- A deferred Identity and Access Management (IAM) cleanup is a record, never a status (#1267).
--
-- Accounts provisioned under the old per-user IAM scheme carry `users.aws_iam_username`, and
-- revoking or deleting one has to delete that IAM user and its access keys in AWS. When that
-- cleanup fails, the account is revoked (or tombstoned) all the same, and its IAM columns are
-- nulled, so the row no longer says which IAM user still exists. One row here says it.
--
-- The earlier code tried to say it with a second revoked status, one that the CHECK on
-- `users.status` (migration 0026) has never allowed, and with an insert into a table that no
-- migration created; both failed. `revoked` stays the only revoked status, the CHECK is not
-- touched and `users` is not rebuilt.
--
-- user_id      plain integer, deliberately no foreign key: the record must outlive anything that
--              happens to the account row (a tombstone keeps the row, but nothing here depends on it).
-- iam_username the IAM user that still needs cleanup, copied from the row before it is nulled.
-- source       the path that deferred it: an administrator's revoke or the owner-only delete.
-- reason       failed        an access key could not be deleted (a key may still be live);
--              partial       every key was deleted and a later step failed;
--              not_attempted the key id was missing or could not be decrypted, or no encryption
--                            key was configured, so AWS was never called;
--              threw         the cleanup itself threw before reporting any step.
-- detail       the joined error text, cut to 300 characters. It may name access key IDs (the
--              identifiers an operator needs); it never holds a secret key or a decrypted value.
-- resolved_at / resolved_by  an owner's recorded statement that the cleanup was done by hand.
--              Nothing verifies it against AWS.
--
-- A new table: no backfill, no trigger. The index serves the open-records listing, oldest first.

CREATE TABLE iam_cleanup_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  iam_username TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('revoke', 'delete')),
  reason TEXT NOT NULL CHECK (reason IN ('failed', 'partial', 'not_attempted', 'threw')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by INTEGER
);

CREATE INDEX idx_iam_cleanup_pending_open ON iam_cleanup_pending (resolved_at, created_at);
