/**
 * Deferred Identity and Access Management (IAM) cleanup: the record and its two admin routes (#1267).
 *
 *   GET  /admin/users/iam-cleanup              admin: open records (`?all=1` for every record)
 *   POST /admin/users/iam-cleanup/:id/resolve  owner: record that the cleanup was done by hand
 *
 * Accounts provisioned under the old per-user IAM scheme carry `users.aws_iam_username`. Revoking or
 * deleting one tries to delete the IAM user (`services/iam.ts`). When that fails the account is
 * revoked or deleted all the same, its IAM columns are nulled, and one row of `iam_cleanup_pending`
 * (migration `iam_cleanup_pending`) names the IAM user that still exists. A pending cleanup is a record, never a
 * status: `revoked` is the only revoked status the CHECK on `users.status` allows.
 *
 * NEITHER ROUTE CALLS AWS. The cleanup is retried by a person (the four `aws iam` calls in the 207
 * body of a revoke, each safe to repeat), and a resolve is that person's statement, recorded and
 * audited, verified by nobody. The account the record is about can never resolve it.
 *
 * The helpers the revoke and the delete share live here too, so the two writers classify and store
 * one way: {@link attemptIamCleanup} and {@link iamCleanupInsert}.
 *
 * Registered BEFORE registerUsersRoutes, like the duplicate report: `GET /users/:username` matches
 * `/users/iam-cleanup` too and the router takes the first handler in registration order. The same
 * trade: an account literally named `iam-cleanup` is unreachable through `GET /admin/users/:username`.
 *
 * SAFETY (the shared dev/prod users table, AGENTS.md): the list is read-only, the resolve writes two
 * columns of one row plus an audit entry, and neither emails anyone or touches GitHub, S3 or a DOI.
 */

import {
  IAM_CLEANUP_ATTESTATION,
  IAM_CLEANUP_DETAIL_MAX,
  type IamCleanupListResponse,
  type IamCleanupReason,
  type IamCleanupRecord,
  type IamCleanupResolveError,
  type IamCleanupResolveResponse,
  type IamCleanupSource,
} from "../../../../shared/contract/iam-cleanup.js";
import { applyEditWithAudit } from "../../db/audit-log";
import { ownerMiddleware } from "../../middleware/auth";
import { decrypt } from "../../services/encryption";
import { revokeUserIamAccess } from "../../services/iam";
import type { Bindings } from "../../types/bindings";
import type { AdminRouter } from "./shared";

/** What the IAM step of a revoke or a delete came to. */
export type IamCleanupOutcome =
  /** The account has no IAM user: nothing to do, nothing to record. */
  | { kind: "none" }
  /** Every step succeeded: the IAM user and its keys are gone. */
  | { kind: "cleaned"; steps: string[] }
  /** The IAM user (or part of it) still exists: one record is owed. */
  | {
      kind: "pending";
      reason: IamCleanupReason;
      iamUsername: string;
      /** What failed, safe to store, return and log (see {@link summarizeIamError}). */
      detail: string;
      steps: string[];
    };

/** True when no access key of the IAM user can still be live: S3 access through it has ended. */
export function iamKeysGone(outcome: IamCleanupOutcome): boolean {
  return outcome.kind === "cleaned" || (outcome.kind === "pending" && outcome.reason === "partial");
}

/**
 * One error of `revokeUserIamAccess`, reduced to what is safe to keep: the text ahead of the response
 * body (which step, which access key ID) and the error CODE of an IAM answer. The body itself is
 * dropped, message included, so nothing AWS or anything between here and AWS put in it reaches a
 * stored column, a response or a log.
 */
export function summarizeIamError(error: string): string {
  const bodyAt = error.indexOf("<");
  if (bodyAt === -1) return error.trim();
  // The step's own label ("Failed to delete access key AKIA..."); the IAM client repeats a shorter
  // one after it, which adds nothing.
  const head = error.slice(0, bodyAt).split(": ")[0]?.trim() ?? "";
  const code = /<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(error.slice(bodyAt))?.[1];
  return `${head}: ${code ?? "unreadable response"}`;
}

/**
 * The reason for a cleanup that reported errors. A key that could not be deleted, or a listing that
 * failed (the account may hold keys nobody saw), is `failed` whatever else succeeded: a response must
 * never say the keys are gone while one may remain. Only then is anything else `partial`.
 */
export function classifyIamErrors(errors: readonly string[]): "failed" | "partial" {
  const keyMayRemain = errors.some(
    (e) =>
      e.startsWith("Failed to delete access key") || e.startsWith("Failed to list access keys"),
  );
  return keyMayRemain ? "failed" : "partial";
}

function pendingDetail(parts: readonly string[]): string {
  return parts.join("; ").slice(0, IAM_CLEANUP_DETAIL_MAX);
}

/**
 * Try to delete an account's IAM user, and say what is left. Never throws and never writes: the
 * caller stores the record ({@link iamCleanupInsert}) with the statements that end the account.
 * Safe to repeat: every IAM call treats "no such entity" as done.
 */
