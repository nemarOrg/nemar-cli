-- Dev Database Seed
-- Idempotent: safe to run multiple times (uses INSERT OR IGNORE)
-- Run with: bunx cfman wrangler --account sccn d1 execute nemar-db-dev --remote --env dev -c backend/wrangler-sccn.toml --file scripts/seed-dev-db.sql

-- Test users. None has a password: NEMAR has no password sign-in (ADR 0097), so
-- these rows carry none and sign in by API key or, on the web, by email code.
--
-- `service_access` is explicit on every 'approved' row and only on those, to
-- hold ADR 0040's invariant: status = 'approved' <=> service_access = 1.
-- Migration 0075 established it over the catalog and the approve/revoke routes
-- maintain it, but a seed INSERT bypasses both -- an approved row seeded with
-- the column's 0 default would be exactly the #1249 shape the ADR exists to
-- remove, and 'test-user' would 403 on the E2E upload to nm099999.
-- 'test-verified' is the base-tier fixture: verified, no grant, so it can
-- authenticate and be refused by the upload gate rather than by the
-- middleware. It deliberately holds no token row. Its account_kind is 'test'
-- (set further down), which the device flow refuses, so a key for it is minted
-- by an owner with `nemar admin users keys create`; the first-key-from-'verified'
-- path of the device flow itself is covered by backend/test/device-auth-routes
-- .test.ts, not by this fixture.
--
-- INSERT OR IGNORE means a re-run is a no-op for rows that already exist, so
-- adding the column here does NOT backfill an existing dev row: migration
-- 0075 rule (a) is what grants service_access to the approved rows already in
-- the database. This is for a database seeded fresh AFTER 0075 ran, where
-- nothing else would.
-- GitHub logins (#1057). No fixture may name a login a stranger holds or could
-- register: the collaborator reconcile adds a row's github_username to dataset
-- repositories, so a registrable placeholder is an invitation waiting for
-- whoever claims it. Each fixture therefore holds one of three things:
--   * a login NEMAR controls ('nemarAdmin', on test-user only; see below);
--   * a login GitHub can never issue: a trailing hyphen ('test-owner-'), which
--     GitHub refuses for every account, so the collaborator calls for it 404;
--   * NULL (test-web, whose website settings form refuses a trailing hyphen).
-- backend/test/seed-github-logins.test.ts runs this whole file and fails on
-- any other value.
INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at, service_access)
VALUES ('test-owner', 'testOwner@nemar.org', 'test-owner-', 'approved', 'owner', 1, datetime('now'), NULL, 1);

INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at, service_access)
VALUES ('test-admin', 'testAdmin@nemar.org', 'test-admin-', 'approved', 'admin', 1, datetime('now'), NULL, 1);

-- test-user holds 'nemarAdmin', NEMAR's own GitHub account: it is the account
-- of the PAT the E2E upload uses, so its login is controlled, and it is a
-- member of the nemarDatasets organization with the all_repo_admin role, so
-- adding it as a collaborator grants access directly and sends no invitation.
-- Revoking or deleting test-user on dev may remove direct grants the reconcile
-- added for it; that is harmless only while nemarAdmin keeps its org role.
--
-- test-user MUST stay role 'member' and account_kind 'test'. nemarAdmin holds
-- repository admin through the org role, and REVIEW_EXEMPT_SQL in
-- backend/src/services/pr-review-exemption.ts matches github_username for an
-- approved owner or admin of kind person or service; promoting this row would
-- make nemarAdmin-authored pull requests eligible for the review override on
-- dev. The guard test asserts both columns.
INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at, service_access)
VALUES ('test-user', 'test-user@nemar.test', 'nemarAdmin', 'approved', 'member', 1, datetime('now'), NULL, 1);

-- Shared web-QA account (#1008): a normal member used to exercise upload and
-- other researcher flows on test.nemar.org. It is on the non-production
-- email-code allowlist and gets dev_code echoed, so anyone on the team can
-- sign in without an inbox. Distinct from 'test-user' on purpose:
-- test/api.test.ts authenticates with test-user@nemar.test and must not change.
INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at, service_access)
VALUES ('test-web', 'test@nemar.org', NULL, 'approved', 'member', 1, datetime('now'), NULL, 1);

INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at)
VALUES ('test-pending', 'test-pending@nemar.test', 'test-pending-', 'pending', 'member', 0, NULL, NULL);

INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at)
VALUES ('test-verified', 'test-verified@nemar.test', 'test-verified-', 'verified', 'member', 1, NULL, NULL);

INSERT OR IGNORE INTO users (username, email, github_username, status, role, email_verified, approved_at, revoked_at)
VALUES ('test-revoked', 'test-revoked@nemar.test', 'test-revoked-', 'revoked', 'member', 1, NULL, datetime('now'));

-- Repair for a database seeded before #1057 (INSERT OR IGNORE never updates an
-- existing row). Dev D1 holds real users, so each UPDATE is keyed on the exact
-- old (username, github_username) pair of one fixture and touches nothing else:
-- no LIKE, no generic predicate. A re-run matches no row, and a fixture whose
-- handle someone changed is left alone. The test-user UPDATE is skipped, not
-- failed, when any row already holds nemarAdmin (the handle is unique, COLLATE
-- NOCASE); the fallback after it then sets test-user's handle to NULL, so the
-- stranger's 'test-user-gh' never survives a run.
-- backend/test/seed-github-logins.test.ts runs this block.
-- GITHUB-HANDLE-SEED:BEGIN
UPDATE users SET github_username = 'nemarAdmin', updated_at = datetime('now')
 WHERE username = 'test-user' AND github_username = 'test-user-gh'
   AND NOT EXISTS (SELECT 1 FROM users WHERE github_username = 'nemarAdmin' COLLATE NOCASE);
UPDATE users SET github_username = NULL, updated_at = datetime('now')
 WHERE username = 'test-user' AND github_username = 'test-user-gh';
UPDATE users SET github_username = 'test-owner-', updated_at = datetime('now')
 WHERE username = 'test-owner' AND github_username = 'test-owner-gh';
UPDATE users SET github_username = 'test-admin-', updated_at = datetime('now')
 WHERE username = 'test-admin' AND github_username = 'test-admin-gh';
UPDATE users SET github_username = 'test-pending-', updated_at = datetime('now')
 WHERE username = 'test-pending' AND github_username = 'test-pending-gh';
UPDATE users SET github_username = 'test-verified-', updated_at = datetime('now')
 WHERE username = 'test-verified' AND github_username = 'test-verified-gh';
UPDATE users SET github_username = 'test-revoked-', updated_at = datetime('now')
 WHERE username = 'test-revoked' AND github_username = 'test-revoked-gh';
UPDATE users SET github_username = NULL, updated_at = datetime('now')
 WHERE username = 'test-web' AND github_username = 'test-web-gh';
-- GITHUB-HANDLE-SEED:END

-- API tokens (SHA-256 hashes of TEST_ADMIN_API_KEY, TEST_OWNER_API_KEY, and
-- TEST_USER_API_KEY from test/.env.test)
INSERT OR IGNORE INTO tokens (user_id, api_key_hash, api_key_prefix)
SELECT id, '95cd31011dac1cddee0bfdd6e2f01d231b6885908194b4c94c6657396e0c038e', 'nemar_test_9f57c' FROM users WHERE username = 'test-admin';

-- test-owner's token (epic #1272 phase 4, #1284): the owner-role sibling of
-- test-admin's, needed so test/admin-owner-key-mint-flow.test.ts's owner-path
-- cases stop skipping. Same columns and conventions as the test-admin row.
INSERT OR IGNORE INTO tokens (user_id, api_key_hash, api_key_prefix)
SELECT id, 'fba69d2c7b8fe60b2c8379ef6226da23dae488905c1414078b96a63aad1f7839', 'nemar_test_53576' FROM users WHERE username = 'test-owner';

INSERT OR IGNORE INTO tokens (user_id, api_key_hash, api_key_prefix)
SELECT id, '7cd087c94ae729fafa05243282163c993306b173cfd88b83b32dd92c27ce14f9', 'nemar_test_aeef8' FROM users WHERE username = 'test-user';

-- Test dataset nm099999
INSERT OR IGNORE INTO datasets (dataset_id, name, description, owner_user_id, status, github_repo, visibility, is_sandbox)
SELECT 'nm099999', 'E2E Test Dataset', 'Persistent test dataset for E2E testing',
       id, 'active', 'nemarDatasets/nm099999', 'private', 0
