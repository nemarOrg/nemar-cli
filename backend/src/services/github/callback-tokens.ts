/**
 * HMAC callback tokens for GitHub-Actions -> Worker callbacks: per-job
 * manifest tokens and per-request prescreen tokens. Pure WebCrypto; no
 * GitHub API calls. (GitHub App/PAT auth lives in services/github-auth.ts,
 * not here.)
 *
 * Moved verbatim from services/github.ts (#906, epic #902); the only
 * intentional changes are import paths.
 */

import { timingSafeEqual } from "../../lib/constant-time";

// ============================================================================
// Manifest callback HMAC tokens
// ============================================================================
//
// The Worker signs a one-shot HMAC-SHA256 token over {dataset_id, version,
// nonce} with `MANIFEST_CALLBACK_SECRET` and includes it in the dispatch
// `client_payload.callback_token`. The central workflow echoes it back in
// the `X-Webhook-Token` header on `/webhooks/manifest-ready`. The Worker
// re-derives the expected signature and rejects any mismatch with
// constant-time compare.
//
// Single-use is enforced by the `manifest_jobs` row (UNIQUE on
// (dataset_id, version, nonce) + status flip), not by the HMAC itself.
// The HMAC just proves the central workflow saw the dispatch payload.

export interface ManifestCallbackPayload {
  datasetId: string;
  version: string;
  nonce: string;
}

/** Canonical payload encoding -- pinned so signer and verifier agree. */
function encodeManifestCallbackPayload(payload: ManifestCallbackPayload): string {
  return `${payload.datasetId}\n${payload.version}\n${payload.nonce}`;
}

function toHex(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < view.length; i++) {
    out += view[i].toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Sign a manifest callback payload with HMAC-SHA256.
 * Returns a hex-encoded digest. Uses Workers' built-in `crypto.subtle`.
 */
export async function signManifestCallbackToken(
  payload: ManifestCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signManifestCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeManifestCallbackPayload(payload)),
  );
  return toHex(signature);
}

/**
 * Verify a manifest callback token against a claimed payload.
 * Constant-time compare via `lib/constant-time.ts`'s `timingSafeEqual`
 * (Workers' `crypto.subtle.timingSafeEqual`, or a portable XOR-accumulate
 * on runtimes without it) to defeat timing oracles. Returns true iff the
 * digest matches.
 */
