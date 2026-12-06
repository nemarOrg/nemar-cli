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
--              RETENTION: an IAM user name embeds the account's username, which a deleted account
--              no longer has anywhere else. The name is kept only while the cleanup is open. A
--              resolve of a record written by a delete, or of one whose account has since been
--              deleted, replaces it with the fixed text 'removed' in the same statement.
-- source       the path that deferred it: an administrator's revoke or the owner-only delete.
-- reason       failed        an access key could not be deleted or the keys could not be listed
--                            (a key may still be live);
--              partial       every key was deleted and a later step failed;
--              not_attempted the key id was missing or could not be decrypted, or no encryption
--                            key was configured, so AWS was never called;
--              threw         the cleanup itself threw before reporting any step.
-- detail       which steps failed, cut to 300 characters: for each, the step, the access key ID it
--              was about (the identifier an operator needs) and either IAM's error code or the
--              fixed words "unreadable response" or "request failed". Never the body of a
--              response, the text of a thrown error, a secret key or a decrypted value.
-- resolved_at / resolved_by  an owner's recorded statement that the cleanup was done by hand, set
--              together or not at all. Nothing verifies it against AWS.
--
-- At most ONE open record per account and IAM user (the partial unique index): two revokes racing,
-- or a revoke after a delete whose tombstone failed, leave one. Writers insert only when no open
-- record exists and read the id back. Resolved records are outside the index, so any number of them
-- may carry the placeholder name.
--
-- A new table: no backfill, no trigger. The second index serves the open-records listing, oldest first.

CREATE TABLE iam_cleanup_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  iam_username TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('revoke', 'delete')),
  reason TEXT NOT NULL CHECK (reason IN ('failed', 'partial', 'not_attempted', 'threw')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by INTEGER,
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);

CREATE UNIQUE INDEX idx_iam_cleanup_pending_one_open
  ON iam_cleanup_pending (user_id, iam_username) WHERE resolved_at IS NULL;

CREATE INDEX idx_iam_cleanup_pending_open ON iam_cleanup_pending (resolved_at, created_at);
