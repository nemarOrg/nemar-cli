import { screenGate } from "../../../shared/identifier-screen-report.js";
import { auditLogStatement } from "../db/audit-log";
import { type Bindings, hasRole, parseRole } from "../types/bindings";
import { isActiveAccountStatus } from "./account-tier";
import { getDatasetsAuth } from "./github-auth";
import { signApprovalDispatchToken, verifyApprovalDispatchToken } from "./github/callback-tokens";
import {
  type ApprovalDispatchEnvironment,
  DispatchRejectedError,
  triggerApprovePublication,
} from "./github/dispatch";
import { readStoredState, recordScreenAcknowledgment, verifyScreenHead } from "./identifier-screen";
import { type ReviewGateResult, recordApprovalOverride } from "./publication-review-gate";
import { errorMessage } from "./repo-metadata";

/**
 * The lease behind a web-launched approval (ADR 0080).
 *
 * A run is "in flight" while something is still driving it, and the database
 * has no heartbeat for that other than two timestamps: `approval_dispatched_at`
 * (set when the dispatch route claims the request) and `updated_at` (bumped by
 * every call to `/approve`, which is every batch of the caller's S3 Object Lock
 * loop and every step the orchestrator records). The run counts as live for
 * {@link APPROVAL_LEASE_MINUTES} after its last sign of life, and the lease
 * simply lapses once the signs stop, which is the only way a crashed or
 * cancelled executor can release it.
 *
 * ONE predicate, three readers. The dispatch route claims with it (a second click,
 * or a second admin, must not start a second run beside the first), the list
 * route reports it as `approval_in_flight`, so a page never offers a button the
 * route would refuse, and the deny route refuses a request it says is in flight
 * (a denial would overwrite a run that is still writing). Clients must not
 * hard-code the minutes: they read the boolean. That is why this is SQL rather
 * than a function over a row: the claim has to be one atomic conditional UPDATE,
 * and a TypeScript copy for the list would be a second statement of the same
 * rule free to drift from the first.
 *
 * Two clauses, because there are two ways to run an approval:
 *
 *   1. dispatched within the lease. The executor may not have made its first
 *      `/approve` call yet (a queued runner), so `updated_at` alone would call
 *      a freshly dispatched run idle.
 *   2. `approving` with a fresh `updated_at`. A terminal approval never sets
 *      `approval_dispatched_at`, so without this clause the web could start a
 *      second run beside a person's own.
 *
 * Both are limited to a request that can still run (`requested` or `approving`):
 * a `published`, `denied` or `blocked` row has no run to protect, and a row
 * published a minute after its dispatch must not read as in flight.
 *
 * A FAILED run is the exception to "live for the whole lease". The orchestrator
 * records a step's failure in `last_error` and answers 500; the caller then
 * either gives up or retries. Treating the failure as "still running" for the
 * rest of the lease would hold a dead run for up to fifteen minutes. But
 * treating it as stopped AT ONCE would be wrong too: the CLI retries a failed
 * step after a fixed wait (`APPROVE_RETRY_DELAY_MS`, 10 seconds, up to five
 * times), and an executor launched in that wait would run beside the retry that
 * is about to start. So a failed run stays in flight for
 * {@link FAILED_RUN_GRACE_SECONDS}, comfortably longer than that wait, and is
 * stalled after it. A retry clears `last_error` as it starts (the orchestrator's
 * request-start UPDATE) and so is in flight again at once, and so is a fresh
 * dispatch (the claim clears it): the previous attempt's error is history.
 */

/** How long a run stays "in flight" after its last sign of life. */
export const APPROVAL_LEASE_MINUTES = 15;

/**
 * How long a run that recorded an error stays in flight after recording it.
 * Must outlast the CLI's wait between attempts; a test binds it to
 * `APPROVE_RETRY_DELAY_MS` so the two cannot drift apart.
 */
export const FAILED_RUN_GRACE_SECONDS = 60;