export async function attemptIamCleanup(
  env: Bindings,
  account: { aws_iam_username: string | null; aws_access_key_id_encrypted: string | null },
): Promise<IamCleanupOutcome> {
  const iamUsername = account.aws_iam_username;
  if (!iamUsername) return { kind: "none" };
  const notAttempted = (detail: string): IamCleanupOutcome => ({
    kind: "pending",
    reason: "not_attempted",
    iamUsername,
    detail,
    steps: [],
  });
  if (!account.aws_access_key_id_encrypted) {
    return notAttempted(
      "The account has an IAM user and no stored access key id; AWS was not called",
    );
  }
  if (!env.ENCRYPTION_KEY) {
    return notAttempted("ENCRYPTION_KEY is not configured; AWS was not called");
  }
  let accessKeyId: string;
  try {
    accessKeyId = await decrypt(account.aws_access_key_id_encrypted, env.ENCRYPTION_KEY);
  } catch {
    // The decryption error is not kept: it describes ciphertext, and says nothing an operator needs.
    return notAttempted("The stored access key id could not be decrypted; AWS was not called");
  }
  try {
    const result = await revokeUserIamAccess(
      {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        region: env.AWS_REGION,
      },
      iamUsername,
      accessKeyId,
    );
    if (result.errors.length === 0) return { kind: "cleaned", steps: result.steps };
    return {
      kind: "pending",
      reason: classifyIamErrors(result.errors),
      iamUsername,
      detail: pendingDetail(result.errors.map(summarizeIamError)),
      steps: result.steps,
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown error";
    return {
      kind: "pending",
      reason: "threw",
      iamUsername,
      detail: `The IAM cleanup threw (${name}) before reporting a step`,
      steps: [],
    };
  }
}

/** The record of a pending cleanup, as a bound statement for the caller's batch (or to run alone). */
export function iamCleanupInsert(
  db: D1Database,
  userId: number,
  source: IamCleanupSource,
  outcome: Extract<IamCleanupOutcome, { kind: "pending" }>,
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO iam_cleanup_pending (user_id, iam_username, source, reason, detail) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(userId, outcome.iamUsername, source, outcome.reason, outcome.detail);
}

const RECORD_COLUMNS =
  "id, user_id, iam_username, source, reason, detail, created_at, resolved_at, resolved_by";

export function registerIamCleanupRoutes(admin: AdminRouter) {
  admin.get("/users/iam-cleanup", async (c) => {
    const db = c.env.DB;
    const all = c.req.query("all") === "1";
    const rows = await db
      .prepare(
        `SELECT ${RECORD_COLUMNS} FROM iam_cleanup_pending
         ${all ? "" : "WHERE resolved_at IS NULL"}
         ORDER BY created_at, id`,
      )
      .all<IamCleanupRecord>();
    const open = await db
      .prepare("SELECT COUNT(*) AS n FROM iam_cleanup_pending WHERE resolved_at IS NULL")
      .first<{ n: number }>();
    const body: IamCleanupListResponse = { records: rows.results ?? [], open: open?.n ?? 0 };
    return c.json(body);
  });

  admin.post("/users/iam-cleanup/:id/resolve", ownerMiddleware, async (c) => {
    const db = c.env.DB;
    const owner = c.get("user");
    const refuse = (
      error: IamCleanupResolveError,
      message: string,
      status: 400 | 403 | 404 | 409,
    ) => c.json({ error, message }, status);

    const raw = c.req.param("id");
    const id = /^[1-9][0-9]{0,14}$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
    if (!Number.isInteger(id)) return refuse("invalid_id", "Invalid record id", 400);

    const select = `SELECT ${RECORD_COLUMNS} FROM iam_cleanup_pending WHERE id = ?`;
    const record = await db.prepare(select).bind(id).first<IamCleanupRecord>();
    if (!record) return refuse("not_found", "No such IAM cleanup record", 404);
    // A resolve is a statement that someone's leftover AWS access is gone. The person it is about
    // is the one person who must not be the one to say so.
    if (record.user_id === owner.id) {
      return refuse(
        "own_record",
        "This record is about your own account; another owner has to resolve it",
        403,
      );
    }
    if (record.resolved_at !== null) {
      return refuse("already_resolved", "This IAM cleanup record is already resolved", 409);
    }

    // The guard is in the statement, not only in the read above: of two resolves that both read an
    // open record, one changes the row and the other changes nothing, writes no audit row and is 409.
    const applied = await applyEditWithAudit(
      db,
      db
        .prepare(
          `UPDATE iam_cleanup_pending SET resolved_at = datetime('now'), resolved_by = ?
           WHERE id = ? AND resolved_at IS NULL`,
        )
        .bind(owner.id, id),
      {
        userId: owner.id,
        action: "iam_cleanup_resolved",
        resourceType: "iam_cleanup",
        resourceId: String(id),
        details: JSON.stringify({
          attested_by_id: owner.id,
          account_id: record.user_id,
          iam_username: record.iam_username,
          source: record.source,
          reason: record.reason,
          attestation: IAM_CLEANUP_ATTESTATION,
          verified_in_aws: false,
        }),
      },
    );
    if (!applied) {
      return refuse("already_resolved", "This IAM cleanup record is already resolved", 409);
    }
    const resolved = await db.prepare(select).bind(id).first<IamCleanupRecord>();
    if (!resolved) return refuse("not_found", "No such IAM cleanup record", 404);
    const body: IamCleanupResolveResponse = {
      resolved: true,
      record: resolved,
      attestation: IAM_CLEANUP_ATTESTATION,
      verified_in_aws: false,
    };
    return c.json(body);
  });
}
