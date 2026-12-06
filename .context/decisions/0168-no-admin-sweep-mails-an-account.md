# ADR 0168: No admin sweep mails an account

**Status:** accepted
**Date:** 2026-12-06
**Accepted:** 2026-12-06
**Owner:** Seyed Yahya Shirazi

Issue #2315, epic #2910.
Decided by the owner on 2026-12-06.
Partially supersedes one consequence of the ADR "Upload access is requested once, by the person who wants it" (0042): the bullet "The backfill mails, so it is dry-run by default and never automatic".
The rest of that ADR stands.

## Context

`nemar admin users backfill-usernames` (`POST /admin/users/backfill-usernames`) gives username-less accounts a username derived from their own name.
As built under the ADR "Upload access is requested once, by the person who wants it", an `--apply` run also mailed a verification code in two places:
a retry pass mailed every live web account that had a username, an unverified address and no live code,
and the assignment pass mailed one code to each row it had just named.
A verification code lives 10 minutes (`backend/src/services/auth-code.ts`), so a code that arrives unasked is almost always expired before the person is ready to use it.
The same 10 minutes defeated the retry pass's "no live code" clause: an hour later every earlier recipient matched again, and each `--apply` mailed the same people again (a production dry run counted 25 of them).
The dev D1 shares its `users` table with roughly 609 real addresses behind a live mail key (AGENTS.md, "Dev D1 shares production users and the GitHub org"), so a statement that selects users by a generic predicate and mails them is a hazard wherever it runs.

## Decision

`nemar admin users backfill-usernames` writes usernames and sends no mail, with or without `--apply`: there is no retry pass and no message per assigned row.
More generally, no admin sweep selects accounts by a predicate and mails them; a verification code is sent only when the person asks for one.

## Consequences

- The command stays dry-run by default and is never run automatically, because it still writes `users.username`; that part of the earlier consequence is unchanged.
- A person with an unverified address asks for a code when they can use it.
  A web account does so from the nemar.org dashboard, which calls `POST /auth/email/verify/request` (web session; rate limits and the non-production fence live in `issueEmailVerificationCode`).
  A CLI account re-requests its signup link with `nemar auth resend-verification` (`POST /auth/resend-verification`); the CLI has no command that calls the web code route.
- An account that was named by an earlier run and never verified stays unverified until its owner signs in and asks; nothing reminds them.
- The response of `POST /admin/users/backfill-usernames` no longer carries `verify_*` counters, `verify_retries` or a per-row `verify`, and the `usernames_backfilled` audit row no longer carries `verify_sent`.
- A newer CLI talking to an older backend that still mails warns that the server sent messages, so an operator is not told a run was silent when it was not.

## Alternatives considered

- **Keep the retry as a named flag that `--apply` never implies:** it would still select accounts by a predicate and mail them, and a 10-minute code mailed unasked is rarely usable; declined.
- **Keep one message per assigned row only:** the row is named by an operator, not by the person, who is not waiting for a code at that moment; declined for the same reason.
- **Lengthen the code's lifetime for sweep mail:** changes the sign-in security model to support a message nobody asked for; declined.

## Receipts

- Issue #2315 and the owner's answer of 2026-12-06 in epic #2910.
- `backend/src/routes/admin/user-usernames.ts`, `backend/test/backfill-usernames-route.test.ts` ("sends no mail" cases).