/**
 * SQL boolean expression: this `publication_requests` row's lease is live, by
 * time alone (the two clauses above), ignoring whether the run has failed.
 * `columnPrefix` qualifies the columns (`"pr."` in a join, `""` in an UPDATE's
 * WHERE). The interpolated value is a module constant, never input.
 *
 * Used where "is anything still associated with this request" is the question
 * rather than "is it running right now": the dispatch token's check
 * ({@link checkApprovalDispatchToken}), which must keep naming the admin who
 * clicked across a failed step's retries.
 */
export function approvalLeaseLiveSql(columnPrefix = ""): string {
  const p = columnPrefix;
  const since = `datetime('now', '-${APPROVAL_LEASE_MINUTES} minutes')`;
  return `(${p}status IN ('requested', 'approving') AND (
      (${p}approval_dispatched_at IS NOT NULL AND ${p}approval_dispatched_at >= ${since})
      OR (${p}status = 'approving' AND ${p}updated_at >= ${since})
    ))`;
}

/**
 * SQL boolean expression: this row has a live approval run RIGHT NOW. The
 * lease is live, and the run has not failed more than
 * {@link FAILED_RUN_GRACE_SECONDS} ago. This is what the dispatch claim and the
 * list route's `approval_in_flight` read.
 */
export function approvalInFlightSql(columnPrefix = ""): string {
  const p = columnPrefix;
  const failedBefore = `datetime('now', '-${FAILED_RUN_GRACE_SECONDS} seconds')`;
  return `(${approvalLeaseLiveSql(p)} AND (${p}last_error IS NULL OR ${p}updated_at >= ${failedBefore}))`;
}

/** The statuses of a request that is still open (not yet published or denied). */
export const OPEN_REQUEST_STATUSES_SQL = "('requested', 'approving', 'blocked')";

/**
 * The newest request an approval could act on, for one dataset. The orchestrator
 * (`runPublicationApproval`) and the dispatch route both read it, and it must be
 * the SAME row: the executor's `/approve` call picks its request with this, so a
 * dispatch that claimed a different row would put the clicking admin on a
 * request the run never touches. `blocked` is included because `/approve` acts
 * on it; the dispatch route then refuses it separately. Selected columns are the
 * caller's: this is only the WHERE / ORDER tail, bound with the dataset id.
 */
export const ACTIVE_REQUEST_TAIL_SQL = `FROM publication_requests
   WHERE dataset_id = ? AND status IN ${OPEN_REQUEST_STATUSES_SQL}
   ORDER BY requested_at DESC LIMIT 1`;

/**
 * The SET fragment that clears a web approval's claim (`approval_requested_by`,
 * `approval_dispatched_at`). Every statement that ends a claim spells it from here, so the day a
 * claim gains a column there is one place to add it and no statement that clears half of it.
 * It carries no trailing comma: write `SET ${APPROVAL_CLAIM_CLEAR_SQL}, other = ?` or end the
 * SET with it.
 */
export const APPROVAL_CLAIM_CLEAR_SQL =
  "approval_requested_by = NULL, approval_dispatched_at = NULL";

/** Who a publication is recorded as approved by. */
export interface Approver {
  id: number;
  username: string;
}

/**
 * The approver of a run: the admin who clicked Approve on the website when this call proves it
 * belongs to that click, otherwise the account calling `/approve`.
 *
 * Attribution forks on purpose (ADR 0080; ADR 0105, decision 4 for what it forks on). An executor
 * authenticates with its own service key, so without this the `approved_by` column and the
 * `dataset_published` audit row would name the bot for every web approval. A terminal approval
 * carries no token, so it falls through to the caller and behaves exactly as it always has; the
 * caller is the person.
 *
 * The proof is the dispatch token (#1604, ADR 0105 decisions 1 to 4): `proof` is the answer of
 * {@link checkApprovalDispatchToken}, and only its `valid` variant, a call that presented the token
 * of THIS claim of THIS request while its lease is live, carries the clicker (`clickerId`, read from
 * the claim the token was verified against, so a valid proof with no clicker cannot be built). The
 * fork is on the proof and not on the lease, so a
 * person who runs `/approve` at a terminal inside a web run's live lease is recorded as themselves
 * (and takes the claim over, at the mark), where the lease alone used to record them as the
 * clicker. A call whose token does not verify never reaches here: the caller answers 409 first.
 * The check is made at the TOP of `/approve`, before the request-start UPDATE bumps the heartbeat,
 * and reads the time-only lease (`approvalLeaseLiveSql`), so every batch call of a long web run and
 * the retry of a failed step still resolve to the clicker.
 *
 * A clicker whose account row is gone, who is no longer an active admin, or who has been deleted
 * falls back to the caller rather than failing a publication that is already underway; the dispatch
 * left its own audit row naming the clicker by id. The token authorizes nothing and joins no
 * revocation list for exactly this reason: this re-check, at each use, is what keeps a clicker's
 * ended access from being recorded as an approval.
 */
