/**
 * Identity-uniqueness wire vocabulary (#1254, epic #1250; ADR 0043).
 *
 * One person, one account: an ORCID iD, an email address (case-insensitively)
 * or a GitHub handle may back at most one live NEMAR account. When a sign-up,
 * an ORCID link, or an email change would break that, the route refuses with
 * one of the codes below rather than creating the second account.
 *
 * These are RENDERED, not just logged: the website's Settings and sign-up
 * screens switch on the code to decide what to show, so the set is declared
 * once here and consumed as a type by both halves -- the same pattern as
 * `publicationBlockReasonSchema` in publication.ts.
 *
 * Zero deps beyond zod (extraction-ready for @nemar/contract).
 */

import { z } from "zod";

/**
 * Why an identity write was refused.
 *
 * - `orcid_in_use` -- the iD is already on a live account through
 *   `users.orcid`. This is the case nothing checked before #1254, and it is
 *   how production rows 42/43 came to exist.
 * - `orcid_already_linked` -- **DEPRECATED ALIAS for `orcid_in_use`.** It means
 *   the same thing to a user and carries the same message; the only difference
 *   is which constraint noticed (`oauth_identities` rather than `users.orcid`),
 *   which is not a distinction anyone can act on. It survives only because it
 *   is the code the ORCID finalize route has always returned and the website
 *   switches on it today. Once nemarOrg/website#305 has the site treating
 *   `orcid_in_use` as the single code, finalize stops emitting this one and it
 *   can be deleted here. Do not add new emitters.
 * - `orcid_linked_other` -- (redirect flows only) the finished iD backs a
 *   DIFFERENT account than the session's. Pre-existing.
 * - `email_in_use` -- the address is on a live account, compared
 *   case-insensitively. Pre-existing code, newly also covering case variants.
 * - `github_in_use` -- the handle is on a live account, case-insensitively.
 * - `identity_conflict_remains` -- an admin tried to clear a row's
 *   `identity_conflict` flag while the collision that earned it is still
 *   there. The response names the rows that still collide.
 */
export const identityConflictCodeSchema = z.enum([
  "orcid_in_use",
  "orcid_already_linked",
  "orcid_linked_other",
  "email_in_use",
  "github_in_use",
  "identity_conflict_remains",
]);
export type IdentityConflictCode = z.infer<typeof identityConflictCodeSchema>;

/** The refusal codes as a plain array, for a runtime membership test. The CLI
 *  client uses it to decide whether a body's `error` is a machine code whose
 *  human half rides in `message` (#1266, ADR 0044). */
export const IDENTITY_CONFLICT_CODES: readonly string[] = identityConflictCodeSchema.options;

/** Where a person changes each identifier once they are signed in. */
export const IDENTITY_SETTINGS_URL = "https://nemar.org/settings";

/**
 * What a person does about an iD that already belongs to an account. One
 * sentence for both ORCID codes, which differ only in how the holder holds the
 * iD (a `users.orcid` value, or a sign-in record). It used to say "sign in to
 * that account", which was a loop for the holder with no ORCID sign-in record:
 * ORCID is the only way in, and it landed on this refusal (#2691).
 *
 * The working route now exists (the ADR "An existing account is recovered by
 * proving the iD it lists"): signing in with ORCID reaches the account the iD
 * names, either at once (a sign-in record, or an owner's attestation) or after a
 * code mailed to that account's address on record. The sentence names that
 * route first, then the key holder's command, then support.
 *
 * The same codes answer a signed-in person who links an iD another account
 * holds, so the sentence covers both readers: "sign out" is for that reader.
 */
const ORCID_HELD_MESSAGE =
  "That ORCID iD already belongs to a NEMAR account. If that account is yours, sign out and sign in with ORCID: NEMAR signs you in to it, or sends a code to that account's address on record to finish linking the iD. On a machine where that account still has an API key, 'nemar auth profile orcid link' also works. To use the iD on a different account, unlink it there first. Otherwise, write to support@nemar.org.";

