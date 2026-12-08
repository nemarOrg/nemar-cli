/**
 * Deferred Identity and Access Management (IAM) cleanup: wire contract (#1267).
 *
 * Accounts provisioned under the old per-user IAM scheme still have an IAM user in AWS. Revoking or
 * deleting one tries to delete it; when that fails the account is revoked (or deleted) all the same
 * and ONE record names the IAM user that still exists. `revoked` stays the only revoked status: a
 * pending cleanup is a record, never a status.
 *
 * Three surfaces share this file: the 207 body of `POST /admin/revoke/...` and the response of
 * `DELETE /admin/users/by-id/:id` (which carry a record's id), `GET /admin/users/iam-cleanup` (the
 * list) and `POST /admin/users/iam-cleanup/:id/resolve` (an owner's attestation).
 *
 * Kept out of ./index.ts on purpose, like ./admin-user.ts: this is an operator surface.
 *
 * Zero deps beyond zod (extraction-ready for @nemar/contract).
 */

import { z } from "zod";

/** The path that deferred the cleanup. */
export const IAM_CLEANUP_SOURCES = ["revoke", "delete"] as const;
export type IamCleanupSource = (typeof IAM_CLEANUP_SOURCES)[number];

/**
 * Why the cleanup is pending.
 *
 * - `failed`: an access key could not be deleted, or the keys could not be listed, so a key may
 *   still be live. The one reason under which S3 access may remain.
 * - `partial`: every access key was deleted and a later step (the policy or the user) failed.
 * - `not_attempted`: AWS was never called, because the stored key id was missing or could not be
 *   decrypted, or the Worker holds no encryption key.
 * - `threw`: the cleanup threw before reporting any step. Defensive: the cleanup catches each of
 *   its own steps, so a dropped connection is `failed`.
 */
export const IAM_CLEANUP_REASONS = ["failed", "partial", "not_attempted", "threw"] as const;
export type IamCleanupReason = (typeof IAM_CLEANUP_REASONS)[number];

/** What replaces `iam_username` when a resolved record may no longer name its account. */
export const IAM_CLEANUP_NAME_REMOVED = "removed";

/**
 * The `iam_cleanup` member of the 207 body of `POST /admin/revoke/...`: the account IS revoked, and
 * its IAM user could not be fully cleaned up. `pending_id` is the record's id, null when it could
 * not be read back after the insert.
 */
export const iamCleanupRevokePendingSchema = z
  .object({
    success: z.boolean(),
    reason: z.enum(IAM_CLEANUP_REASONS),
    pending_id: z.number().int().positive().nullable(),
    errors: z.string(),
    steps_attempted: z.array(z.string()),
    aws_iam_username: z.string(),
  })
  .passthrough();
export type IamCleanupRevokePending = z.infer<typeof iamCleanupRevokePendingSchema>;

/** The longest `detail` a record stores. */
export const IAM_CLEANUP_DETAIL_MAX = 300;

/** One row of `iam_cleanup_pending`. */
export const iamCleanupRecordSchema = z.object({
  id: z.number().int().positive(),
  /** The account the IAM user belonged to. Not a live reference: the account may be deleted. */
  user_id: z.number().int(),
  /**
   * The IAM user that still needs cleanup in AWS. An IAM user name embeds the account's username, so
   * it is kept only while the cleanup is open: once a record written by a delete, or one whose
   * account has been deleted, is resolved, this is {@link IAM_CLEANUP_NAME_REMOVED}.
   */
  iam_username: z.string(),
  source: z.enum(IAM_CLEANUP_SOURCES),
  reason: z.enum(IAM_CLEANUP_REASONS),
  /**
   * Which steps failed, at most {@link IAM_CLEANUP_DETAIL_MAX} characters: the step, the access key
   * ID it was about, and IAM's error code or a fixed phrase. Never a response body or an error text.
   */
  detail: z.string().nullable(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
  resolved_by: z.number().int().nullable(),
});
export type IamCleanupRecord = z.infer<typeof iamCleanupRecordSchema>;

/** `GET /admin/users/iam-cleanup` (open records; every record with `?all=1`), oldest first. */
export const iamCleanupListResponseSchema = z.object({
  records: z.array(iamCleanupRecordSchema),
  /** How many records are open, whatever the listing shows. */
  open: z.number().int().nonnegative(),
});
export type IamCleanupListResponse = z.infer<typeof iamCleanupListResponseSchema>;

/**
 * What a resolve records, in the response and in the `iam_cleanup_resolved` audit row: a person's
 * statement. NEMAR does not call AWS to check it.
 */
export const IAM_CLEANUP_ATTESTATION =
  "Recorded an owner's statement that this IAM user was cleaned up by hand. NEMAR verified nothing in AWS.";

/** `POST /admin/users/iam-cleanup/:id/resolve` (owner only). */
export const iamCleanupResolveResponseSchema = z.object({
  resolved: z.literal(true),
  record: iamCleanupRecordSchema,
  attestation: z.literal(IAM_CLEANUP_ATTESTATION),
  verified_in_aws: z.literal(false),
});
export type IamCleanupResolveResponse = z.infer<typeof iamCleanupResolveResponseSchema>;

/** Why a resolve was refused. */
export const IAM_CLEANUP_RESOLVE_ERRORS = [
  "invalid_id",
  "not_found",
  "already_resolved",
  "own_record",
] as const;
export type IamCleanupResolveError = (typeof IAM_CLEANUP_RESOLVE_ERRORS)[number];