export async function resolveApprover(
  db: D1Database,
  proof: Exclude<ApprovalDispatchTokenCheck, { kind: "refused" }>,
  caller: Approver,
): Promise<Approver> {
  if (proof.kind !== "valid") return caller;
  const clicker = await db
    .prepare("SELECT id, username, email, role, status, deleted_at FROM users WHERE id = ?")
    .bind(proof.clickerId)
    .first<{
      id: number;
      username: string | null;
      email: string;
      role: string | null;
      status: string;
      deleted_at: string | null;
    }>();
  if (!clicker) return caller;
  // A clicker who has since been demoted, revoked or deleted must not be
  // recorded as the approver of a run that carries on after their access ended:
  // the executing key is who actually finished it, and the dispatch left its own
  // audit row naming the clicker by id.
  if (clicker.deleted_at !== null || !isActiveAccountStatus(clicker.status)) return caller;
  const role = parseRole(clicker.role, clicker.username ?? undefined);
  if (role === null || !hasRole(role, "admin")) return caller;
  // Web-only accounts may have no username yet; the address still names them.
  return { id: clicker.id, username: clicker.username || clicker.email };
}

/** Why a presented dispatch token was refused. */
export type ApprovalDispatchRefusal = "dispatch_superseded" | "dispatch_expired";

/** What {@link checkApprovalDispatchToken} found. */
export type ApprovalDispatchTokenCheck =
  | { kind: "absent" }
  /**
   * The token is the claim's own. `clickerId` and `claimedAt` are the claim's columns the token
   * was verified against: the administrator who clicked, and the instant that click claimed the
   * request. The caller attributes the run to the first and binds its mark to the second, so
   * there is no bare "valid" beside nullable columns to get out of step.
   */
  | { kind: "valid"; clickerId: number; claimedAt: string }
  | { kind: "refused"; code: ApprovalDispatchRefusal };

/** The columns of a `publication_requests` row that a dispatch token is checked against. */
export interface ApprovalClaimRow {
  dataset_id: string;
  id: number;
  approval_requested_by: number | null;
  approval_dispatched_at: string | null;
  /**
   * {@link approvalLeaseLiveSql} read in the SAME statement as the row, before the call's own
   * heartbeat bump: 1 when the claim's lease is live by time alone. Compared with 1, so anything
   * else (0, NULL from a missing column) is a lapsed lease.
   */
  approval_lease_live: number | null;
}

const SUPERSEDED: ApprovalDispatchTokenCheck = { kind: "refused", code: "dispatch_superseded" };
const EXPIRED: ApprovalDispatchTokenCheck = { kind: "refused", code: "dispatch_expired" };

