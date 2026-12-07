-- A collaborator grant records what GitHub confirmed (#2196).
--
-- A dataset_collaborators row is the dataset owner's decision and the NEMAR-side grant (private
-- listing, manifests, the upload permission). These six columns say what GitHub showed for the
-- repository invitation behind it the last time it was read, and nothing else writes them:
--
--   github_state         accepted (a direct collaborator), pending (an open invitation), expired
--                        (an invitation GitHub marks expired), absent (neither). NULL is "never
--                        checked", which is every row from before this migration. "GitHub could
--                        not be read" is not a state and is never stored.
--   github_checked_at    when that read completed, as datetime('now') writes it.
--   github_invitation_id the invitation GitHub showed, when the state is pending or expired.
--   github_invited_at    that invitation's creation time, in SQLite's format.
--   github_user_id       GitHub's numeric id of the account the grant was confirmed for; a login
--                        can be renamed or taken by someone else, an id cannot.
--   github_login         the login GitHub showed for that id at the last read.
--
-- Additive: no existing row changes and no table is rebuilt. The index serves a sweep that reads
-- the rows checked longest ago.
ALTER TABLE dataset_collaborators ADD COLUMN github_state TEXT
  CHECK (github_state IS NULL OR github_state IN ('accepted','pending','expired','absent'));
ALTER TABLE dataset_collaborators ADD COLUMN github_checked_at TEXT;
ALTER TABLE dataset_collaborators ADD COLUMN github_invitation_id INTEGER;
ALTER TABLE dataset_collaborators ADD COLUMN github_invited_at TEXT;
ALTER TABLE dataset_collaborators ADD COLUMN github_user_id INTEGER;
ALTER TABLE dataset_collaborators ADD COLUMN github_login TEXT;
CREATE INDEX idx_dataset_collaborators_github_checked ON dataset_collaborators(github_checked_at);
