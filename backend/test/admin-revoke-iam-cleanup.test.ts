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
 * and one open row of `iam_cleanup_pending` names the IAM user that still exists.
 */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import { encrypt } from "../src/services/encryption";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1, wrapD1 } from "./helpers/d1";
import { type IamStandin, startIamStandin } from "./helpers/iam-standin";

const ADMIN_KEY = "iam-cleanup-admin-key-0123456789abcdef0123456789abcd";
const ENCRYPTION_KEY = "iam-cleanup-test-encryption-key-0123456789";
const IAM_USER = "nemar-user-iamtarget";
const KEY_ID = "AKIASTANDINKEY000001";
const EXTRA_KEY_ID = "AKIASTANDINKEY000002";
/** The statuses the CHECK of migration 0026 allows. */
const ALLOWED_STATUSES = ["pending", "verified", "approved", "revoked"];

let db: Database;
let d1: D1Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let iam: IamStandin;

function env(): Bindings {
  return {
    DB: d1,
    ENVIRONMENT: "test",
    RESEND_API_KEY: "",
    ENCRYPTION_KEY,
    // Not credentials: the stand-in never checks a signature.
    AWS_ACCESS_KEY_ID: "AKIASTANDINOWNER0000",
    AWS_SECRET_ACCESS_KEY: "standin-owner-secret-not-a-credential",
    AWS_REGION: "us-east-2",
  } as Bindings;
}