/**
 * Does this `/approve` call carry the token of the claim on the request it is about to act on?
 *
 * The token is derived from the claim's own columns (`signApprovalDispatchToken`), so presenting
 * one that verifies means the call was dispatched by THIS click of THIS request (ADR 0105,
 * decisions 1 and 4). The rules, in this order, each deciding before the next is read:
 *
 *   1. No header, or an empty or blank one: `absent`. The caller is a person at a terminal (or an
 *      executor that predates the token), and is recorded as itself.
 *   2. No secret on the Worker, no claim on the row, or a MAC that does not match: `superseded`.
 *      The claim is gone (released, taken over, or denied), was replaced by a newer click, belongs
 *      to another request or clicker, or the token is not one. A Worker that cannot check a token
 *      is never one that honors it.
 *   3. A MAC that matches while the lease has lapsed: `expired`. The run sat quiet past its
 *      lease, so a click made long ago is not honored for work that happens now; clicking again
 *      claims afresh. Asked only AFTER the MAC, so a stranger learns nothing about a lease.
 *   4. Otherwise `valid`, carrying the claim's clicker and instant: rule 2 has already refused a
 *      claim with either column null, so a `valid` answer cannot lack them.
 *
 * A `refused` call must change nothing: the caller answers 409 with the code before any write.
 * The lease read is the time-only one (`approvalLeaseLiveSql`), not the failure-aware in-flight
 * predicate, so the retry of a failed step stays attributed to the clicker.
 */
export async function checkApprovalDispatchToken(
  env: Pick<Bindings, "PRESCREEN_CALLBACK_SECRET">,
  row: ApprovalClaimRow,
  token: string | null | undefined,
): Promise<ApprovalDispatchTokenCheck> {
  const presented = token?.trim();
  if (!presented) return { kind: "absent" };
  const secret = env.PRESCREEN_CALLBACK_SECRET;
  if (!secret || row.approval_requested_by === null || row.approval_dispatched_at === null) {
    return SUPERSEDED;
  }
  const matches = await verifyApprovalDispatchToken(
    presented,
    {
      datasetId: row.dataset_id,
      requestId: row.id,
      clickerId: row.approval_requested_by,
      claimedAt: row.approval_dispatched_at,
    },
    secret,
  );
  if (!matches) return SUPERSEDED;
  if (row.approval_lease_live !== 1) return EXPIRED;
  return {
    kind: "valid",
    clickerId: row.approval_requested_by,
    claimedAt: row.approval_dispatched_at,
  };
}

/** The request an approval run is dispatched for, as `approve-dispatch` read it before its gates. */
export interface DispatchableRequest {
  id: number;
  status: string;
  last_error: string | null;
  updated_at: string;
  identifier_screen_status: string | null;
  identifier_screen_report: string | null;
  identifier_screen_ack_at: string | null;
  identifier_screen_ack_by: number | null;
}

/** An answer of the dispatch, shaped for the route: the HTTP status and its JSON body. */
export interface DispatchAnswer {
  status: 202 | 404 | 409 | 502;
  body: Record<string, unknown>;
}

/**
 * Claim a request for a web approval and hand the run to the executor (ADR 0080): the claim, the
 * dispatch token, the identifier screen's head check, the record of the screen's acknowledgment
 * and of the review's override, the `repository_dispatch` and, for a dispatch that was definitely
 * not sent, the release of the claim. `POST /admin/publish/:id/approve-dispatch` calls it after its
 * own state gates (screen and review, which read no GitHub and write nothing), and so does the
 * server's release of a held import (`import-release.ts`, ADR 0152), with the account the release
 * attributes the run to as `clicker`. One body of code, so the two cannot disagree about the lease,
 * the token or what a failure releases.
 *
 * `gated` says the request has not started publishing, so the head check runs and the
 * acknowledgment (`acknowledgment`, only when the screen asks for one) and the override the review
 * gate asked to record (`review`) are recorded once it passes. `auditDetails` is added to the
 * `approval_dispatched` and `approval_dispatch_unconfirmed` audit rows.
 *
 * Never throws for a failure it can name: each is an answer (the codes are the route's, see its
 * docblock). A throw it cannot name before the dispatch releases the claim and propagates.
 */
