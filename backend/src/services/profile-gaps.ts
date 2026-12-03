/**
 * The one adapter between a `users` row and the shared gap matrix (#1268,
 * ADR 0045).
 *
 * The rules live in `shared/contract/profile-gaps.ts`, which is transcribed by
 * the website and must therefore stay free of anything D1-shaped. What is
 * D1-shaped is exactly this: `email_verified` and `orcid_verified` are 0/1
 * INTEGERs on the row and booleans on the wire, and three call sites feed the
 * same computation (`GET /users/me`, `GET /auth/me` via `publicUser`, and the
 * upload-access precondition row). Converting them at each call site is how
 * one of the three ends up passing `0` where a boolean was expected and
 * silently reporting every account's inbox as verified. `account_kind` (epic
 * #1272 phase 4, #1284; ADR 0048) needs no such narrowing here -- migration
 * 0082's CHECK constraint closes its vocabulary at the database, unlike the
 * `role`-based exemption this replaced.
 *
 * `orcid_signed_in` is not a column at all but a fact about another table (an
 * `oauth_identities` row for ORCID), so the SQL that reads it is declared here
 * too, once, as {@link orcidSignedInSql}: the two payloads and the compute
 * access request select it with the same text, and so cannot disagree about
 * which accounts have signed in (#2098; ADR 0106, amendment of 2026-12-02).
 */

import {
  type ProfileGapEntry,
  type ProfileGapOptions,
  computeProfileGaps,
} from "../../../shared/contract/profile-gaps.js";
import type { AccountKind, AccountStatus } from "../../../shared/contract/user.js";
import { flag } from "../db/flag";

/**
 * A SELECT expression that is 1 when the account has signed in with ORCID, else 0: an
 * `oauth_identities` row for provider `orcid`, which only a real ORCID sign-in writes (ADR 0106; an
 * owner's attestation sets `users.orcid_verified` and writes no such row). `userIdColumn` names the
 * account's id in the caller's FROM clause.
 *
 * This is the compute-access request's proof, unchanged (`orcid_proven` in services/compute-access.ts),
 * and the fact the `orcid_signed_in` gap reads: one expression, so a status and a refusal cannot name
 * different accounts. Deliberately not `ORCID_PROVEN_SQL` (services/oidc-identity.ts), which also asks
 * that the row's subject equal `users.orcid`; moving the request to it would change whom it refuses.
 */
export function orcidSignedInSql(userIdColumn: "users.id" | "u.id"): string {
  return `EXISTS (SELECT 1 FROM oauth_identities oi
                  WHERE oi.user_id = ${userIdColumn} AND oi.provider = 'orcid')`;
}

/**
 * The `orcid_signed_in` column as the four payload rows select it ({@link orcidSignedInSql} named for
 * {@link ProfileGapRow}). `GET /users/me` (`USERS_ME_ROW_SQL`), `POST /auth/code/verify`
 * (`PUBLIC_USER_BY_EMAIL_SQL`), the by-id re-read behind `publicUser` (`PUBLIC_USER_BY_ID_SQL`) and the
 * `/auth/me` session lookup (`SESSION_LOOKUP_SQL`) all use it, and
 * `backend/test/compute-access-orcid-gap.test.ts` runs each of the four against a real database, so a
 * query that drops it fails there rather than compiling and raising the gap for everyone once the
 * compute terms are published.
 */
export function orcidSignedInColumn(userIdColumn: "users.id" | "u.id"): string {
  return `${orcidSignedInSql(userIdColumn)} AS orcid_signed_in`;
}

/**
 * The columns the gap rules read, as SQLite hands them over.
 *
 * Both flags accept `number | boolean` because `publicUser` has already
 * normalised its row by the time it gets here while `/users/me` has not, and
 * demanding one spelling would only add a cast at one of the two call sites.
 */
export interface ProfileGapRow {
  /** The column's own vocabulary, not the dashboard's collapsed one: this is
   *  what SQLite hands back, and migration 0001's CHECK constraint is what
   *  closes the set. */
  status: AccountStatus;
  /** What the account IS (epic #1272 phase 4, #1284; ADR 0048). Closed by
   *  migration 0082's CHECK constraint, so this is a claim the database
   *  enforces rather than an assumption -- unlike the `role` column this
   *  replaced, which had no such constraint and needed narrowing here. */
  account_kind: AccountKind;
  email_verified: number | boolean;
  orcid_verified: number | boolean;
  /** {@link orcidSignedInSql}, selected beside the columns. REQUIRED like every field here: an absent
   *  value reads as not signed in, so a SELECT that forgot it would raise the compute-access gap for
   *  every person once the compute terms are published; required makes that a compile error. */
  orcid_signed_in: number | boolean;
  username: string | null;
  given_name: string | null;
  family_name: string | null;
  github_username: string | null;
  city: string | null;
  country: string | null;
  /** REQUIRED, like every field here, and `string | null`, never optional: an absent affiliation reads
   *  as blank, so a SELECT that forgot the column would raise the compute-access gap for every account
   *  (epic #2021 phase D1). Required makes that a compile error at the call site instead. */
  affiliation: string | null;
}

/**
 * Compute `profile_gaps` for one account row.
 *
 * The compute rows follow `COMPUTE_TERMS_PUBLISHED` (see `ProfileGapOptions`); `options` exists so a
 * test can show the published branch, and no route passes one.
 */
export function profileGapsForRow(
  row: ProfileGapRow,
  options: ProfileGapOptions = {},
): ProfileGapEntry[] {
  return computeProfileGaps(
    {
      status: row.status,
      account_kind: row.account_kind,
      email_verified: flag(row.email_verified),
      orcid_verified: flag(row.orcid_verified),
      orcid_signed_in: flag(row.orcid_signed_in),
      username: row.username,
      given_name: row.given_name,
      family_name: row.family_name,
      github_username: row.github_username,
      city: row.city,
      country: row.country,
      affiliation: row.affiliation,
    },
    undefined,
    options,
  );
}
