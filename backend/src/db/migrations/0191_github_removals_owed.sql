-- GitHub removals that are still owed after a collaborator's access ended (#2196).
--
-- Removing a collaborator, revoking an account and deleting one end the NEMAR-side grant first
-- (the dataset_collaborators row and the upload permission) and then ask GitHub to remove the
-- collaborator and to cancel any invitation. The row that knew the repository and the invitation
-- is gone by then, so a GitHub call that failed, was not reached, or belonged to a request that
-- died would leave an open invitation nobody knows about. One row here is written for each
-- repository before any GitHub request, and is closed as its GitHub work completes. Whatever is
-- not closed is owed, and is finished by doing the work (services/github-removals-owed.ts),
-- never by an attestation.
--
-- dataset_id            the dataset id as people write it (nm000000).
-- repo                  the repository name inside the datasets organization.
-- user_id               plain integer, deliberately no foreign key: the record outlives the
--                       account row's content (a tombstone masks it).
-- github_login          the profile's handle when the grant ended, or the login GitHub last
--                       showed. Used to remove the collaborator only when no GitHub id is recorded.
-- github_user_id        GitHub's numeric id for the grant, when one was recorded. With one, the
--                       account is found by it and never by the login.
-- github_invitation_id  the invitation GitHub last showed for the grant, when one was recorded.
--                       RETENTION of the three: kept only while the work is owed. The statement
--                       that closes a record, whatever closes it, nulls all three, so a closed
--                       record names a repository and an internal account id and nobody on GitHub.
-- work                  collaborator        remove the collaborator, nothing else (an accepted
--                                           grant, or a repository the account owns);
--                       invitation_by_id    remove the collaborator and delete the recorded
--                                           invitation;
--                       invitation_by_list  remove the collaborator, list the invitations and
--                                           delete the person's (a grant never checked);
--                       resolve             read the collaborators and the invitations to the
--                                           last page, find the person and remove what is found.
-- source                the path that ended the grant.
-- reason                why the last pass left it owed; NULL means no pass finished (the request
--                       that wrote it did not reach it).
--                       unavailable  GitHub did not answer, refused, or a read was not complete;
--                       budget       the pass's GitHub budget or deadline ran out first;
--                       failed       the record names no repository a request can be built for.
--                                    Terminal: such a record is closed at once and keeps the reason.
-- attempts              passes that asked GitHub about this record.
-- last_attempt_at       the last pass that looked at it, whether or not it reached GitHub, so the
--                       oldest-first selection moves on.
-- needs_person_at       set when the work has been tried for long enough (see the service) that
--                       repeating it is not expected to finish it. The record stays open and
--                       listed, no later pass picks it up, and the login is nulled when an id
--                       remains to finish the work by.
-- done_at / done_by_kind  when and how the record closed:
--                       request          the request that ended the grant did the work;
--                       owed_work        a later run of the owed work did;
--                       superseded       the person holds a grant on the repository again, or
--                                        the account stands approved again: nothing is owed, and
--                                        GitHub was not asked;
--                       repository_gone  GitHub answers 404 for the repository itself;
--                       unusable         the terminal `failed` above.
--                       attested         an owner stated that a person did the work by hand, for
--                                        a record marked `needs_person_at` only. Nothing was
--                                        verified on GitHub; the audit row names the owner.
--
-- At most ONE open record per account and repository (the partial unique index): a later removal
-- rewrites the open record to what it now needs, and never adds a second.
--
-- A new table: no backfill, no trigger.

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
  reason TEXT CHECK (reason IS NULL OR reason IN ('unavailable', 'budget', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_attempt_at TEXT,
  needs_person_at TEXT,
  done_at TEXT,
  done_by_kind TEXT CHECK (
    done_by_kind IS NULL
    OR done_by_kind IN (
      'request', 'owed_work', 'superseded', 'repository_gone', 'unusable', 'attested'
    )
  ),
  CHECK ((done_at IS NULL) = (done_by_kind IS NULL)),
  -- A closed record names nobody on GitHub.
  CHECK (
    done_at IS NULL
    OR (github_login IS NULL AND github_user_id IS NULL AND github_invitation_id IS NULL)
  )
);

CREATE UNIQUE INDEX idx_github_removals_owed_open
  ON github_removals_owed(user_id, repo) WHERE done_at IS NULL;
