/**
 * Revoking an account that still has an Identity and Access Management (IAM) user (#1267).
 *
 * Real engine throughout: bun:sqlite behind realD1 with every migration applied, the real admin
 * router with a real hashed key, the real `revokeUserIamAccess`, and IAM columns encrypted by the
 * real `encrypt` under the test key. The one thing replaced is the network peer: IAM is a local
 * stand-in (`helpers/iam-standin.ts`) reached through the `NEMAR_IAM_API_URL` override, so no
 * request leaves this machine. RESEND_API_KEY is unset with ENVIRONMENT "test", so the revocation
 * mail is refused before any network call, and the target holds no dataset, so GitHub is not called.
 *
 * What it holds: a failed IAM cleanup never stops the revocation and is never lost. The account is
 * `revoked` (the only revoked status the CHECK of migration 0026 allows), its sessions are ended,
 * and one open row of `iam_cleanup_pending` names the IAM user that still exists. The owner-only
 * delete records the same way, and the two admin routes over the records are driven by role.
 *
 * `threw` has no case here: `revokeUserIamAccess` catches every step's error itself, so nothing a
 * network peer does makes it throw (a dropped connection is four failed steps, `failed`). The reason
 * exists for the defensive catch only, and reaching it would take replacing the function under test.
 *
 * After EVERY case two things are checked: no account carries a status outside the CHECK list, and
 * nothing sensitive (the marker the stand-in plants in its error bodies, either secret key, a request
 * signature) reached a response, a log line, a record or an audit row.
 */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import {
  IAM_CLEANUP_ATTESTATION,
  iamCleanupListResponseSchema,
  iamCleanupResolveResponseSchema,
} from "../../shared/contract/iam-cleanup.js";
import { adminRoutes } from "../src/routes/admin";
import { encrypt } from "../src/services/encryption";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1, wrapD1 } from "./helpers/d1";
import { IAM_STANDIN_MARKER, type IamStandin, startIamStandin } from "./helpers/iam-standin";

const ADMIN_KEY = "iam-cleanup-admin-key-0123456789abcdef0123456789abcd";
const OWNER_KEY = "iam-cleanup-owner-key-0123456789abcdef0123456789abcd";
const ENCRYPTION_KEY = "iam-cleanup-test-encryption-key-0123456789";
const IAM_USER = "nemar-user-iamtarget";
const KEY_ID = "AKIASTANDINKEY000001";
const EXTRA_KEY_ID = "AKIASTANDINKEY000002";
// Not credentials: the stand-in never checks a signature. Distinct strings, so a leak is findable.
const OWNER_SECRET = "standin-owner-secret-not-a-credential";
const USER_SECRET = "standin-user-secret-not-a-credential";
/** What must never reach a response, a log line, a record or an audit row. */
const NEVER_STORED_OR_SHOWN = [IAM_STANDIN_MARKER, OWNER_SECRET, USER_SECRET, "AWS4-HMAC-SHA256"];
/** The statuses the CHECK of migration 0026 allows. */
const ALLOWED_STATUSES = ["pending", "verified", "approved", "revoked"];

let db: Database;
let d1: D1Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let iam: IamStandin;
let ownerId: number;
/** Every response body and every console line of the case, for the leak check. */
let shown: string[];
let consoleSpies: Array<{ mockRestore(): void }>;

function env(): Bindings {
  return {
    DB: d1,
    ENVIRONMENT: "test",
    RESEND_API_KEY: "",
    ENCRYPTION_KEY,
    AWS_ACCESS_KEY_ID: "AKIASTANDINOWNER0000",
    AWS_SECRET_ACCESS_KEY: OWNER_SECRET,
    AWS_REGION: "us-east-2",
  } as Bindings;
}

async function seedOperator(username: string, role: "admin" | "owner", key: string) {
  db.query(
    `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified)
     VALUES (?, ?, 'x', NULL, 'approved', ?, 1)`,
  ).run(username, `${username}@nemar.test`, role);
  const u = db
    .query<{ id: number }, [string]>("SELECT id FROM users WHERE username = ?")
    .get(username);
  if (!u) throw new Error("seed: operator insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(key),
    key.slice(0, 8),
  );
  return u.id;
}

/**
 * An approved account with a key, a web session and, unless `iam` is false, IAM columns.
 * `keyIdCiphertext: null` seeds an IAM user with no stored key id.
 */
