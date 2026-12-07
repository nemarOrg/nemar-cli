# ADR 0170: An existing account is recovered by proving the iD it lists

**Status:** accepted
**Date:** 2026-12-06
**Accepted:** 2026-12-07
**Owner:** Seyed Yahya Shirazi

Issue #2691, part of #833, epic #2910.
The owner answered the design questions on 2026-12-06 and accepted this ADR on 2026-12-07.
Amends the ADR "One person, one account" (0043) and the ADR "An owner may attest an ORCID iD on an account, marked verified with no sign-in record behind it" (0106); supersedes neither.

## Context

ORCID is the only way to sign in to the website (email-code sign-in was closed in production by an owner ruling of 2026-11-09), and the CLI signs in through the same browser flow (the ADR "CLI sign-in is the device authorization grant").
An account whose `users.orcid` lists an iD with no ORCID sign-in record (`oauth_identities`) behind it was a dead end: the callback found no sign-in record, offered a sign-up, and the sign-up refused because the iD (or the typed address) already belonged to that account, with a sentence that sent the person back to sign in.
Such accounts come from an iD typed at an old CLI sign-up, one filled by DOI enrichment, an owner's attestation, or the flag an unlink used to leave behind.
Under "One person, one account" a second account is never the answer, and under the attestation ADR an attested iD was promised to complete on the person's next ORCID link, which a plain sign-in never reached.

## Decision

An existing account is recovered by the proven iD plus a second proof, on a ladder:

1. A machine that still holds a working key for the account runs `nemar auth profile orcid link` (the ADR "Identity self-service reaches the CLI").
2. An iD the account lists and nobody proved: the ORCID sign-in proves the iD, and a code mailed to the account's address on record proves the inbox (`POST /auth/orcid/claim/request` and `POST /auth/orcid/claim/verify`, behind the website's claim page).
3. An iD an owner attested on the account (the newest attestation audit row names this same iD, and the flag is set): the ORCID sign-in alone completes it, with no code.
4. Otherwise support: an owner attests the iD after confirming the person by other means, and the person's next ORCID sign-in takes rung 3.

The account is selected by the proven iD alone, never by anything a request sends: no route selects an account from a typed address or names one in a body.
What is not proof: a listed iD on its own, an attestation on its own, a typed address.
An account that lists no iD has no self-service route; finalize still refuses its address with `email_in_use` and names rungs 1 and 4.
Only `person` accounts of role member or admin are claimed; two live accounts listing one iD, a revoked account, a `service` or `test` account, an owner account, an account flagged `identity_conflict`, and an account that already has an ORCID sign-in record for another iD are refused with a sentence that names the next step.

A completed claim adds the sign-in record, marks the iD proven, marks the inbox proven and moves a `pending` account to `verified` in the same statement (allowed by the ADR "A pending account cannot hold a verified email"), and signs the browser in; the account id, its status, its upload grant and its datasets are unchanged.
Every write of the redemption, and of the attested rung, is conditional on the account being live, not revoked, still listing the iD, still at the address the code went to, still without a sign-in record, and still a claimable kind and role with no identity conflict, so a change between the code and its use writes nothing.
The claim mail is production-only, fenced outside production to synthetic addresses (echoed, never sent), and limited to 1 a minute and 5 an hour per account behind the strict per-IP auth bucket; a guess is taken from the code before it is compared, and an account with 15 wrong guesses in 24 hours, counted across all its codes (so asking for a new code does not reset the count), is locked out of claims for the rest of that window.
Open claims are purged in the batch of the admin revocation and of the tombstone cascade; a key revocation and a role demotion are not callers, because a claim is not minted from a key.

The amendments: under "One person, one account" a listed iD no longer dead-ends at a refusal, it is the way back into the one account; under the attestation ADR the promise that a later ORCID sign-in only adds the sign-in record now holds for a plain sign-in, not only for an explicit link.

## Consequences

- The loop of #2691 ends for every shape of account with an iD; the shape with no iD ends at a sentence naming a working key or support, which is the owner's choice over self-service by inbox (that would reopen email-code sign-in once per account).
- A person who controls both the iD and the account's inbox gets the account; one who controls only one of them does not. An attacker who proves iD Y never reaches an account listing iD X.
- An owner's attestation becomes a sign-in grant: whoever proves the attested iD at ORCID sign-in is signed in to the account, with no code and no email.
  The admin edit route's note and `nemar admin users edit --help` say so; owners attest only after confirming the person, as the attestation ADR already asks.
- The effect is retroactive: every attestation already recorded grants that sign-in from the release that carries this decision, though the owner who wrote it was told only that it marked the iD verified.
  Before that release the owner reviews the existing ones (a live account with `orcid_verified = 1`, no ORCID sign-in record, and a newest attestation row that names its current iD), and clears or corrects any that was not confirmed for the person.
  The read, which prints account ids and the attesting owner's id, never an address or an iD:

  ```sql
  SELECT u.id, u.role, u.status, u.account_kind, u.identity_conflict,
         (SELECT a.user_id FROM audit_log a
           WHERE a.resource_type = 'user' AND a.resource_id = CAST(u.id AS TEXT)
             AND a.action = 'admin_user_edited'
             AND json_extract(CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END,
                              '$.orcid_attested') = 1
           ORDER BY a.id DESC LIMIT 1) AS attested_by
    FROM users u
   WHERE u.deleted_at IS NULL
     AND u.orcid_verified = 1
     AND NOT EXISTS (SELECT 1 FROM oauth_identities oi
                      WHERE oi.user_id = u.id AND oi.provider = 'orcid')
     AND u.orcid = (SELECT json_extract(a.details, '$.orcid_attested_value') FROM audit_log a
                     WHERE a.resource_type = 'user' AND a.resource_id = CAST(u.id AS TEXT)
                       AND a.action = 'admin_user_edited'
                       AND json_extract(CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END,
                                        '$.orcid_attested') = 1
                     ORDER BY a.id DESC LIMIT 1);
  ```
- An account flagged `identity_conflict` (the duplicate that lost an identifier to another live account under "One person, one account") is never claimed; it goes to support.
- Guesses at a code are capped beyond the per-code five: an account with 15 wrong guesses in a day, in total across all its codes, is sent and redeems no more codes until the day passes, and is pointed at support; a new code asked for before one runs out does not reset the count.
- The website must ship the claim page (`/auth/orcid/claim`) before the release that carries this, because the callback redirects to it.
- A new mail kind exists, sent to one account the person's own sign-in selected, never by a predicate.

## Alternatives considered

- **Sign in on the listed iD alone:** a DOI-enrichment iD was never proven by anyone, so the listing is not evidence the account is the person's; declined.
- **Self-service by inbox code for an account with no iD:** reopens the retired email-code sign-in; declined by the owner (support plus attestation).
- **Select the account by the address typed at the sign-up form:** a typed address selects an account, which is the takeover the finalize refusal exists to prevent; declined.
- **Merge into a new account:** violates "One person, one account" and moves datasets and grants by hand; declined.

## Receipts

- Issue #2691, the owner's answers of 2026-12-06 in epic #2910.
- `backend/src/services/account-claim.ts`, `backend/src/routes/auth-orcid.ts` (the callback and the two claim routes), migration `0193_account_claims.sql`, `shared/contract/account-claim.ts`.
- `backend/test/orcid-account-claim.test.ts`, `backend/test/account-claims-migration.test.ts`, `backend/test/account-claim-callers.test.ts`.
