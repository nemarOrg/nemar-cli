/**
 * GitHub removals still owed after a collaborator's access ended: wire contract (#2196).
 *
 * Removing a collaborator, revoking an account and deleting one end the NEMAR-side grant first and
 * leave one record per repository of the GitHub work (remove the collaborator, cancel the
 * invitation). A record is closed by doing that work, by being superseded, or by a terminal rule.
 * The ONE exception is a record marked as needing a person: after someone did its work on GitHub
 * by hand, an owner may close it with a statement, which this file names.
 *
 * Two surfaces share this file: `GET /admin/github-removals` (the list) and
 * `POST /admin/github-removals/:id/close` (an owner's attestation).
 *
 * Kept out of ./index.ts on purpose, like ./iam-cleanup.ts: this is an operator surface.
 *
 * Zero deps beyond zod (extraction-ready for @nemar/contract).
 */

import { z } from "zod";

/** The path that ended the grant. */
export const GITHUB_REMOVAL_SOURCES = ["owner_removal", "revoke", "delete"] as const;

/** Why the last pass left a record owed. `failed` is terminal: such a record is closed. */
export const GITHUB_REMOVAL_REASONS = ["unavailable", "budget", "failed"] as const;

/**
 * How a record closed.
 *
 * - `request`: the request that ended the grant did the GitHub work.
 * - `owed_work`: a later run of the owed work did.
 * - `superseded`: the person holds a grant again, or the account stands approved again; GitHub was
 *   not asked.
 * - `repository_gone`: GitHub answers 404 for the repository itself.
 * - `unusable`: the record names no repository a request can be built for.
 * - `attested`: an owner stated that a person did the work by hand. Nothing was verified on GitHub.
 */
export const GITHUB_REMOVAL_CLOSED_BY = [
  "request",
  "owed_work",
  "superseded",
  "repository_gone",
  "unusable",
  "attested",
] as const;
export type GithubRemovalClosedBy = (typeof GITHUB_REMOVAL_CLOSED_BY)[number];

/**
 * One row of `github_removals_owed`, as the admin surface shows it. Never a login. A closed record
 * holds no GitHub identifier: `github_user_id` and `github_invitation_id` are null on it.
 */
export const githubRemovalRecordSchema = z.object({
  id: z.number().int().positive(),
  dataset_id: z.string().nullable(),
  repo: z.string(),
  /** The account the grant belonged to. Not a live reference: the account may be deleted. */
  user_id: z.number().int(),
  github_user_id: z.number().int().nullable(),
  github_invitation_id: z.number().int().nullable(),
  work: z.enum(["collaborator", "invitation_by_id", "invitation_by_list", "resolve"]),
  source: z.enum(GITHUB_REMOVAL_SOURCES),
  reason: z.enum(GITHUB_REMOVAL_REASONS).nullable(),
  attempts: z.number().int().nonnegative(),
  created_at: z.string(),
  last_attempt_at: z.string().nullable(),
  /** Set when the work is no longer retried and a person has to do it on GitHub. */
  needs_person_at: z.string().nullable(),
  done_at: z.string().nullable(),
  done_by_kind: z.enum(GITHUB_REMOVAL_CLOSED_BY).nullable(),
});
export type GithubRemovalRecord = z.infer<typeof githubRemovalRecordSchema>;

/** `GET /admin/github-removals` (open records; every record with `?all=1`), by id. */
export const githubRemovalListResponseSchema = z.object({
  records: z.array(githubRemovalRecordSchema),
  /** How many records are open, whatever the listing shows. */
  open: z.number().int().nonnegative(),
  /** How many open records are marked as needing a person. */
  needs_person: z.number().int().nonnegative(),
  /** The most records one listing returns. */
  limit: z.number().int().positive(),
});
export type GithubRemovalListResponse = z.infer<typeof githubRemovalListResponseSchema>;

/**
 * What a close records, in the response and in the `github_removal_closed` audit row: a person's
 * statement. NEMAR does not ask GitHub to check it.
 */
export const GITHUB_REMOVAL_ATTESTATION =
  "Recorded an owner's statement that this access was removed on GitHub by hand. NEMAR verified nothing on GitHub.";

/** `POST /admin/github-removals/:id/close` (owner only). */
export const githubRemovalCloseResponseSchema = z.object({
  closed: z.literal(true),
  record: githubRemovalRecordSchema,
  attestation: z.literal(GITHUB_REMOVAL_ATTESTATION),
  verified_on_github: z.literal(false),
});
export type GithubRemovalCloseResponse = z.infer<typeof githubRemovalCloseResponseSchema>;

/** Why a close was refused. */
export const GITHUB_REMOVAL_CLOSE_ERRORS = [
  "invalid_id",
  "not_found",
  "own_record",
  "not_needing_person",
  "already_closed",
] as const;
export type GithubRemovalCloseError = (typeof GITHUB_REMOVAL_CLOSE_ERRORS)[number];

/**
 * A repository a revoke or a deletion could not finish on GitHub, as their answers carry it (`owed`).
 * Never a login.
 */
export const githubRemovalStillOwedSchema = z.object({
  repo: z.string(),
  reason: z.enum(GITHUB_REMOVAL_REASONS),
});
export type GithubRemovalStillOwed = z.infer<typeof githubRemovalStillOwedSchema>;

/**
 * What a revoke counted of an account's dataset access (#2929): `remained` (found by a repeat before
 * it ran), `removed` (rows it deleted, without `github_removals_owed`) and `left` (still recorded
 * when the dataset-grant batch failed). Counts, never names.
 */
export const revokeAccessCountsSchema = z.object({
  dataset_collaborators: z.number().int().nonnegative(),
  s3_permissions: z.number().int().nonnegative(),
  github_removals_owed: z.number().int().nonnegative().optional(),
});
export type RevokeAccessCounts = z.infer<typeof revokeAccessCountsSchema>;