export async function verifyManifestCallbackToken(
  token: string,
  payload: ManifestCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  // Crypto failures here mean MANIFEST_CALLBACK_SECRET is malformed; surface
  // as 500 (via Hono's default error handler) not 401, so operators can
  // distinguish "broken secret on worker" from "wrong token from caller".
  const expected = await signManifestCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Pre-screen callback HMAC tokens (issue #666)
// ============================================================================
//
// Same one-shot HMAC handshake as the manifest callback above, signed over
// {dataset_id, request_id, nonce}. The Worker stores the nonce on the
// publication_requests row at dispatch time and puts the token in the
// dispatch client_payload; the workflow echoes it back in X-Webhook-Token.
// Single-use is enforced by the row's prescreen_status='pending' -> done
// flip, not the HMAC itself.

export interface PrescreenCallbackPayload {
  datasetId: string;
  requestId: number;
  nonce: string;
}

/** Canonical payload encoding -- pinned so signer and verifier agree. */
function encodePrescreenCallbackPayload(payload: PrescreenCallbackPayload): string {
  return `${payload.datasetId}\n${payload.requestId}\n${payload.nonce}`;
}

/** Sign a pre-screen callback payload with HMAC-SHA256 (hex digest). */
export async function signPrescreenCallbackToken(
  payload: PrescreenCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signPrescreenCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodePrescreenCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a pre-screen callback token (constant-time). */
export async function verifyPrescreenCallbackToken(
  token: string,
  payload: PrescreenCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signPrescreenCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Identifier-screen callback HMAC tokens (epic #1610, phase 4)
// ============================================================================
//
// The same one-shot handshake as the pre-screen token above, over the same
// {dataset_id, request_id, nonce}, and signed with the SAME secret
// (PRESCREEN_CALLBACK_SECRET): a second Worker secret would be one more thing to
// provision on two Workers and forget on one. Sharing the key is safe only
// because the signed message is DOMAIN-SEPARATED: it begins with a fixed tag
// that no pre-screen message can begin with (a pre-screen message begins with a
// dataset id, and its request id is a number, so it can never reproduce the
// tag line followed by a dataset id line). Without the tag, a pre-screen token
// for a request would also be a valid identifier-screen token for the same
// request and nonce, and one workflow could answer for the other.
//
// Single-use is enforced by the row (`identifier_screen_status = 'pending'` and
// the nonce, both cleared when a result is stored), not by the HMAC.

/** The first line of every identifier-screen message. Never shared with another token kind. */
export const IDENTIFIER_SCREEN_TOKEN_DOMAIN = "identifier-screen";

export interface IdentifierScreenCallbackPayload {
  datasetId: string;
  requestId: number;
  nonce: string;
}

/** Canonical, domain-tagged payload encoding -- pinned so signer and verifier agree. */
function encodeIdentifierScreenCallbackPayload(payload: IdentifierScreenCallbackPayload): string {
  return `${IDENTIFIER_SCREEN_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.requestId}\n${payload.nonce}`;
}

/** Sign an identifier-screen callback payload with HMAC-SHA256 (hex digest). */
export async function signIdentifierScreenCallbackToken(
  payload: IdentifierScreenCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signIdentifierScreenCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeIdentifierScreenCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify an identifier-screen callback token (constant-time). */
export async function verifyIdentifierScreenCallbackToken(
  token: string,
  payload: IdentifierScreenCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signIdentifierScreenCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Identifier-sweep callback HMAC tokens (epic #1610, phase 5, ADR 0088)
// ============================================================================
//
// The scheduled sweep dispatches the same screen workflow as a publication
// request, with its own callback route and a token of its own kind. Signed with
// the same secret for the reason the identifier-screen token gives, and
// domain-separated the same way: the message begins with a tag line that no
// other kind's message can begin with (`identifier-screen` differs from it, and
// a pre-screen message begins with a dataset id). Without the tag a sweep token
// could be replayed at the publication callback, or the reverse.
//
// There is no request: the token binds the dataset and the attempt's nonce,
// and the workflow echoes `request_id` 0. Single-use is enforced by the
// dataset row (`$.identifier_sweep_nonce`, cleared when a result is stored),
// not by the HMAC.

/** The first line of every identifier-sweep message. Never shared with another token kind. */
export const IDENTIFIER_SWEEP_TOKEN_DOMAIN = "identifier-sweep";

export interface IdentifierSweepCallbackPayload {
  datasetId: string;
  nonce: string;
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodeIdentifierSweepCallbackPayload(payload: IdentifierSweepCallbackPayload): string {
  return `${IDENTIFIER_SWEEP_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.nonce}`;
}

/** Sign an identifier-sweep callback payload with HMAC-SHA256 (hex digest). */
export async function signIdentifierSweepCallbackToken(
  payload: IdentifierSweepCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signIdentifierSweepCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeIdentifierSweepCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify an identifier-sweep callback token (constant-time). */
export async function verifyIdentifierSweepCallbackToken(
  token: string,
  payload: IdentifierSweepCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signIdentifierSweepCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Identifier-screen callback HMAC tokens of a re-pull (epic #1046 phase 6, ADR 0111)
// ============================================================================
//
// A re-pull makes no publication request; its pull request is screened with a callback bound to
// the re-pull row (ADR 0111, decision 7), through the same workflow as the publication screen and
// the sweep, with a callback route and a token of its own kind. Signed with the same secret and
// domain-separated the same way: the message begins with a tag line that no other kind's message
// begins with (`identifier-screen` and `identifier-sweep` differ from it, and a pre-screen message
// begins with a dataset id), so a token minted for one screen cannot answer for another.
//
// The token binds the dataset, the re-pull row, which of its two pull requests, the screened
// commit and the attempt's nonce; the workflow echoes `request_id` 0. Single-use is enforced by
// the screen row (its nonce, cleared when a result is stored), not by the HMAC.

/** The first line of every re-pull identifier-screen message. Never shared with another token kind. */
export const IDENTIFIER_REPULL_TOKEN_DOMAIN = "identifier-repull";

export interface IdentifierRepullCallbackPayload {
  datasetId: string;
  repullId: number;
  /** `n0` for N.0.0's pull request, `n1` for N.0.1's. */
  pr: string;
  sha: string;
  nonce: string;
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodeIdentifierRepullCallbackPayload(payload: IdentifierRepullCallbackPayload): string {
  return `${IDENTIFIER_REPULL_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.repullId}\n${payload.pr}\n${payload.sha}\n${payload.nonce}`;
}

/** Sign a re-pull identifier-screen callback payload with HMAC-SHA256 (hex digest). */
export async function signIdentifierRepullCallbackToken(
  payload: IdentifierRepullCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signIdentifierRepullCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeIdentifierRepullCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a re-pull identifier-screen callback token (constant-time). */
export async function verifyIdentifierRepullCallbackToken(
  token: string,
  payload: IdentifierRepullCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signIdentifierRepullCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Re-pull dispatch HMAC tokens (epic #1046 phase 7, ADR 0111)
// ============================================================================
//
// The automatic re-pull dispatches a central workflow run (ADR 0111, decision 6). This token is
// what that run presents to the Worker, twice: at the automatic create (`POST /admin/repulls`,
// where it is the only way a record is written with `origin = 'automatic'`) and at its report
// callback (`/webhooks/repull-state`). Signed with the same secret as every other callback
// (PRESCREEN_CALLBACK_SECRET) and DOMAIN-SEPARATED the same way: the message begins with a tag
// line no other kind's message begins with (`identifier-screen`, `identifier-sweep`,
// `identifier-repull`, `pr-review`, `publication-review` and `approval-dispatch` all differ from
// it, and a manifest or pre-screen message begins with a dataset id), so a token minted for any
// other callback cannot stand for a dispatch, and a dispatch token cannot answer for them.
//
// The token binds the dispatch row, its dataset and the row's one-shot nonce. Single use is the
// row's nonce, not the HMAC: the nonce is set only while the dispatch is live and cleared by the
// edge that ends it, so a token replayed after its run ended has nothing to verify against. The
// message is four lines, so no field may carry a line break; the signer refuses one and the
// verifier answers false.

/** The first line of every re-pull dispatch message. Never shared with another token kind. */
export const REPULL_DISPATCH_TOKEN_DOMAIN = "repull-dispatch";

export interface RepullDispatchTokenPayload {
  dispatchId: number;
  datasetId: string;
  nonce: string;
}

function repullDispatchHasLineBreak(payload: RepullDispatchTokenPayload): boolean {
  return [payload.dispatchId, payload.datasetId, payload.nonce].some((field) =>
    /[\r\n]/.test(String(field)),
  );
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodeRepullDispatchTokenPayload(payload: RepullDispatchTokenPayload): string {
  return `${REPULL_DISPATCH_TOKEN_DOMAIN}\n${payload.dispatchId}\n${payload.datasetId}\n${payload.nonce}`;
}

/** Sign a re-pull dispatch payload with HMAC-SHA256 (hex digest). */
export async function signRepullDispatchToken(
  payload: RepullDispatchTokenPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signRepullDispatchToken: secret is required");
  }
  if (repullDispatchHasLineBreak(payload)) {
    throw new Error("signRepullDispatchToken: a field holds a line break");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeRepullDispatchTokenPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a re-pull dispatch token (constant-time). */
export async function verifyRepullDispatchToken(
  token: string,
  payload: RepullDispatchTokenPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret || repullDispatchHasLineBreak(payload)) return false;
  const expected = await signRepullDispatchToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// PR-review callback HMAC tokens (ADR 0092)
// ============================================================================
//
// The pull-request review workflow claims its review at /webhooks/pr-review-claim and posts its
// report to /webhooks/pr-review-result with one token. Signed with the same secret as the pre-screen and identifier-screen tokens
// (PRESCREEN_CALLBACK_SECRET, one fewer secret to provision on two Workers) and
// DOMAIN-SEPARATED the same way: the message begins with a tag line no other kind's message can
// begin with, so a token minted for any other callback cannot answer for a review, and a review
// token cannot answer for them.
//
// The token binds the dataset, the review row and the attempt's nonce. Single-use is enforced by
// the row (`state` and `nonce`, cleared when a result is stored), not by the HMAC.

/** The first line of every PR-review message. Never shared with another token kind. */
export const PR_REVIEW_TOKEN_DOMAIN = "pr-review";

export interface PrReviewCallbackPayload {
  datasetId: string;
  reviewId: number;
  nonce: string;
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodePrReviewCallbackPayload(payload: PrReviewCallbackPayload): string {
  return `${PR_REVIEW_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.reviewId}\n${payload.nonce}`;
}

/** Sign a PR-review callback payload with HMAC-SHA256 (hex digest). */
export async function signPrReviewCallbackToken(
  payload: PrReviewCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signPrReviewCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodePrReviewCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a PR-review callback token (constant-time). */
export async function verifyPrReviewCallbackToken(
  token: string,
  payload: PrReviewCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signPrReviewCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Publication-review callback HMAC tokens (ADR 0102)
// ============================================================================
//
// The publication review workflow claims its review at /webhooks/publication-review-claim and
// posts its report to /webhooks/publication-review-result with one token. Signed with the same
// secret as every other callback (PRESCREEN_CALLBACK_SECRET, one fewer secret to provision on two
// Workers) and DOMAIN-SEPARATED the same way: the message begins with a tag line no other kind's
// message can begin with (`pr-review`, `identifier-screen` and `identifier-sweep` all differ from
// it, and a pre-screen or manifest message begins with a dataset id), so a token minted for any
// other callback cannot answer for a publication review, and a review token cannot answer for
// them.
//
// The token binds the dataset, the review row and the attempt's nonce. Single-use is enforced by
// the row (`state` and `nonce`, cleared when a result is stored), not by the HMAC. It grants
// nothing beyond posting that one review's report, and joins no revocation list.

/** The first line of every publication-review message. Never shared with another token kind. */
export const PUBLICATION_REVIEW_TOKEN_DOMAIN = "publication-review";

export interface PublicationReviewCallbackPayload {
  datasetId: string;
  reviewId: number;
  nonce: string;
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodePublicationReviewCallbackPayload(payload: PublicationReviewCallbackPayload): string {
  return `${PUBLICATION_REVIEW_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.reviewId}\n${payload.nonce}`;
}

/** Sign a publication-review callback payload with HMAC-SHA256 (hex digest). */
export async function signPublicationReviewCallbackToken(
  payload: PublicationReviewCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signPublicationReviewCallbackToken: secret is required");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodePublicationReviewCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a publication-review callback token (constant-time). */
export async function verifyPublicationReviewCallbackToken(
  token: string,
  payload: PublicationReviewCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signPublicationReviewCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Metadata-quality callback HMAC tokens (ADR 0146, epic #2524 phase 1a.2)
// ============================================================================
//
// The `run-metadata-quality` workflow claims its run at /webhooks/metadata-quality-claim and posts
// its report to /webhooks/metadata-quality-result with one token. Signed with the same secret as
// every other callback (PRESCREEN_CALLBACK_SECRET) and DOMAIN-SEPARATED the same way: the message
// begins with a tag line no other kind's message can begin with (`publication-review`, `pr-review`,
// `identifier-screen`, `identifier-sweep`, `identifier-repull`, `repull-dispatch` and
// `approval-dispatch` all differ from it, and a pre-screen or manifest message begins with a dataset
// id, which is never the tag), so a token minted for any other callback cannot answer for a metadata
// check, and a metadata-check token cannot answer for them.
//
// The token binds the dataset, the version, the commit of the version's tag that the dispatch read
// (ADR 0143) and the attempt's nonce, all from the dataset row's stamps (`$.metadata_quality_*`,
// services/sweep-stamps.ts). Single use is enforced by the row (the nonce is cleared when a result
// is stored and replaced by the next dispatch), not by the HMAC. It grants nothing beyond posting that
// one run's claim and report, and joins no revocation list.
//
// The message is five lines, so no field may carry a line break; the signer refuses such a field and
// the verifier answers false for it.

/** The first line of every metadata-quality message. Never shared with another token kind. */
export const METADATA_QUALITY_TOKEN_DOMAIN = "metadata-quality";

export interface MetadataQualityCallbackPayload {
  datasetId: string;
  version: string;
  commit: string;
  nonce: string;
}

function metadataQualityHasLineBreak(payload: MetadataQualityCallbackPayload): boolean {
  return [payload.datasetId, payload.version, payload.commit, payload.nonce].some((field) =>
    /[\r\n]/.test(field),
  );
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodeMetadataQualityCallbackPayload(payload: MetadataQualityCallbackPayload): string {
  return `${METADATA_QUALITY_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.version}\n${payload.commit}\n${payload.nonce}`;
}

/** Sign a metadata-quality callback payload with HMAC-SHA256 (hex digest). */
export async function signMetadataQualityCallbackToken(
  payload: MetadataQualityCallbackPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signMetadataQualityCallbackToken: secret is required");
  }
  if (metadataQualityHasLineBreak(payload)) {
    throw new Error("signMetadataQualityCallbackToken: a field holds a line break");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeMetadataQualityCallbackPayload(payload)),
  );
  return toHex(signature);
}

/** Verify a metadata-quality callback token (constant-time). */
export async function verifyMetadataQualityCallbackToken(
  token: string,
  payload: MetadataQualityCallbackPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret || metadataQualityHasLineBreak(payload)) return false;
  const expected = await signMetadataQualityCallbackToken(payload, secret);
  return timingSafeEqual(token, expected);
}

// ============================================================================
// Approval-dispatch HMAC tokens (ADR 0105, decisions 1 to 3)
// ============================================================================
//
// A web click on Approve claims the request (`approval_requested_by`, `approval_dispatched_at`)
// and dispatches an executor, which calls `/approve` under its own key. This token is how that call
// proves it belongs to THAT claim, so the clicker is recorded as the approver for it and for no
// other caller. It travels in the dispatch `client_payload.dispatch_token`, and the executor
// presents it in the `X-Approval-Dispatch-Token` header.
//
// Signed with the same secret as every other callback (PRESCREEN_CALLBACK_SECRET) and
// DOMAIN-SEPARATED the same way: the message begins with a tag line no other kind's message can
// begin with (`identifier-screen`, `identifier-sweep`, `pr-review` and `publication-review` all
// differ from it, and a manifest or pre-screen message begins with a dataset id, which is never
// the tag), so a token minted for any other callback cannot answer for an approval, and an
// approval token cannot answer for them.
//
// There is NO stored nonce. The token is derived from the claim's own columns: the dataset, the
// request, the administrator who clicked and the instant of the claim (`approval_dispatched_at`).
// Replacing or clearing the claim therefore changes or removes what the token is checked
// against, which is the whole of its revocation: a released, taken-over or re-claimed claim
// refuses the run that held the older one. The token grants no access of its own; it only lets a
// call that already authenticated as an administrator be recorded as the one who clicked.
//
// The message is five lines, so no field may carry a line break: a dataset id of
// `nm000001\n7` would otherwise sign the same bytes as dataset `nm000001` with request 7. The
// signer refuses such a field and the verifier answers false for it.

/** The first line of every approval-dispatch message. Never shared with another token kind. */
export const APPROVAL_DISPATCH_TOKEN_DOMAIN = "approval-dispatch";

export interface ApprovalDispatchTokenPayload {
  datasetId: string;
  requestId: number;
  /** The administrator who clicked (`publication_requests.approval_requested_by`). */
  clickerId: number;
  /** The claim's instant, exactly as `approval_dispatched_at` stores it. */
  claimedAt: string;
}

/** Does any field of the payload hold a character that would move a line boundary? */
function hasLineBreak(payload: ApprovalDispatchTokenPayload): boolean {
  return [payload.datasetId, payload.requestId, payload.clickerId, payload.claimedAt].some(
    (field) => /[\r\n]/.test(String(field)),
  );
}

/** Canonical, domain-tagged payload encoding, pinned so signer and verifier agree. */
function encodeApprovalDispatchTokenPayload(payload: ApprovalDispatchTokenPayload): string {
  return `${APPROVAL_DISPATCH_TOKEN_DOMAIN}\n${payload.datasetId}\n${payload.requestId}\n${payload.clickerId}\n${payload.claimedAt}`;
}

/** Sign an approval-dispatch payload with HMAC-SHA256 (hex digest). */
export async function signApprovalDispatchToken(
  payload: ApprovalDispatchTokenPayload,
  secret: string,
): Promise<string> {
  if (!secret) {
    throw new Error("signApprovalDispatchToken: secret is required");
  }
  if (hasLineBreak(payload)) {
    throw new Error("signApprovalDispatchToken: a field holds a line break");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodeApprovalDispatchTokenPayload(payload)),
  );
  return toHex(signature);
}

/** Verify an approval-dispatch token (constant-time). */
export async function verifyApprovalDispatchToken(
  token: string,
  payload: ApprovalDispatchTokenPayload,
  secret: string,
): Promise<boolean> {
  if (!token || !secret || hasLineBreak(payload)) return false;
  const expected = await signApprovalDispatchToken(payload, secret);
  return timingSafeEqual(token, expected);
}