export async function claimAndDispatchApproval(
  env: Bindings,
  args: {
    datasetId: string;
    request: DispatchableRequest;
    clicker: { id: number };
    resume: boolean;
    gated: boolean;
    environment: ApprovalDispatchEnvironment;
    acknowledgment?: string;
    review: ReviewGateResult;
    auditDetails?: Record<string, unknown>;
  },
): Promise<DispatchAnswer> {
  const { datasetId, request, clicker, resume, gated, environment, acknowledgment, review } = args;
  const db = env.DB;

  // The claim's token is signed with the callback secret, and the claim is made only when there is
  // one to sign with: a click that cannot be given a token would dispatch a run that is refused
  // at its first call (a token that cannot be checked is never honored) or recorded as the
  // executor's own act, which is exactly what the website's Approve button must not do. So the
  // misconfiguration is answered here, before anything is claimed or sent, and says not to retry.
  const signingSecret = env.PRESCREEN_CALLBACK_SECRET;
  if (!signingSecret) {
    console.error(`[approve-dispatch] no signing secret configured for ${datasetId}`);
    return {
      status: 502,
      body: {
        error: "dispatch_unconfigured",
        message:
          "This server has no secret configured to sign web approvals, so an approval cannot be dispatched from the web. Retrying will not help. Approve from a terminal, and ask an administrator to fix the configuration.",
      },
    };
  }

  // One conditional UPDATE is the claim: D1 runs it atomically, so two
  // simultaneous clicks cannot both see the row idle. `updated_at` is left
  // alone on purpose. It is the orchestrator's progress heartbeat, and
  // bumping it here would make a failed dispatch read as a live run for the
  // whole lease on an `approving` row.
  //
  // `last_error` is cleared: a new attempt begins, and the previous attempt's
  // error is history. It has to be cleared HERE and not only when `/approve`
  // starts, because a failed run's error would otherwise sit on the row
  // between the claim and the executor's first call, and the predicate would
  // read the freshly dispatched run as failed and let a second click through.
  // The release below puts it back if nothing was sent.
  //
  // `RETURNING` hands back the claim's instant exactly as the row now stores it
  // (`datetime('now')`, a string at one second): the token is signed over THAT value, never a
  // recomputed one, because the executor's calls and the release endpoint verify it against the
  // stored column. No row back is a lost claim.
  const claimed = await db
    .prepare(
      `UPDATE publication_requests
         SET approval_requested_by = ?, approval_dispatched_at = datetime('now'),
             last_error = NULL
       WHERE id = ? AND status IN ('requested', 'approving') AND NOT ${approvalInFlightSql()}
       RETURNING approval_dispatched_at AS claimed_at`,
    )
    .bind(clicker.id, request.id)
    .first<{ claimed_at: string }>();

  if (!claimed) {
    // The claim refuses for two different reasons, and the page must be told
    // the true one. A run may be live (the lease), or the request may have
    // stopped being one that can run in the moments since it was read here:
    // approved by someone else, denied, or blocked. "Already running" for a
    // request that is already published would send the admin looking for a
    // run that does not exist.
    const now = await db
      .prepare("SELECT status FROM publication_requests WHERE id = ?")
      .bind(request.id)
      .first<{ status: string }>();
    if (!now || now.status === "published" || now.status === "denied") {
      return {
        status: 404,
        body: { error: "not_found", message: "No active publication request found" },
      };
    }
    if (now.status === "blocked") {
      return {
        status: 409,
        body: {
          error: "not_dispatchable",
          message:
            "This request is blocked. Resolve the block before dispatching an approval, or approve it from a terminal.",
        },
      };
    }
    return {
      status: 409,
      body: {
        error: "already_in_flight",
        message: "An approval is already running for this dataset.",
      },
    };
  }
  const claimedAt = claimed.claimed_at;

  // Release the claim so the admin can try again at once rather than wait out
  // the lease. Only ever done for a failure that is DEFINITELY "not sent", so
  // the row goes back to how it was. `AND approval_requested_by = ?` and
  // `AND approval_dispatched_at = ?` make it clear only THIS click's claim: a claim another
  // click made in the meantime, even the same administrator's a moment later, has another
  // instant and another token, and is never undone by this click's failure. The error the claim
  // cleared is restored only while `updated_at` still holds the value read
  // before the claim: `/approve` bumps it as it starts, so a changed `updated_at` means a
  // run began in the meantime (a person's terminal), and restoring the old
  // error over its fresh state would make that live run read as failed after
  // the grace window. If even the release fails the lease lapses by itself,
  // which errs toward refusing a retry, never toward a second run.
  const releaseClaim = async (): Promise<void> => {
    try {
      await db
        .prepare(
          `UPDATE publication_requests
             SET ${APPROVAL_CLAIM_CLEAR_SQL},
                 last_error = CASE WHEN updated_at = ? THEN COALESCE(last_error, ?)
                                   ELSE last_error END
           WHERE id = ? AND approval_requested_by = ? AND approval_dispatched_at = ?`,
        )
        .bind(request.updated_at, request.last_error, request.id, clicker.id, claimedAt)
        .run();
    } catch (releaseErr) {
      console.error(
        `[approve-dispatch] could not release the claim on request ${request.id}:`,
        errorMessage(releaseErr),
      );
    }
  };

  const notStarted: DispatchAnswer = {
    status: 502,
    body: {
      error: "dispatch_failed",
      message: "The approval could not be started. Nothing was changed; try again.",
    },
  };

  // Everything from here to the dispatch can throw (a database fault on an acknowledgment or
  // override write, a lookup that rejects): the claim is released on every such exit, so a
  // click that was never sent does not hold the lease for fifteen minutes. From the moment
  // the dispatch is attempted the claim is kept on any throw, because the event may already be
  // queued and releasing would let a second click start a second run beside it.
  let dispatchAttempted = false;
  try {
    // The token the executor presents on every `/approve` call of this run: a MAC over this
    // claim's dataset, request, clicker and instant (#1604, ADR 0105 decision 1). It is handed to
    // the dispatch and to nothing else: never logged, audited, listed or answered. A claim that
    // cannot be signed (the signer refuses a field that holds a line break) was not sent, so it is
    // released.
    let dispatchToken: string;
    try {
      dispatchToken = await signApprovalDispatchToken(
        { datasetId, requestId: request.id, clickerId: clicker.id, claimedAt },
        signingSecret,
      );
    } catch (err) {
      console.error(
        `[approve-dispatch] could not sign the dispatch token for ${datasetId}:`,
        errorMessage(err),
      );
      await releaseClaim();
      return notStarted;
    }

    // 1. A credential. Absent entirely is a configuration fault that retrying
    // cannot fix, so it has its own code; failing to MINT one (an App token
    // request GitHub refused) is transient and is an ordinary failed dispatch.
    // Neither sent anything, so both release.
    let auth: ReturnType<typeof getDatasetsAuth>;
    try {
      auth = getDatasetsAuth(env);
    } catch (err) {
      console.error(`[approve-dispatch] no GitHub credential for ${datasetId}:`, errorMessage(err));
      await releaseClaim();
      return {
        status: 502,
        body: {
          error: "dispatch_unconfigured",
          message:
            "This server has no GitHub credential configured, so an approval cannot be dispatched from the web. Retrying will not help. Approve from a terminal, and ask an administrator to fix the configuration.",
        },
      };
    }
    let pat: string;
    try {
      pat = auth.kind === "app" ? await auth.getToken() : auth.token;
    } catch (err) {
      console.error(
        `[approve-dispatch] could not obtain a GitHub token for ${datasetId}:`,
        errorMessage(err),
      );
      await releaseClaim();
      return notStarted;
    }

    // The identifier screen, content half (epic #1610 phase 4): the screened
    // commit must still be `main`, and a lookup that fails refuses (fail
    // closed). Nothing has been sent, so a refusal releases the claim. A
    // reason given for a screen that needs one is recorded only once this has
    // passed, so it attaches to the verdict the admin was shown.
    if (gated) {
      const headGate = await verifyScreenHead(env, datasetId, request, pat);
      if (!headGate.ok) {
        await releaseClaim();
        return { status: 409, body: { ...headGate.refusal } };
      }
      if (
        acknowledgment !== undefined &&
        screenGate(readStoredState(request.identifier_screen_status)) === "acknowledge"
      ) {
        const recorded = await recordScreenAcknowledgment(db, {
          requestId: request.id,
          datasetId,
          adminUserId: clicker.id,
          reason: acknowledgment,
          state: request.identifier_screen_status as string,
        });
        if (!recorded) {
          await releaseClaim();
          return {
            status: 409,
            body: {
              error: "identifier_screen_not_clear",
              gate: "wait",
              headline: "Identifier screen: changed",
              message:
                "The identifier screen's result changed while this approval was being checked. Read it again before approving.",
            },
          };
        }
      }
      // The override the review gate asked to record, last, now that the screened commit
      // is still `main`: it attaches to content that is still the content being published,
      // and is recorded only after every gate has passed. It can remain on its row, bound to
      // that review, those reasons and its approver, when the dispatch then fails or goes
      // unconfirmed. The screen's acknowledgment above was recorded when its own check passed
      // and does not depend on this one. Still before the dispatch, so the executor's run
      // finds it on the row. A row that moved since the gate read it refuses, and nothing has
      // been sent.
      if (review.ok && review.state === "enforced" && review.record !== null) {
        const recorded = await recordApprovalOverride(env, {
          requestId: request.id,
          datasetId,
          approverId: clicker.id,
          via: "approve-dispatch",
          outcome: review.outcome,
          headSha: review.headSha,
          record: review.record,
        });
        if (!recorded.ok) {
          await releaseClaim();
          return { status: 409, body: { ...recorded.body } };
        }
      }
    }

    // The audit row for this click's dispatch. A missing row must never change
    // what the admin is told about a run, so a failed write is only logged.
    const audit = async (action: string, extra: Record<string, unknown> = {}): Promise<void> => {
      try {
        await auditLogStatement(db, {
          userId: clicker.id,
          action,
          resourceType: "dataset",
          resourceId: datasetId,
          details: JSON.stringify({
            request_id: request.id,
            resume,
            environment,
            ...args.auditDetails,
            ...extra,
          }),
        }).run();
      } catch (auditErr) {
        console.error(
          `[approve-dispatch] audit write failed (${action}) for ${datasetId}:`,
          errorMessage(auditErr),
        );
      }
    };

    // 2. The dispatch itself. GitHub refusing the request (a 4xx) means nothing
    // was sent: release. Anything else means UNKNOWN: a dropped connection, a
    // timeout, or a 5xx from GitHub's edge, any of which can follow an event that
    // was already queued. Releasing then would let the next click start a second
    // run beside it. KEEP the lease; it lapses on its own if nothing started, and
    // the audit row records that a run may exist that the lease alone would not
    // explain.
    dispatchAttempted = true;
    try {
      await triggerApprovePublication(
        datasetId,
        request.id,
        resume,
        environment,
        pat,
        dispatchToken,
      );
    } catch (err) {
      console.error(`[approve-dispatch] dispatch failed for ${datasetId}:`, errorMessage(err));
      if (err instanceof DispatchRejectedError && err.definitelyNotSent) {
        await releaseClaim();
        return notStarted;
      }
      await audit("approval_dispatch_unconfirmed", {
        // The status only: never GitHub's body, which the error text carries.
        reason: err instanceof DispatchRejectedError ? `http_${err.httpStatus}` : "no_answer",
      });
      return {
        status: 502,
        body: {
          error: "dispatch_unconfirmed",
          message:
            "GitHub did not confirm the request. It may have started; check again in a few minutes before trying again.",
        },
      };
    }

    // The run is already launched; a missing audit row must not report the
    // launch as failed (`audit` only logs).
    await audit("approval_dispatched");

    return {
      status: 202,
      body: { status: "dispatched", dataset_id: datasetId, request_id: request.id, resume },
    };
  } catch (err) {
    if (!dispatchAttempted) {
      console.error(
        `[approve-dispatch] an unexpected failure after the claim on request ${request.id}:`,
        errorMessage(err),
      );
      await releaseClaim();
    }
    throw err;
  }
}