async function seedAdmin(): Promise<void> {
  db.run(
    `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified)
     VALUES ('iamadmin', 'iamadmin@nemar.test', 'x', NULL, 'approved', 'admin', 1)`,
  );
  const u = db.query<{ id: number }, []>("SELECT id FROM users WHERE username='iamadmin'").get();
  if (!u) throw new Error("seed: admin insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
}

/** An approved account with a key, a web session and, unless `iam` is false, IAM columns. */
async function seedTarget(opts: { iam?: boolean; keyIdCiphertext?: string } = {}): Promise<number> {
  const withIam = opts.iam ?? true;
  db.query(
    `INSERT INTO users
       (username, email, password_hash, github_username, status, role, email_verified,
        aws_iam_username, aws_access_key_id_encrypted, aws_secret_access_key_encrypted)
     VALUES ('iamtarget', 'iamtarget@nemar.test', 'x', NULL, 'approved', 'member', 1, ?, ?, ?)`,
  ).run(
    withIam ? IAM_USER : null,
    withIam ? (opts.keyIdCiphertext ?? (await encrypt(KEY_ID, ENCRYPTION_KEY))) : null,
    withIam ? await encrypt("standin-user-secret-not-a-credential", ENCRYPTION_KEY) : null,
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

function post(path: string): Promise<Response> {
  return app.request(
    path,
    { method: "POST", headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
    env(),
  );
}

interface TargetState {
  status: string;
  aws_iam_username: string | null;
  aws_access_key_id_encrypted: string | null;
  aws_secret_access_key_encrypted: string | null;
  liveTokens: number;
  liveSessions: number;
}

function state(id: number): TargetState {
  const row = db
    .query<Omit<TargetState, "liveTokens" | "liveSessions">, [number]>(
      `SELECT status, aws_iam_username, aws_access_key_id_encrypted, aws_secret_access_key_encrypted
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
  return { ...row, liveTokens: count("tokens"), liveSessions: count("web_sessions") };
}

interface PendingRow {
  user_id: number;
  iam_username: string;
  source: string;
  reason: string;
  detail: string | null;
  resolved_at: string | null;
}

function pending(): PendingRow[] {
  return db
    .query<PendingRow, []>(
      "SELECT user_id, iam_username, source, reason, detail, resolved_at FROM iam_cleanup_pending ORDER BY id",
    )
    .all();
}

/** Every case ends here: no row may carry a status outside the CHECK list. */
function expectOnlyAllowedStatuses(): void {
  const seen = db
    .query<{ status: string }, []>("SELECT DISTINCT status FROM users")
    .all()
    .map((r) => r.status);
  for (const s of seen) expect(ALLOWED_STATUSES).toContain(s);
}

/** The account is fully revoked: status, keys, sessions and the three IAM columns. */
function expectRevoked(id: number): void {
  expect(state(id)).toEqual({
    status: "revoked",
    aws_iam_username: null,
    aws_access_key_id_encrypted: null,
    aws_secret_access_key_encrypted: null,
    liveTokens: 0,
    liveSessions: 0,
  });
}

beforeEach(async () => {
  db = freshDb();
  d1 = realD1(db);
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  iam = startIamStandin();
  iam.addUser(IAM_USER, [KEY_ID, EXTRA_KEY_ID]);
  await seedAdmin();
});

afterEach(() => {
  iam.stop();
});

describe("revoke with an IAM user: the cleanup succeeds", () => {
  test("200, revoked, the IAM user and both its keys are gone, no record", async () => {
    const id = await seedTarget();
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(200);
    expect((await res.json()).user.status).toBe("revoked");
    expect(iam.hasUser(IAM_USER)).toBe(false);
    expectRevoked(id);
    expect(pending()).toEqual([]);
    expectOnlyAllowedStatuses();
  });
});

describe("revoke with an IAM user: the cleanup fails (#1267)", () => {
  test("every key deletion refused: 207, revoked, one open record with reason failed", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    const body = await res.json();
    expect(body.user.status).toBe("revoked");
    expect(iam.keysOf(IAM_USER)).toEqual([KEY_ID, EXTRA_KEY_ID]);
    expectRevoked(id);
    const rows = pending();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: id,
      iam_username: IAM_USER,
      source: "revoke",
      reason: "failed",
      resolved_at: null,
    });
    expect(typeof body.iam_cleanup.pending_id).toBe("number");
    expectOnlyAllowedStatuses();
  });

  test("the by-id route is the same writer: 207, revoked, one record", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    const res = await post(`/admin/revoke/by-id/${id}`);
    expect(res.status).toBe(207);
    expectRevoked(id);
    expect(pending().map((r) => [r.iam_username, r.reason])).toEqual([[IAM_USER, "failed"]]);
    expectOnlyAllowedStatuses();
  });

  test("the keys go and the user deletion is refused: 207, reason partial", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteUser", "fail");
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.keysOf(IAM_USER)).toEqual([]);
    expect(iam.hasUser(IAM_USER)).toBe(true);
    expectRevoked(id);
    expect(pending().map((r) => [r.iam_username, r.reason])).toEqual([[IAM_USER, "partial"]]);
    expectOnlyAllowedStatuses();
  });

  test("the key id cannot be decrypted: IAM is not called, 207, reason not_attempted", async () => {
    // Encrypted by the real `encrypt`, under a key the Worker does not hold.
    const id = await seedTarget({
      keyIdCiphertext: await encrypt(KEY_ID, "a-different-encryption-key-0123456789abcdef"),
    });
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.requests).toEqual([]);
    expectRevoked(id);
    expect(pending().map((r) => [r.iam_username, r.reason])).toEqual([[IAM_USER, "not_attempted"]]);
    expectOnlyAllowedStatuses();
  });

  test("the cascade batch fails once: the retry reaches IAM again and leaves a record", async () => {
    const id = await seedTarget();
    iam.setFault("DeleteAccessKey", "fail");
    let failNextBatch = true;
    d1 = wrapD1(
      realD1(db),
      () => {},
      () => {
        if (failNextBatch) {
          failNextBatch = false;
          throw new Error("injected: D1 batch unavailable");
        }
      },
    );
    const app500 = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app500.onError((_err, c) => c.json({ error: "internal" }, 500));
    app500.route("/admin", adminRoutes);
    app = app500;

    const first = await post("/admin/revoke/iamtarget");
    expect(first.status).toBe(500);
    // The batch is one transaction: the account is as it was, so the retry can re-enter and the
    // IAM user name is still on the row for it to act on.
    expect(state(id).status).toBe("approved");
    expect(state(id).aws_iam_username).toBe(IAM_USER);
    expect(state(id).liveSessions).toBe(1);
    expect(pending()).toEqual([]);
    const callsAfterFirst = iam.requests.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await post("/admin/revoke/iamtarget");
    expect(second.status).toBe(207);
    expect(iam.requests.length).toBeGreaterThan(callsAfterFirst);
    expectRevoked(id);
    expect(pending().map((r) => [r.iam_username, r.reason])).toEqual([[IAM_USER, "failed"]]);
    expectOnlyAllowedStatuses();
  });
});

describe("revoke with an IAM user: the connection drops", () => {
  // `revokeUserIamAccess` catches each step's error, so a dropped connection is four failed steps
  // and no key deleted. Which reason that maps to is a question for the lead (design note);
  // what must hold either way is asserted here.
  test("207, revoked, one open record naming the IAM user", async () => {
    const id = await seedTarget();
    for (const action of [
      "ListAccessKeys",
      "DeleteAccessKey",
      "DeleteUserPolicy",
      "DeleteUser",
    ] as const) {
      iam.setFault(action, "drop");
    }
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(207);
    expect(iam.requests.length).toBeGreaterThan(0);
    expectRevoked(id);
    const rows = pending();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.iam_username).toBe(IAM_USER);
    expect(["failed", "threw"]).toContain(rows[0]?.reason ?? "");
    expectOnlyAllowedStatuses();
  });
});

describe("revoke without an IAM user", () => {
  test("200, revoked, IAM is not called, no record", async () => {
    const id = await seedTarget({ iam: false });
    const res = await post("/admin/revoke/iamtarget");
    expect(res.status).toBe(200);
    expect(iam.requests).toEqual([]);
    expectRevoked(id);
    expect(pending()).toEqual([]);
    expectOnlyAllowedStatuses();
  });
});