async function seedTarget(
  opts: { iam?: boolean; keyIdCiphertext?: string | null } = {},
): Promise<number> {
  const withIam = opts.iam ?? true;
  const keyId =
    opts.keyIdCiphertext === undefined
      ? await encrypt(KEY_ID, ENCRYPTION_KEY)
      : opts.keyIdCiphertext;
  db.query(
    `INSERT INTO users
       (username, email, password_hash, github_username, status, role, email_verified,
        aws_iam_username, aws_access_key_id_encrypted, aws_secret_access_key_encrypted)
     VALUES ('iamtarget', 'iamtarget@nemar.test', 'x', NULL, 'approved', 'member', 1, ?, ?, ?)`,
  ).run(
    withIam ? IAM_USER : null,
    withIam ? keyId : null,
    withIam ? await encrypt(USER_SECRET, ENCRYPTION_KEY) : null,
  );
  const u = db.query<{ id: number }, []>("SELECT id FROM users WHERE username='iamtarget'").get();
  if (!u) throw new Error("seed: target insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey("iam-cleanup-target-key-0123456789abcdef0123456789abc"),
    "iam-clea",
  );
  db.query(
    `INSERT INTO web_sessions (user_id, cookie_id_hash, expires_at, scope)
     VALUES (?, 'iam-cleanup-session', datetime('now', '+1 hour'), 'app')`,
  ).run(u.id);
  return u.id;
}

async function call(method: string, path: string, key = ADMIN_KEY) {
  const res = await app.request(
    path,
    { method, headers: { Authorization: `Bearer ${key}` } },
    env(),
  );
  const text = await res.text();
  shown.push(text);
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the route answered.
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    // A non-JSON answer stays null; the status assertion of the case reports it.
  }
  return { status: res.status, body };
}

const post = (path: string, key = ADMIN_KEY) => call("POST", path, key);

interface TargetState {
  status: string;
  deleted: boolean;
  aws_iam_username: string | null;
  aws_access_key_id_encrypted: string | null;
  aws_secret_access_key_encrypted: string | null;
  liveTokens: number;
  liveSessions: number;
}

