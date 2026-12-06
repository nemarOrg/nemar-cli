/**
 * Dataset collaborators: what GitHub confirmed about a grant, and what an invite did (#2196).
 *
 * A collaborator record is the dataset owner's decision and the NEMAR-side grant. Beside it NEMAR
 * stores what GitHub showed for the repository invitation behind it, as one of the four states
 * below. The backend's one writer of those columns, the invite and approve routes, the CLI and the
 * website all read the vocabulary from here; the sentences shown for each live in
 * ./account-copy.ts under `collaborator.github.*` and `collaborator.invite.*`.
 *
 * Kept out of ./index.ts, like ./admin-user.ts: a dataset owner's surface, not a catalog one.
 *
 * Zero deps beyond zod (extraction-ready for @nemar/contract).
 */

import { z } from "zod";
import type { AccountCopyKey } from "./account-copy.js";

/**
 * What GitHub shows for one grant: `accepted` (a direct collaborator of the repository),
 * `pending` (an open invitation), `expired` (an invitation GitHub marks expired; it does so after
 * 7 days), `absent` (neither, which is also what a declined invitation leaves).
 *
 * There is deliberately no fifth value for "GitHub could not be read". That is not something
 * GitHub said, so it is never stored: the stored state is NULL (never checked) or the last state a
 * complete read showed.
 */
export const COLLABORATOR_GITHUB_STATES = ["accepted", "pending", "expired", "absent"] as const;
export type CollaboratorGithubState = (typeof COLLABORATOR_GITHUB_STATES)[number];
export const collaboratorGithubStateSchema = z.enum(COLLABORATOR_GITHUB_STATES);

/**
 * Every answer `POST /datasets/:id/invite` and the access-request approve route give about the
 * GitHub side of a grant, as the response's `code`.
 */
export const COLLABORATOR_INVITE_CODES = [
  "sent",
  "resent",
  "still_pending",
  "already_accepted",
  "github_unavailable",
  "github_refused",
  "github_handle_not_found",
  "github_handle_changed",
  "user_no_github",
] as const;
export type CollaboratorInviteCode = (typeof COLLABORATOR_INVITE_CODES)[number];
export const collaboratorInviteCodeSchema = z.enum(COLLABORATOR_INVITE_CODES);

/** The one sentence for each code. `still_pending` carries a `{date}` to fill. */
export const COLLABORATOR_INVITE_COPY: Record<CollaboratorInviteCode, AccountCopyKey> = {
  sent: "collaborator.invite.sent",
  resent: "collaborator.invite.resent",
  still_pending: "collaborator.invite.still_pending",
  already_accepted: "collaborator.invite.already_accepted",
  github_unavailable: "collaborator.invite.github_unavailable",
  github_refused: "collaborator.invite.github_refused",
  github_handle_not_found: "collaborator.invite.handle_not_found",
  github_handle_changed: "collaborator.invite.handle_changed",
  user_no_github: "collaborator.invite.no_handle",
};

/**
 * The status of a refusal. A code that is absent here is not a refusal: `sent`, `resent` and
 * `still_pending` are always 200, and `already_accepted` is 409 only when the collaborator record
 * already existed and GitHub already showed access (the one true "already has access").
 *
 * `github_unavailable` (GitHub could not be asked, or did not answer in time) is the only one
 * worth an immediate retry, which is why it is a 503 and `github_refused` a 502.
 */
export const COLLABORATOR_INVITE_REFUSAL_STATUS = {
  github_unavailable: 503,
  github_refused: 502,
  github_handle_not_found: 409,
  github_handle_changed: 409,
  user_no_github: 409,
} as const satisfies Partial<Record<CollaboratorInviteCode, number>>;

/**
 * The machine detail on a `github_unavailable` answer when GitHub refused to list the repository's
 * invitations (403): the installation lacks the permission, which no retry fixes.
 */
export const INVITATIONS_LIST_FORBIDDEN = "invitations_list_forbidden";

/**
 * The machine detail on a `github_unavailable` answer when the repository's collaborators or
 * invitations run past the pages NEMAR reads: nobody can be invited to that repository until
 * entries are removed on GitHub, and no retry changes that either.
 */
export const COLLABORATOR_LIST_TOO_LONG = "collaborator_list_too_long";

/**
 * The codes a non-2xx answer can carry (`already_accepted` only as the 409). On these the body's
 * `error` holds the SENTENCE, as it did before the codes existed, because a released CLI prints
 * `error`; the word is in `code`. The one exception is `user_no_github`, whose `error` has always
 * been that word.
 */
export const COLLABORATOR_INVITE_REFUSAL_CODES: readonly string[] = [
  "already_accepted",
  "github_unavailable",
  "github_refused",
  "github_handle_not_found",
  "github_handle_changed",
  "user_no_github",
] satisfies readonly CollaboratorInviteCode[];

/** The body of an invite or approve answer about a grant. */
export const collaboratorInviteResponseSchema = z
  .object({
    code: collaboratorInviteCodeSchema,
    message: z.string(),
    /** What the last complete read of GitHub showed; null when none completed. */
    github_state: collaboratorGithubStateSchema.nullable(),
    dataset_id: z.string(),
    /** Set on a refusal: the sentence again (the word, for `user_no_github`), for a client that reads `error`. */
    error: z.string().optional(),
    detail: z.string().optional(),
  })
  .passthrough();
export type CollaboratorInviteResponse = z.infer<typeof collaboratorInviteResponseSchema>;

/** One row of `GET /datasets/:id/collaborators`. The `github_*` fields are returned as stored. */
export const collaboratorListItemSchema = z.object({
  username: z.string(),
  github_username: z.string().nullable(),
  access_type: z.string(),
  granted_at: z.string(),
  granted_by_username: z.string().nullable(),
  /** NULL: never checked against GitHub. */
  github_state: collaboratorGithubStateSchema.nullable(),
  github_checked_at: z.string().nullable(),
  github_invitation_id: z.number().int().nullable(),
  github_invited_at: z.string().nullable(),
  github_user_id: z.number().int().nullable(),
  github_login: z.string().nullable(),
});
export type CollaboratorListItem = z.infer<typeof collaboratorListItemSchema>;

export const collaboratorListResponseSchema = z.object({
  dataset_id: z.string(),
  collaborators: z.array(collaboratorListItemSchema),
  count: z.number().int(),
});
export type CollaboratorListResponse = z.infer<typeof collaboratorListResponseSchema>;
