/**
 * Recovering an existing account by the ORCID iD it lists (#2691; the ADR "An existing account is
 * recovered by proving the iD it lists").
 *
 * A person who signs in with ORCID as an iD that one live account lists, with no ORCID sign-in
 * record behind it, is sent to the website's claim page (`/auth/orcid/claim`). That page calls two
 * routes, both under the browser's same-origin `/auth` proxy and both carried by the signed
 * pending cookie the ORCID callback set (no body ever names an account or an address):
 *
 *   POST /auth/orcid/claim/request   no body       -> {@link accountClaimRequestResponseSchema}
 *   POST /auth/orcid/claim/verify    `{ code }`    -> {@link accountClaimVerifyResponseSchema}
 *
 * Every refusal is {@link accountClaimRefusalSchema}: a machine `error` the website and the CLI
 * switch on, and the sentence (`message`) they show, which is one of the `claim.*` keys of
 * `account-copy.ts` or, for `orcid_in_use`, the identity refusal's sentence. The two codes the
 * callback redirects with (`/login?error=...`) are in the same vocabulary.
 *
 * Zero deps beyond zod (extraction-ready for @nemar/contract).
 */

import { z } from "zod";
import { ACCOUNT_COPY, type AccountCopyKey, fillCopy } from "./account-copy.js";
import { IDENTITY_CONFLICT_MESSAGES } from "./identity.js";

/** Wrong guesses before a claim code is spent. */
export const ACCOUNT_CLAIM_MAX_ATTEMPTS = 5;
/** Minutes a claim code stays redeemable. */
export const ACCOUNT_CLAIM_CODE_TTL_MINUTES = 10;
/** Claim codes one account may be sent per minute, and per hour. */
export const ACCOUNT_CLAIM_PER_MINUTE = 1;
export const ACCOUNT_CLAIM_PER_HOUR = 5;
/**
 * The cumulative cap on guesses: an account whose claim codes took this many wrong guesses in
 * total, across every code, within {@link ACCOUNT_CLAIM_LOCK_HOURS} hours is sent no more codes and
 * redeems none until the window passes (`claim_locked`): 15 guesses a day against a million codes,
 * where the hourly limit alone would allow hundreds. Counted per guess, not per spent code, so
 * asking for a new code before the fifth wrong guess does not reset anything.
 */
export const ACCOUNT_CLAIM_WRONG_GUESSES_PER_DAY = 15;
export const ACCOUNT_CLAIM_LOCK_HOURS = 24;

/**
 * Why a claim did not go ahead.
 *
 * - `orcid_claim_ambiguous`: more than one live account lists the iD (callback redirect, and a
 *   claim route that finds it so on a re-read).
 * - `orcid_claim_unavailable`: the one account that lists the iD cannot be claimed here: not a
 *   person account, an owner account, or an account that already has an ORCID sign-in record for
 *   another iD (callback redirect, and the claim routes).
 * - `orcid_pending_expired`: no pending cookie, an expired or forged one, or one that names no
 *   claim (401).
 * - `claim_expired`: the claim cannot be finished any more: no live code, a code already used,
 *   expired or out of attempts, or the account changed (its address, its iD, its standing) since
 *   the code was sent. Nothing was written; the person signs in with ORCID again.
 * - `code_incorrect`: the code did not match; `attempts_left` says how many guesses remain.
 * - `claim_too_many`: the account was sent a code in the last minute, or five in the last hour.
 * - `claim_send_failed`: the mail could not be sent; nothing was stored.
 * - `claim_locked`: the account's codes took too many wrong guesses in the last day; support.
 * - `orcid_in_use`: another account took the iD while the claim was being finished.
 */
export const accountClaimErrorCodeSchema = z.enum([
  "orcid_claim_ambiguous",
  "orcid_claim_unavailable",
  "orcid_pending_expired",
  "claim_expired",
  "code_incorrect",
  "claim_too_many",
  "claim_send_failed",
  "claim_locked",
  "orcid_in_use",
]);
export type AccountClaimErrorCode = z.infer<typeof accountClaimErrorCodeSchema>;

/** The `claim.*` sentence for each refusal that has one (`orcid_in_use` reads the identity one). */
export const ACCOUNT_CLAIM_COPY_KEYS: Record<
  Exclude<AccountClaimErrorCode, "orcid_in_use">,
  AccountCopyKey
> = {
  orcid_claim_ambiguous: "claim.ambiguous",
  orcid_claim_unavailable: "claim.unavailable",
  orcid_pending_expired: "claim.expired",
  claim_expired: "claim.expired",
  code_incorrect: "claim.code_incorrect",
  claim_too_many: "claim.too_many",
  claim_send_failed: "claim.contact_support",
  claim_locked: "claim.contact_support",
};

/**
 * The sentence a refusal carries. `values` fills the template's placeholders (`{count}` for
 * `code_incorrect`).
 */
export function accountClaimMessage(
  code: AccountClaimErrorCode,
  values: Readonly<Record<string, string>> = {},
): string {
  if (code === "orcid_in_use") return IDENTITY_CONFLICT_MESSAGES.orcid_in_use;
  return fillCopy(ACCOUNT_COPY[ACCOUNT_CLAIM_COPY_KEYS[code]], values);
}

/** Every refusal of the two claim routes. */
export const accountClaimRefusalSchema = z
  .object({
    error: accountClaimErrorCodeSchema,
    message: z.string(),
    /** `code_incorrect` only: guesses left on this code (0 means ask for a new one). */
    attempts_left: z.number().int().min(0).optional(),
  })
  .passthrough();
export type AccountClaimRefusal = z.infer<typeof accountClaimRefusalSchema>;

/** `POST /auth/orcid/claim/request` on success (200). */
export const accountClaimRequestResponseSchema = z
  .object({
    ok: z.literal(true),
    /** The account's address on record, masked (`a****@example.org`); never the full address. */
    masked_email: z.string(),
    /** False when nothing was sent: outside production, to an address that is not synthetic. */
    code_sent: z.boolean(),
    /** `claim.code_sent` filled with `masked_email` when a code was sent, else null. */
    message: z.string().nullable(),
    /** Outside production, for a synthetic address only: the code itself, in place of the mail. */
    dev_code: z.string().optional(),
    /** Outside production, for any other address: nothing was stored or sent. */
    dev_skip: z.literal("not_allowlisted").optional(),
  })
  .passthrough();
export type AccountClaimRequestResponse = z.infer<typeof accountClaimRequestResponseSchema>;

/** `POST /auth/orcid/claim/verify` body. */
export const accountClaimVerifyRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/, "The code is six digits"),
});
export type AccountClaimVerifyRequest = z.infer<typeof accountClaimVerifyRequestSchema>;

/** `POST /auth/orcid/claim/verify` on success (200); the response also sets the session cookie. */
export const accountClaimVerifyResponseSchema = z
  .object({
    ok: z.literal(true),
    user: z
      .object({
        id: z.number().int(),
        email: z.string(),
        role: z.string(),
        /** The account's status after the claim: a `pending` account is now `verified`. */
        status: z.string(),
      })
      .passthrough(),
    /** Where the browser goes next: the path the sign-in started from, or `/dashboard`. */
    next: z.string(),
    /** `claim.completed`. */
    message: z.string(),
  })
  .passthrough();
export type AccountClaimVerifyResponse = z.infer<typeof accountClaimVerifyResponseSchema>;