/**
 * The "what to do about it" half of every identity refusal.
 *
 * Each one names a fix the person can reach, and none tells a person to "sign
 * in to that account": the refusal is often shown to someone who cannot
 * (#2691). Where no self-service fix exists the sentence names the support
 * address, written out and pinned to the backend's own by
 * `backend/test/identity-refusals-route.test.ts`. Merging two accounts is manual and is
 * deliberately not offered here as if it were a button.
 *
 * In the CONTRACT rather than in the backend because three clients render
 * them: the website (from `code`), the CLI (which shows the sentence directly,
 * since a code means nothing in a terminal), and the backend's own JSON
 * `message`. One wording, three surfaces.
 */
export const IDENTITY_CONFLICT_MESSAGES: Record<IdentityConflictCode, string> = {
  orcid_in_use: ORCID_HELD_MESSAGE,
  orcid_already_linked: ORCID_HELD_MESSAGE,
  orcid_linked_other: `That ORCID iD is linked to a different NEMAR account. Unlink it there first (Settings, ${IDENTITY_SETTINGS_URL}), then link it here.`,
  email_in_use:
    "That email address already belongs to a NEMAR account. If that account is yours and you cannot sign in to it, run 'nemar auth profile orcid link' on a machine where it still has an API key, or write to support@nemar.org from that address.",
  github_in_use: `That GitHub account is already linked to a NEMAR account. If that account is yours, change its GitHub username in its Settings first (${IDENTITY_SETTINGS_URL}); if you cannot sign in to it, write to support@nemar.org.`,
  identity_conflict_remains:
    "The collision that flagged this account is still there. Resolve it on the other account first (change its email or GitHub username, or unlink its ORCID iD), or delete that account, then clear the flag.",
};

/** Which identifier a duplicate group is keyed on. */
export const identityKindSchema = z.enum(["orcid", "email", "github"]);
export type IdentityKind = z.infer<typeof identityKindSchema>;

/** One live account inside a duplicate group (`GET /admin/users/duplicates`). */
export const duplicateAccountSchema = z
  .object({
    id: z.number().int(),
    username: z.string().nullable(),
    email: z.string(),
    created_at: z.string(),
    /** Whether this row holds the `oauth_identities` row for its ORCID iD --
     *  the thing that decides which row is canonical in an ORCID group. */
    has_oauth_identity: z.boolean(),
    dataset_count: z.number().int(),
    /** The 0077 flag: 1 means this row has already lost its claim on at least
     *  one identifier and is invisible to the partial unique indexes. */
    identity_conflict: z.number().int(),
    /** True for the one row in THIS group that keeps the identifier. */
    canonical: z.boolean(),
  })
  .passthrough();
export type DuplicateAccount = z.infer<typeof duplicateAccountSchema>;

/** A set of live accounts sharing one normalised identifier. */
export const duplicateGroupSchema = z
  .object({
    kind: identityKindSchema,
    /** The shared value, normalised (email lowercased, GitHub handle
     *  lowercased, ORCID as stored). Never a secret. */
    value: z.string(),
    canonical_user_id: z.number().int(),
    accounts: z.array(duplicateAccountSchema),
  })
  .passthrough();
export type DuplicateGroup = z.infer<typeof duplicateGroupSchema>;

/** `GET /admin/users/duplicates`. */
export const duplicateReportSchema = z
  .object({
    groups: z.array(duplicateGroupSchema),
    group_count: z.number().int(),
    /** Live rows carrying `identity_conflict = 1`. This can exceed the number
     *  of non-canonical rows in `groups` only if a flag outlived its
     *  collision, which is exactly what the clear endpoint is for. */
    flagged_count: z.number().int(),
  })
  .passthrough();
export type DuplicateReport = z.infer<typeof duplicateReportSchema>;

/** `POST /admin/users/:id/clear-identity-conflict` on success. */
export const clearIdentityConflictResponseSchema = z
  .object({
    ok: z.literal(true),
    id: z.number().int(),
    /** False when the row was already clear -- a no-op, not an error. */
    cleared: z.boolean(),
  })
  .passthrough();
export type ClearIdentityConflictResponse = z.infer<typeof clearIdentityConflictResponseSchema>;
