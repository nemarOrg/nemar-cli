-- GitHub removals that are still owed after a collaborator's access ended (#2196).
--
-- Removing a collaborator, revoking an account and deleting one end the NEMAR-side grant first
-- (the dataset_collaborators row and the upload permission) and then ask GitHub to remove the
-- collaborator and to cancel any invitation. The row that knew the repository and the invitation
-- is gone by then, so a GitHub call that failed, was not reached, or belonged to a request that
-- died would leave an open invitation nobody knows about. One row here is written for each
-- repository in the SAME batch as the deletes, before any GitHub request, and is marked done as
-- its GitHub work completes. Whatever is not done is owed, and is finished by doing the work
-- (services/github-removals-owed.ts), never by an attestation.
--
-- dataset_id            the dataset id as people write it (nm000000), for the listing.
-- repo                  the repository name inside the datasets organization.
-- user_id               plain integer, deliberately no foreign key: the record outlives the
--                       account row's content (a tombstone masks it).
-- github_login          the login to remove the collaborator under: the profile's handle when the
--                       grant ended, or the login GitHub last showed. RETENTION: kept only while
--                       the work is owed; the statement that marks the record done nulls it.
-- github_user_id        GitHub's numeric id for the grant, when one was recorded. A renamed
--                       account is found by it.
-- github_invitation_id  the invitation GitHub last showed for the grant, when one was recorded.
-- work                  collaborator        remove the collaborator, nothing else (an accepted
--                                           grant, or a repository the account owns);
--                       invitation_by_id    remove the collaborator and delete the recorded
--                                           invitation;
--                       invitation_by_list  remove the collaborator, list the invitations and
--                                           delete the person's (a grant never checked);
--                       resolve             read the collaborators and the invitations to the
--                                           last page, find the person by id (or by login without
--                                           one) and remove what is found.
-- source                the path that ended the grant.
-- reason                why the last attempt left it owed; NULL means no attempt finished (the
--                       request that wrote it did not reach it).
--                       unavailable  GitHub did not answer, refused, or a list was not complete;
--                       budget       the request's GitHub budget or deadline ran out first;
--                       failed       the record names no repository a request can be built for;
--                       unproven     the collaborator could not be removed under the known login
--                                    and the grant has a GitHub id: only a read by id settles it.
-- attempts / last_attempt_at  attempts that reached GitHub, and the last one's time.
-- done_at / done_by_kind      when the work completed, and whether the request that ended the
--                             grant did it or a later run of the owed work.
--
-- A new table: no backfill, no trigger. The index serves the open-records reads.

CREATE TABLE github_removals_owed (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset_id TEXT,
  repo TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  github_login TEXT,
  github_user_id INTEGER,
  github_invitation_id INTEGER,
  work TEXT NOT NULL
    CHECK (work IN ('collaborator', 'invitation_by_id', 'invitation_by_list', 'resolve')),
  source TEXT NOT NULL CHECK (source IN ('owner_removal', 'revoke', 'delete')),
  reason TEXT CHECK (reason IS NULL OR reason IN ('unavailable', 'budget', 'failed', 'unproven')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_attempt_at TEXT,
  done_at TEXT,
  done_by_kind TEXT CHECK (done_by_kind IS NULL OR done_by_kind IN ('request', 'owed_work')),
  CHECK ((done_at IS NULL) = (done_by_kind IS NULL))
);

CREATE INDEX idx_github_removals_owed_open
  ON github_removals_owed(user_id, repo) WHERE done_at IS NULL;
