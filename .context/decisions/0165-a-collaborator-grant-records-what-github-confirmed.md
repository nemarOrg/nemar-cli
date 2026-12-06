# ADR 0165: A collaborator grant records what GitHub confirmed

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
  It sends nothing when GitHub already shows access or an open invitation, deletes an expired invitation, sends one PUT, and reads again.
  That second read is the verdict: `pending` or `accepted` is recorded, whatever the PUT answered, and anything else records nothing new.
- **A read is complete or it is unavailable.**
  A non-2xx answer (403 and 404 included), a network error, a timeout, a body that does not parse, a later page that fails, or a list longer than 5 pages makes the whole read unavailable.
  The call then answers 503 `github_unavailable`, writes nothing, and leaves an existing row untouched.
  One deadline of 20 seconds bounds the whole GitHub conversation of a call.
- **The record is one batch.**
  The row (`INSERT OR IGNORE`, so a renewal keeps `granted_at` and `granted_by`), its stamp, the upload permission and the resolution of a pending access request are written together or not at all.
  The batch runs only inside an owner's or an admin's invite or approve call.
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
- An invite costs 2 GitHub requests when nothing is sent, 5 for a first invitation and 6 for a renewal, against 1 before.
- A call that dies between GitHub's answer and the database write leaves an invitation with no record, which is the safe direction; the next call finds it and records it.
  The same path adopts an invitation someone made by hand on GitHub, since the owner is granting that person in that call.
- Two calls at once for one person can both send a PUT, so GitHub may mail the invitee twice; one row and one permission result. There is no lock.
- Listing and deleting invitations needs the installation's repository Administration permission.
  A 403 on the list is a distinct, logged failure (`invitations_list_forbidden`) that records nothing.
- **Residual:** a first invitation has no recorded id and trusts the GitHub handle on the invitee's profile.
  A handle that a stranger registered before the first invitation is invited as if it were the person.
- The columns go stale between calls; nothing in this decision refreshes them, and the ledger reconcile (`reconcileCollaborators`) still adds every recorded writer who is not a direct collaborator without stamping anything.

## Alternatives considered

- **Trust the PUT's status (record on 201 or 204, refuse otherwise):** closes the refused-request hole but not a request GitHub accepts and keeps nothing of, and it makes the unmeasured answer to a PUT over an open or expired invitation load-bearing.
- **Hold the NEMAR-side grant until the invitation is accepted:** closer to "access means GitHub access", but it changes when a collaborator can list, read manifests and upload, and it needs a job that watches for acceptance. Left as the owner's separate question.
- **Delete a row whose invitation is gone:** it would let a failed renewal or a GitHub outage remove an owner's decision and the upload permission with it.
- **A lock per dataset and invitee:** prevents the double mail of two simultaneous calls at the price of a lease table for a double click.

## Receipts

- #2196; epic #2910.
- `backend/src/db/migrations/0187_collaborator_github_state.sql`, `shared/contract/collaborators.ts`, `backend/test/collaborator-invite-route.test.ts`.
- GitHub REST: repository collaborators and repository invitations.
