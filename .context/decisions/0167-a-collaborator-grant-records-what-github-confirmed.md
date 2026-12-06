# ADR 0167: A collaborator grant records what GitHub confirmed

**Status:** proposed
**Date:** 2026-12-06
**Owner:** Seyed Yahya Shirazi

## Context

A dataset owner grants a collaborator through `POST /datasets/:id/invite` or by approving an access request.
Both asked GitHub to add the person to the repository, discarded the answer, and wrote a `dataset_collaborators` row.
A refused request (an unknown login, a rate limit, a server error) was therefore recorded as a grant, and any existing row answered 409 "already has access" forever, although GitHub expires an invitation after 7 days and deletes one that is declined (#2196).
One collaborator was left with records on 322 datasets and no way for the owner to invite them again.

The row is not only a note about GitHub.
It is the NEMAR-side grant: the private listing, manifests and the upload permission read it.

## Decision

A collaborator record is the dataset owner's decision and the NEMAR-side grant; its `github_*` columns say what GitHub confirmed and when.
A grant is never recorded on GitHub's acceptance of a request alone, and a read of GitHub that did not complete writes nothing.

- **Four states, stored per grant:** `accepted` (a direct collaborator), `pending` (an open invitation), `expired` (an invitation GitHub marks expired), `absent` (neither).
  NULL means never checked.
  "GitHub could not be read" is not a state: the column's CHECK refuses it and no code path maps it to `absent`.
- **Read, act, read back.**
  The one function both routes call (`ensureCollaboratorGrant`, `backend/src/services/collaborator-grants.ts`) reads the repository's direct collaborators and invitations, each to its last page.
  It sends nothing when GitHub already shows a collaborator who can push or an open invitation, deletes an expired invitation, sends one PUT, and reads again.
  That second read is the verdict: an open invitation or a collaborator who can push is recorded, whatever the PUT answered, and anything else records nothing new.
  A direct collaborator whose role is below write is not the grant: the PUT raises the role (GitHub mails nobody for an existing collaborator) and the read-back decides.
- **A read is complete or it is unavailable.**
  A non-2xx answer (401, 403 and 404 included), a network error, a timeout, a body that does not parse, an entry without the fields a match needs (an invitation whose `expired` is not a boolean or whose `created_at` is not a time), a later page that fails, or a list longer than 5 pages makes the whole read unavailable.
  The one entry passed over is an invitation whose invitee is null, which is a deleted GitHub account.
  The call then answers 503 `github_unavailable`, writes nothing, and leaves an existing row untouched.
  A 401 is answered once with a freshly minted token before it counts.
  One deadline of 12 seconds bounds the whole GitHub conversation of a call: four steps of at most 2.5 seconds each, and below the 15 seconds the website's invite form waits.
- **The record is one batch.**
  The row (`INSERT OR IGNORE`, so a renewal keeps `granted_at` and `granted_by`), its stamp, the upload permission and the resolution of a pending access request are written together or not at all.
  The batch runs only inside an owner's or an admin's invite or approve call.
  An approval's batch is conditional on its access request still being pending, so a request denied while GitHub was being asked is never recorded as a grant.
- **A row that exists is kept.**
  When GitHub shows no grant after the attempt, the row stays, because it is the owner's decision, and is stamped with what was seen.
  A stamped `absent` or `expired` row still carries its NEMAR-side access; reconciling that is a separate decision.
- **The account is followed by its numeric id.**
  The id GitHub showed at the first confirmed read is stored.
  From then on the grant is matched by id only, so a renamed account is found under its new login and invited there.
  When the recorded id is nowhere on the repository and the profile's handle names no account or another account, the call answers 409 and sends nothing.
- **One exception to the read-back:** GitHub's 422 "Cannot assign ... permission of" for an organization owner is recorded as `accepted`, because such a person's access never appears among direct collaborators.

This refines ADR 0002 (access control rides on GitHub collaboration, not a NEMAR permission layer) and supersedes nothing.

## Consequences

- An owner can renew a dead invitation by inviting again, and is told which of the outcomes happened; every sentence is declared once in `shared/contract/account-copy.ts`.
- A refusal's body carries the sentence in `error` and `message` and the word in `code`, because a released CLI prints `error`.
- An invite costs 2 GitHub requests when nothing is sent, 5 for a first invitation and 6 for a renewal, against 1 before.
- A call that dies between GitHub's answer and the database write leaves an invitation with no record, which is the safe direction; the next call finds it and records it.
  The same path adopts an invitation someone made by hand on GitHub, since the owner is granting that person in that call.
- Two calls at once for one person can both send a PUT, so GitHub may mail the invitee twice; one row and one permission result. There is no lock.
- Listing and deleting invitations needs the installation's repository Administration permission.
  A 403 on the list is a distinct, logged failure (`invitations_list_forbidden`) that records nothing.
- A repository with more than 500 direct collaborators or more than 500 invitations cannot be invited to: the call answers 503 with `collaborator_list_too_long` until entries are removed on GitHub.
- An approval that loses a race with a denial records nothing and withdraws the invitation its own PUT created (a best-effort delete, logged); an invitation that was already there before the call is left alone.
  Residual: if the delete fails, or the person accepted the invitation (or had their role raised) before the approval came to record, they hold push on GitHub with no NEMAR record. That is logged at error level with the dataset and the login for an admin to act on; nothing repairs it automatically.
- A kept row whose collaborator is on the repository without push is not stamped: none of the four states describes it.

Residuals, none of them closed by this decision:

- **The installation permission is unconfirmed.**
  Whether the datasets installation may list and delete repository invitations is settled by the first staging run, not by anything measured here.
- **A grant without a recorded id trusts the profile's handle.**
  That is every first invitation, every renewal of a row from before the migration, and every organization owner's row (their access never shows an id).
  A handle that a stranger registered before such a call is invited as if it were the person.
- **A person who moves to a new GitHub account on purpose is refused.**
  Their grants answer `github_handle_changed` until the owner removes the collaborator and invites again.
  The sentence shown advises correcting the handle in Settings, which does not clear the refusal.
- **The repository reconcile invites by handle only where no account is recorded.**
  `reconcileCollaborators` (through `services/repo-spec.ts`) matches a writer whose row records an account id by that id and only by it:
  found under any login it is kept, and found nowhere it is sent nothing, so a handle this route refused is no longer invited at the next reconcile (#2928).
  A row with no recorded id is still invited by the handle on the profile, as before; that is the residual above, unchanged.
  The reconcile stamps `accepted` for the writers its own collaborator list showed, and no other state, because it reads no invitations.
- **The columns are refreshed by reads, never by writes.**
  A daily production job (`runCollaboratorReconcile`, `backend/src/services/collaborator-reconcile.ts`), the collaborator listing and an administrator's reconcile re-read GitHub and stamp what a complete read shows.
  None of them sends, renews or deletes an invitation or removes anyone; the one exception is the administrator's route with `apply` and `reinvite`, which runs `ensureCollaboratorGrant`.
  A repository that cannot be read is stamped nothing and is retried every night.
  An organization owner, who is in neither list, is recognized from the organization's owners; when those cannot be read, a row with no recorded id is left as it is.
  A direct collaborator without push is stamped `accepted` by these readers, since GitHub does show them on the repository; the label then reads as access while the person cannot push, until the repository reconcile or a renewed invite raises the role.

## Alternatives considered

- **Trust the PUT's status (record on 201 or 204, refuse otherwise):** closes the refused-request hole but not a request GitHub accepts and keeps nothing of, and it makes the unmeasured answer to a PUT over an open or expired invitation load-bearing.
- **Hold the NEMAR-side grant until the invitation is accepted:** closer to "access means GitHub access", but it changes when a collaborator can list, read manifests and upload, and it needs a job that watches for acceptance. Left as the owner's separate question.
- **Delete a row whose invitation is gone:** it would let a failed renewal or a GitHub outage remove an owner's decision and the upload permission with it.
- **A lock per dataset and invitee:** prevents the double mail of two simultaneous calls at the price of a lease table for a double click.

## Receipts

- #2196; epic #2910; #2928 (the reconcile residual).
- `backend/src/db/migrations/0189_collaborator_github_state.sql`, `shared/contract/collaborators.ts`, `backend/test/collaborator-invite-route.test.ts`.
- GitHub REST: repository collaborators and repository invitations.