FROM users WHERE username = 'test-admin';

-- S3 permissions for test users on nm099999
INSERT OR IGNORE INTO user_s3_permissions (user_id, s3_prefix, permission, granted_by)
SELECT id, 'nm099999', 'read_write', id FROM users WHERE username = 'test-admin';

INSERT OR IGNORE INTO user_s3_permissions (user_id, s3_prefix, permission, granted_by)
SELECT id, 'nm099999', 'read_write', id FROM users WHERE username = 'test-user';

-- Collaborator access for test-user on nm099999.
-- The upload/download-credentials endpoints authorize a non-owner/non-admin by
-- requiring BOTH a dataset_collaborators row AND a user_s3_permissions row, so
-- the user_s3_permissions grant above is not sufficient on its own. Without
-- this row the iam-removal collaborator tests 403 (test/iam-removal.test.ts).
INSERT OR IGNORE INTO dataset_collaborators (dataset_id, user_id, granted_by, access_type)
SELECT d.id, u.id, owner.id, 'invited'
FROM datasets d
JOIN users u ON u.username = 'test-user'
JOIN users owner ON owner.username = 'test-admin'
WHERE d.dataset_id = 'nm099999';

-- Service access (ADR 0010 / #1013): grant the upload-capable test users
-- service access + sandbox completion so E2E upload flows keep working after the
-- upload gate lands. Idempotent UPDATE so re-running fixes pre-existing rows
-- (INSERT OR IGNORE above never updates an existing row). test-web (the shared
-- base-access QA account) is intentionally left WITHOUT service access so it
-- exercises the base tier.
UPDATE users
   SET service_access = 1,
       service_access_granted_at = COALESCE(service_access_granted_at, datetime('now')),
       sandbox_completed = 1,
       sandbox_completed_at = COALESCE(sandbox_completed_at, datetime('now'))
 WHERE username IN ('test-owner', 'test-admin', 'test-user');

-- Account kinds (epic #1272 phase 4, #1284; ADR 0048; migration 0082's data
-- half repeated here for a database seeded fresh AFTER that migration ran,
-- same reasoning as the service_access UPDATE above). test-owner and
-- test-admin are operational fixtures with no ORCID and never will be;
-- test-user/test-pending/test-verified/test-revoked are a human's secondary
-- persona. test-web stays 'person' (the default): it is the shared web-QA
-- account (#1008) that has to reach the ORCID authorize page and the
-- Settings key form like a real person.
--
-- Marker comments below (#1284 review) let
-- backend/test/seed-dev-db-account-kind.test.ts slice out exactly these two
-- statements with readFileSync and run them for real, rather than
-- retyping them (.rules/testing.md).
-- ACCOUNT-KIND-SEED:BEGIN
UPDATE users
   SET account_kind = 'service'
 WHERE username IN ('test-owner', 'test-admin') AND account_kind = 'person';

UPDATE users
   SET account_kind = 'test'
 WHERE username IN ('test-user', 'test-pending', 'test-verified', 'test-revoked')
   AND account_kind = 'person';
-- ACCOUNT-KIND-SEED:END

-- Verification: confirm seed data exists (check counts manually if unexpected)
SELECT 'users' AS tbl, COUNT(*) AS n FROM users WHERE username LIKE 'test-%';
SELECT username, github_username FROM users
 WHERE username IN ('test-owner', 'test-admin', 'test-user', 'test-web', 'test-pending', 'test-verified', 'test-revoked');
SELECT 'tokens' AS tbl, COUNT(*) AS n FROM tokens WHERE api_key_prefix LIKE 'nemar_test_%';
SELECT 'datasets' AS tbl, COUNT(*) AS n FROM datasets WHERE dataset_id = 'nm099999';
SELECT 'permissions' AS tbl, COUNT(*) AS n FROM user_s3_permissions WHERE s3_prefix = 'nm099999';
SELECT 'collaborators' AS tbl, COUNT(*) AS n FROM dataset_collaborators dc JOIN datasets d ON dc.dataset_id = d.id WHERE d.dataset_id = 'nm099999';
