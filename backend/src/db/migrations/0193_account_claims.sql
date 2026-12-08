-- Account claims: recovering an existing account by the ORCID iD it lists (#2691, part of #833;
-- the ADR "An existing account is recovered by proving the iD it lists").
--
-- A person who signs in with ORCID as an iD that one live account lists in `users.orcid`, with no
-- ORCID sign-in record (`oauth_identities`) behind it, proves the account's inbox with a code
-- mailed to the account's address on record (services/account-claim.ts). One row per code issued.
--
-- user_id     the account being claimed. ON DELETE CASCADE for a hard delete; a soft delete
--             (tombstone) and a revocation delete the rows themselves, in their cascade batch
--             (ACCOUNT_CLAIMS_PURGE_SQL), because neither deletes the `users` row.
-- orcid       the iD the person proved at ORCID's sign-in, which the account listed when the code
--             was issued. Redeeming the code requires the account to list it still.
-- email       the address the code was mailed to (the account's own). Redeeming the code requires
--             the account's address to equal it still, compared without regard to case.
-- code_hash   HMAC-SHA256 of the code keyed with ENCRYPTION_KEY (services/auth-code.ts), never
--             the code.
-- attempts    wrong guesses; a claim with 5 or more is never redeemed.
-- created_at  SQLite's format; the per-account limits (1 a minute, 5 an hour) count rows by it.
-- expires_at  written by SQL as datetime('now', '+10 minutes'), so it compares with
--             datetime('now') in the same format.
-- used_at     set once, by the conditional UPDATE that redeems the code.
--
-- Additive: a new table and its index. `users` is not altered.

CREATE TABLE account_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  orcid TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX idx_account_claims_user_created ON account_claims(user_id, created_at);