function state(id: number): TargetState {
  const row = db
    .query<
      Omit<TargetState, "liveTokens" | "liveSessions" | "deleted"> & { deleted_at: string | null },
      [number]
    >(
      `SELECT status, deleted_at, aws_iam_username, aws_access_key_id_encrypted,
              aws_secret_access_key_encrypted
       FROM users WHERE id = ?`,
    )
    .get(id);
  if (!row) throw new Error("target row missing");
  const count = (table: string) =>
    db
      .query<{ n: number }, [number]>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND revoked_at IS NULL`,
      )
      .get(id)?.n ?? -1;
  const { deleted_at, ...rest } = row;
  return {
    ...rest,
    deleted: deleted_at !== null,
    liveTokens: count("tokens"),
    liveSessions: count("web_sessions"),
  };
}

interface PendingRow {
  id: number;
  user_id: number;
  iam_username: string;
  source: string;
  reason: string;
  detail: string | null;
  resolved_at: string | null;
  resolved_by: number | null;
}

function pending(): PendingRow[] {
  return db
    .query<PendingRow, []>(
      `SELECT id, user_id, iam_username, source, reason, detail, resolved_at, resolved_by
       FROM iam_cleanup_pending ORDER BY id`,
    )
    .all();
}

const reasons = () => pending().map((r) => [r.iam_username, r.source, r.reason]);

/** The account is fully ended: status, keys, sessions and the three IAM columns. */
function expectEnded(id: number, how: "revoked" | "deleted"): void {
  expect(state(id)).toEqual({
    status: "revoked",
    deleted: how === "deleted",
    aws_iam_username: null,
    aws_access_key_id_encrypted: null,
    aws_secret_access_key_encrypted: null,
    liveTokens: 0,
    liveSessions: 0,
  });
}

/** The account is exactly as seeded: nothing ended, and the row still names its IAM user. */
function expectUntouched(id: number): void {
  const now = state(id);
  expect(now.status).toBe("approved");
  expect(now.deleted).toBe(false);
  expect(now.aws_iam_username).toBe(IAM_USER);
  expect(now.liveSessions).toBe(1);
}

function dropEveryIamCall(): void {
  for (const action of [
    "ListAccessKeys",
    "DeleteAccessKey",
    "DeleteUserPolicy",
    "DeleteUser",
  ] as const) {
    iam.setFault(action, "drop");
  }
}

function useApp(database: D1Database): void {
  d1 = database;
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  // What the Worker's own error handler does with an uncaught throw: a 500, nothing more.
  app.onError((_err, c) => c.json({ error: "internal" }, 500));
  app.route("/admin", adminRoutes);
}

beforeEach(async () => {
  shown = [];
  consoleSpies = (["log", "error", "warn", "info"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      shown.push(
        args
          .map((a) =>
            typeof a === "string"
              ? a
              : a instanceof Error
                ? `${a.name}: ${a.message}\n${a.stack ?? ""}`
                : JSON.stringify(a),
          )
          .join(" "),
      );
    }),
  );
  db = freshDb();
  useApp(realD1(db));
  iam = startIamStandin();
  iam.addUser(IAM_USER, [KEY_ID, EXTRA_KEY_ID]);
  await seedOperator("iamadmin", "admin", ADMIN_KEY);
  ownerId = await seedOperator("iamowner", "owner", OWNER_KEY);
});

afterEach(() => {
  iam.stop();
  for (const spy of consoleSpies) spy.mockRestore();

  // No account carries a status outside the CHECK list.
  const statuses = db
    .query<{ status: string }, []>("SELECT DISTINCT status FROM users")
    .all()
    .map((r) => r.status);
  for (const s of statuses) expect(ALLOWED_STATUSES).toContain(s);

  // Nothing sensitive was shown or stored.
  const stored = JSON.stringify([
    db.query("SELECT * FROM iam_cleanup_pending").all(),
    db.query("SELECT * FROM audit_log").all(),
  ]);
  for (const needle of NEVER_STORED_OR_SHOWN) {
    expect(stored).not.toContain(needle);
    for (const line of shown) expect(line).not.toContain(needle);
  }
});

describe("revoke with an IAM user: the cleanup succeeds", () => {
  test("200, revoked, the IAM user and both its keys are gone, no record", async () => {
    const id = await seedTarget();
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe("revoked");
    expect(res.body.iam_revoked).toBe(true);
    expect(iam.hasUser(IAM_USER)).toBe(false);
    expectEnded(id, "revoked");
    expect(pending()).toEqual([]);
  });
});

describe("revoke with an IAM user: the cleanup fails (#1267)", () => {
  test("every key deletion refused: 207, revoked, one open record with reason failed", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(res.body.user.status).toBe("revoked");
    expect(res.body.iam_revoked).toBe(false);
    expect(res.body.message).toContain("S3 credentials may still be active");
    expect(iam.keysOf(IAM_USER)).toEqual([KEY_ID, EXTRA_KEY_ID]);
    expectEnded(id, "revoked");
    const rows = pending();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: id,
      iam_username: IAM_USER,
      source: "revoke",
      reason: "failed",
      resolved_at: null,
      resolved_by: null,
    });
    // The detail keeps what an operator needs (the step, the key id, IAM's error code) ...
    expect(rows[0]?.detail).toContain(`Failed to delete access key ${KEY_ID}: AccessDenied`);
    expect((rows[0]?.detail ?? "").length).toBeLessThanOrEqual(300);
    // ... and the response names the record and how it is closed.
    expect(res.body.iam_cleanup).toMatchObject({
      success: false,
      reason: "failed",
      pending_id: rows[0]?.id,
      aws_iam_username: IAM_USER,
    });
    expect(res.body.action_required.at(-1)).toContain(
      `/admin/users/iam-cleanup/${rows[0]?.id}/resolve`,
    );
    expect(JSON.stringify(res.body.action_required)).not.toContain("UPDATE users");
    // The audit row follows the same classification.
    const audit = db
      .query<{ details: string }, []>("SELECT details FROM audit_log WHERE action = 'user_revoked'")
      .get();
    expect(JSON.parse(audit?.details ?? "{}")).toMatchObject({
      iam_revoked: false,
      iam_cleanup_reason: "failed",
      iam_cleanup_pending_id: rows[0]?.id,
    });
  });

  test("the by-id route is the same writer: 207, revoked, one record", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await post(`/admin/revoke/by-id/${id}`);
    expect(res.status).toBe(207);
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "failed"]]);
  });

  test("one key deleted and one refused is failed, and nothing says the keys are gone", async () => {
    const id = await seedTarget();
    iam.failKey(EXTRA_KEY_ID);
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    // A key is still live in IAM, so every statement about the keys has to say so.
    expect(iam.keysOf(IAM_USER)).toEqual([EXTRA_KEY_ID]);
    expect(res.body.iam_revoked).toBe(false);
    expect(res.body.iam_cleanup.success).toBe(false);
    expect(res.body.message).toContain("S3 credentials may still be active");
    expect(res.body.message).not.toContain("keys were deleted");
    expect(res.body.warning).toBe("User revoked with IAM cleanup failure");
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "failed"]]);
    const audit = db
      .query<{ details: string }, []>("SELECT details FROM audit_log WHERE action = 'user_revoked'")
      .get();
    expect(JSON.parse(audit?.details ?? "{}").iam_revoked).toBe(false);
  });

  test("the keys cannot be listed: failed, because a key nobody saw may remain", async () => {
    const id = await seedTarget();
    iam.setFault("ListAccessKeys", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    // The known key went; the second one was never seen and is still live.
    expect(iam.keysOf(IAM_USER)).toEqual([EXTRA_KEY_ID]);
    expect(res.body.iam_revoked).toBe(false);
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "failed"]]);
  });

  test("the keys go and the user deletion is refused: 207, reason partial", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteUser", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.keysOf(IAM_USER)).toEqual([]);
    expect(iam.hasUser(IAM_USER)).toBe(true);
    expect(res.body.iam_revoked).toBe(true);
    expect(res.body.iam_cleanup.success).toBe(true);
    expect(res.body.action_required.at(-1)).toContain("/resolve");
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "partial"]]);
  });

  test("the connection drops on every call: 207, reason failed, the detail says what happened", async () => {
    const id = await seedTarget();
    dropEveryIamCall();
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.requests.length).toBeGreaterThan(0);
    expect(res.body.iam_revoked).toBe(false);
    expectEnded(id, "revoked");
    const rows = pending();
    expect(reasons()).toEqual([[IAM_USER, "revoke", "failed"]]);
    expect(rows[0]?.detail).toContain("Failed to list access keys");
  });

  test("the key id cannot be decrypted: IAM is not called, 207, reason not_attempted", async () => {
    // Encrypted by the real `encrypt`, under a key the Worker does not hold.
    const id = await seedTarget({
      keyIdCiphertext: await encrypt(KEY_ID, "a-different-encryption-key-0123456789abcdef"),
    });
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.requests).toEqual([]);
    expect(res.body.iam_revoked).toBe(false);
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "not_attempted"]]);
  });

  test("an IAM user with no stored key id: IAM is not called, 207, reason not_attempted", async () => {
    const id = await seedTarget({ keyIdCiphertext: null });
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.requests).toEqual([]);
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "not_attempted"]]);
  });

  test("the cascade batch fails once: the retry reaches IAM again and leaves a record", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    let failNext = true;
    useApp(
      wrapD1(
        realD1(db),
        () => {},
        (statements) => {
          if (failNext && statements.some((s) => s.sql.includes("SET status = 'revoked'"))) {
            failNext = false;
            throw new Error("injected: D1 batch unavailable");
          }
        },
      ),
    );

    const first = await post("/admin/revoke/iamtarget");
    expect(first.status).toBe(500);
    expect(failNext).toBe(false);
    // The batch is one transaction: the account is as it was, so the retry can re-enter, and the
    // IAM user name is still on the row for it to act on.
    expectUntouched(id);
    expect(pending()).toEqual([]);
    const callsAfterFirst = iam.requests.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await post("/admin/revoke/iamtarget");
    expect(second.status).toBe(207);
    expect(iam.requests.length).toBeGreaterThan(callsAfterFirst);
    expectEnded(id, "revoked");
    expect(reasons()).toEqual([[IAM_USER, "revoke", "failed"]]);
  });

  test("the batch fails after a cleanup that worked: the retry is clean and leaves no record", async () => {
    const id = await seedTarget();
    let failNext = true;
    useApp(
      wrapD1(
        realD1(db),
        () => {},
        (statements) => {
          if (failNext && statements.some((s) => s.sql.includes("SET status = 'revoked'"))) {
            failNext = false;
            throw new Error("injected: D1 batch unavailable");
          }
        },
      ),
    );
    expect((await post("/admin/revoke/iamtarget")).status).toBe(500);
    expect(iam.hasUser(IAM_USER)).toBe(false);
    expectUntouched(id);
    // IAM answers "no such entity" for all of it now, which every call treats as done.
    const second = await post("/admin/revoke/iamtarget");
    expect(second.status).toBe(200);
    expectEnded(id, "revoked");
    expect(pending()).toEqual([]);
  });
});

describe("revoke without an IAM user", () => {
  test("200, revoked, IAM is not called, no record", async () => {
    const id = await seedTarget({ iam: false });
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(200);
    expect(iam.requests).toEqual([]);
    expectEnded(id, "revoked");
    expect(pending()).toEqual([]);
  });
});

describe("DELETE /admin/users/by-id/:id with an IAM user", () => {
  const del = (id: number) => call("DELETE", `/admin/users/by-id/${id}`, OWNER_KEY);

  test("the cleanup succeeds: deleted, no record", async () => {
    const id = await seedTarget();
    const res = await del(id);
    expect(res.status).toBe(200);
    expect(res.body.steps.iam_warning).toBeUndefined();
    expect(res.body.steps.iam_cleanup_pending_id).toBeUndefined();
    expect(iam.hasUser(IAM_USER)).toBe(false);
    expectEnded(id, "deleted");
    expect(pending()).toEqual([]);
  });

  test("the cleanup fails: deleted, one record with source delete, named in the response", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await del(id);
    expect(res.status).toBe(200);
    expectEnded(id, "deleted");
    const rows = pending();
    expect(reasons()).toEqual([[IAM_USER, "delete", "failed"]]);
    expect(rows[0]?.user_id).toBe(id);
    expect(res.body.steps.iam_cleanup_pending_id).toBe(rows[0]?.id);
    expect(res.body.steps.iam_warning).toContain("AccessDenied");
  });

  test("an IAM user with no stored key id is recorded as not_attempted", async () => {
    const id = await seedTarget({ keyIdCiphertext: null });
    const res = await del(id);
    expect(res.status).toBe(200);
    expect(iam.requests).toEqual([]);
    expectEnded(id, "deleted");
    expect(reasons()).toEqual([[IAM_USER, "delete", "not_attempted"]]);
  });

  test("the record cannot be written: 500, the row is intact and nothing is masked", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    useApp(
      wrapD1(realD1(db), (sql) => {
        if (sql.includes("INSERT INTO iam_cleanup_pending")) {
          throw new Error("injected: D1 write unavailable");
        }
      }),
    );
    const res = await del(id);
    expect(res.status).toBe(500);
    expect(res.body.error).toContain("NOT deleted");
    expectUntouched(id);
    expect(state(id).liveTokens).toBe(1);
    const row = db
      .query<{ username: string | null; email: string }, [number]>(
        "SELECT username, email FROM users WHERE id = ?",
      )
      .get(id);
    expect(row).toEqual({ username: "iamtarget", email: "iamtarget@nemar.test" });
    expect(pending()).toEqual([]);
  });

  test("the tombstone fails after the record: one open record, and the retry leaves one", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    let failNext = true;
    useApp(
      wrapD1(
        realD1(db),
        () => {},
        (statements) => {
          if (failNext && statements.some((s) => s.sql.includes("deleted_at = datetime('now')"))) {
            failNext = false;
            throw new Error("injected: D1 batch unavailable");
          }
        },
      ),
    );
    const first = await del(id);
    expect(first.status).toBe(500);
    expect(failNext).toBe(false);
    expectUntouched(id);
    // True as it stands: the account was not deleted, and its IAM user does still exist.
    expect(reasons()).toEqual([[IAM_USER, "delete", "failed"]]);
    const recordId = pending()[0]?.id;

    const second = await del(id);
    expect(second.status).toBe(200);
    expectEnded(id, "deleted");
    expect(reasons()).toEqual([[IAM_USER, "delete", "failed"]]);
    expect(second.body.steps.iam_cleanup_pending_id).toBe(recordId);
  });
});

describe("the IAM cleanup records, by role", () => {
  const get = (path: string, key = ADMIN_KEY) => call("GET", path, key);

  /** A revoke whose cleanup fails, through the real route; returns the record's id. */
  async function leaveRecord(): Promise<number> {
    await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    return res.body.iam_cleanup.pending_id;
  }

  test("an admin lists the open records, in the declared shape", async () => {
    const recordId = await leaveRecord();
    const res = await get("/admin/users/iam-cleanup");
    expect(res.status).toBe(200);
    const body = iamCleanupListResponseSchema.strict().parse(res.body);
    expect(body.open).toBe(1);
    expect(body.records.map((r) => [r.id, r.iam_username, r.source, r.reason])).toEqual([
      [recordId, IAM_USER, "revoke", "failed"],
    ]);
    expect(Object.keys(res.body.records[0]).sort()).toEqual([
      "created_at",
      "detail",
      "iam_username",
      "id",
      "reason",
      "resolved_at",
      "resolved_by",
      "source",
      "user_id",
    ]);
  });

  test("with no record the list is empty, and is not the account lookup", async () => {
    const res = await get("/admin/users/iam-cleanup");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ records: [], open: 0 });
  });

  test("an admin cannot resolve; the record stays open", async () => {
    const recordId = await leaveRecord();
    const res = await post(`/admin/users/iam-cleanup/${recordId}/resolve`, ADMIN_KEY);
    expect(res.status).toBe(403);
    expect(pending()[0]?.resolved_at).toBeNull();
    expect(
      db.query("SELECT 1 FROM audit_log WHERE action = 'iam_cleanup_resolved'").all(),
    ).toHaveLength(0);
  });

  test("an owner resolves: an attestation, audited as one, and a second resolve is 409", async () => {
    const recordId = await leaveRecord();
    const res = await post(`/admin/users/iam-cleanup/${recordId}/resolve`, OWNER_KEY);
    expect(res.status).toBe(200);
    const body = iamCleanupResolveResponseSchema.parse(res.body);
    expect(body.attestation).toBe(IAM_CLEANUP_ATTESTATION);
    expect(body.attestation).toContain("verified nothing in AWS");
    expect(body.verified_in_aws).toBe(false);
    expect(body.record.resolved_by).toBe(ownerId);
    expect(body.record.resolved_at).not.toBeNull();
    // Nothing was verified, and nothing was asked of IAM: the resolve made no request.
    const callsBefore = iam.requests.length;
    expect(pending()[0]).toMatchObject({ id: recordId, resolved_by: ownerId });

    const audit = db
      .query<{ user_id: number; resource_id: string; details: string }, []>(
        "SELECT user_id, resource_id, details FROM audit_log WHERE action = 'iam_cleanup_resolved'",
      )
      .all();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.user_id).toBe(ownerId);
    expect(audit[0]?.resource_id).toBe(String(recordId));
    expect(JSON.parse(audit[0]?.details ?? "{}")).toMatchObject({
      attested_by_id: ownerId,
      iam_username: IAM_USER,
      attestation: IAM_CLEANUP_ATTESTATION,
      verified_in_aws: false,
    });

    const again = await post(`/admin/users/iam-cleanup/${recordId}/resolve`, OWNER_KEY);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_resolved");
    expect(
      db.query("SELECT 1 FROM audit_log WHERE action = 'iam_cleanup_resolved'").all(),
    ).toHaveLength(1);
    expect(iam.requests.length).toBe(callsBefore);

    // Resolved records leave the default listing and stay in the full one.
    expect((await get("/admin/users/iam-cleanup")).body).toEqual({ records: [], open: 0 });
    const all = await get("/admin/users/iam-cleanup?all=1");
    expect(all.body.open).toBe(0);
    expect(all.body.records.map((r: { id: number }) => r.id)).toEqual([recordId]);
  });

  test("the account a record is about cannot resolve it, even as an owner", async () => {
    db.query(
      `INSERT INTO iam_cleanup_pending (user_id, iam_username, source, reason, detail)
       VALUES (?, 'nemar-user-iamowner', 'revoke', 'failed', NULL)`,
    ).run(ownerId);
    const recordId = pending()[0]?.id;
    const res = await post(`/admin/users/iam-cleanup/${recordId}/resolve`, OWNER_KEY);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("own_record");
    expect(pending()[0]?.resolved_at).toBeNull();
    expect(
      db.query("SELECT 1 FROM audit_log WHERE action = 'iam_cleanup_resolved'").all(),
    ).toHaveLength(0);
  });

  test("an unknown record is 404 and a malformed id is 400", async () => {
    const missing = await post("/admin/users/iam-cleanup/4242/resolve", OWNER_KEY);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("not_found");
    for (const bad of ["0", "-1", "1.5", "abc", "1e3"]) {
      const res = await post(`/admin/users/iam-cleanup/${bad}/resolve`, OWNER_KEY);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalid_id");
    }
  });
});
