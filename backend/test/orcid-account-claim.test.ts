/**
 * Recovering an existing account by the ORCID iD it lists (#2691, part of #833; the ADR "An
 * existing account is recovered by proving the iD it lists").
 *
 * Real route tests, entry point first: `GET /auth/orcid/start`, the ORCID callback, the two claim
 * routes and finalize, through the real routes mounted on a Hono app, bun:sqlite behind `realD1`
 * with every migration, real HMAC hashing and pending-cookie signing, and orcid-mock standing in
 * for ORCID (the only external boundary, which issues a real authorization code for each sign-in).
 * The one production case reaches the mail provider through `withFakeResend`, which moves the
 * destination of the real send and nothing else. Every iD is minted by orcid-mock; every address is
 * synthetic (`@nemar.test`, or `example.org` where the case needs an address that is not).
 *
 * A change that lands BETWEEN a route's read and its write cannot be raced in a single-writer
 * engine, so those cases land it deterministically with `interceptingD1`: once just before the
 * consume statement runs, once just before the completing batch. Those are the cases only the
 * guard (`CLAIM_GUARD_SQL`) can refuse; the plain "between request and verify" cases are also
 * refused by the verify route's re-read.
 *
 * CI TIER: unit-pure. Offline: orcid-mock and the mail stand-in run in-process on loopback.
 */

import type { Database } from "bun:sqlite";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  accountClaimRefusalSchema,
  accountClaimRequestResponseSchema,
  accountClaimVerifyResponseSchema,
} from "../../shared/contract/account-claim";
import { ACCOUNT_COPY, fillCopy } from "../../shared/contract/account-copy";
import { IDENTITY_CONFLICT_MESSAGES } from "../../shared/contract/identity";
import { adminRoutes } from "../src/routes/admin";
import { authOrcidRoutes } from "../src/routes/auth-orcid";
import { CLAIM_COMPLETE_USER_SQL, CLAIM_CONSUME_SQL } from "../src/services/account-claim";
import { maskEmail } from "../src/services/auth-code";
import { PENDING_COOKIE_NAME, signPending } from "../src/services/orcid-auth";
import { hashApiKey } from "../src/services/token";
import { hashCookieId } from "../src/services/web-session";
import type { Bindings, Variables } from "../src/types/bindings";
import { type BatchedStatement, freshDb, interceptingD1, realD1 } from "./helpers/d1";
import { nextTestDatasetId } from "./helpers/fixture-ids";
import { useOrcidMock } from "./helpers/orcid-mock";
import { sendsTo, withFakeResend } from "./helpers/resend";

const APP = "https://app.nemar.org";
const ORIGIN = "https://app.nemar.org";
const ENCRYPTION_KEY = "account-claim-test-encryption-key-0123456789";
const OWNER_KEY = "claim-owner-key-0123456789abcdef0123456789abc";

const orcid = useOrcidMock({
  clientId: "APP-TEST",
  clientSecret: "test-secret",
  redirectUri: `${APP}/auth/orcid/callback`,
});

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let environment: string;
/** Empty except in the production case: with no key, the revoke's own mail is a no-op. */
let resendKey: string;
/** Runs, and is awaited, before each statement; a case sets it to land a change at one statement. */
let hook: ((sql: string) => void | Promise<void>) | null;
/** Runs before each batch. */
let batchHook: ((statements: readonly BatchedStatement[]) => void) | null;

beforeEach(() => {
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/auth", authOrcidRoutes);
  app.route("/admin", adminRoutes);
  environment = "test";
  resendKey = "";
  hook = null;
  batchHook = null;
});

function env(): Bindings {
  return {
    DB: interceptingD1(
      realD1(db),
      (sql) => hook?.(sql),
      (statements) => batchHook?.(statements),
    ),
    ENVIRONMENT: environment,
    ENCRYPTION_KEY,
    ORCID_CLIENT_ID: "APP-TEST",
    ORCID_CLIENT_SECRET: "test-secret",
    ORCID_API_BASE: orcid.url,
    ORCID_PUB_API_BASE: orcid.url,
    APP_BASE_URL: APP,
    WEB_SESSION_COOKIE_DOMAIN: "",
    RESEND_API_KEY: resendKey,
    FROM_EMAIL: "NEMAR <noreply@nemar.test>",
    API_BASE_URL: "http://localhost:8787",
  } as unknown as Bindings;
}

// --------------------------------------------------------------------------------------------
// Seeding
// --------------------------------------------------------------------------------------------

let counter = 0;

interface Seed {
  email?: string;
  orcid?: string | null;
  orcidVerified?: 0 | 1;
  status?: "pending" | "verified" | "approved" | "revoked";
  role?: "member" | "admin" | "owner";
  kind?: "person" | "service" | "test";
  emailVerified?: 0 | 1;
  serviceAccess?: 0 | 1;
  identityConflict?: 0 | 1;
  /** An ORCID sign-in record for this iD. */
  identity?: string;
}

function seedAccount(seed: Seed = {}): number {
  counter += 1;
  const email = seed.email ?? `claim-person-${counter}@nemar.test`;
  const status = seed.status ?? "approved";
  db.run(
    `INSERT INTO users (email, status, role, signup_source, email_verified, account_kind, orcid,
                        orcid_verified, service_access, identity_conflict)
     VALUES (?, ?, ?, 'cli', ?, ?, ?, ?, ?, ?)`,
    [
      email,
      status,
      seed.role ?? "member",
      seed.emailVerified ?? (status === "pending" ? 0 : 1),
      seed.kind ?? "person",
      seed.orcid ?? null,
      seed.orcidVerified ?? 0,
      seed.serviceAccess ?? 0,
      seed.identityConflict ?? 0,
    ],
  );
  const id = db.query<{ id: number }, [string]>("SELECT id FROM users WHERE email = ?").get(email)
    ?.id as number;
  if (seed.identity) {
    db.run(
      "INSERT INTO oauth_identities (user_id, provider, provider_subject) VALUES (?, 'orcid', ?)",
      [id, seed.identity],
    );
  }
  return id;
}

function seedDataset(ownerId: number): string {
  const datasetId = nextTestDatasetId();
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, github_repo, visibility, status)
     VALUES (?, 'Claim fixture', ?, ?, 'private', 'active')`,
    [datasetId, ownerId, datasetId],
  );
  return datasetId;
}

async function seedOwner(): Promise<void> {
  db.run(
    `INSERT INTO users (username, email, status, role, email_verified, service_access)
     VALUES ('claimowner', 'claim-owner@nemar.test', 'approved', 'owner', 1, 1)`,
  );
  const id = db
    .query<{ id: number }, []>("SELECT id FROM users WHERE username = 'claimowner'")
    .get()?.id as number;
  db.run("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)", [
    id,
    await hashApiKey(OWNER_KEY),
    OWNER_KEY.slice(0, 8),
  ]);
}

function mintId(): Promise<string> {
  return orcid.mintUser({ given: "Claim", family: "Person" });
}

// --------------------------------------------------------------------------------------------
// The flow, as the browser drives it
// --------------------------------------------------------------------------------------------

/** `GET /auth/orcid/start`, then the callback ORCID sends the browser back to. */
async function signInWithOrcid(iD: string, next = "/"): Promise<Response> {
  const started = await app.request(
    `${APP}/auth/orcid/start?next=${encodeURIComponent(next)}`,
    {},
    env(),
  );
  expect(started.status).toBe(302);
  const csrf = new URL(started.headers.get("Location") as string).searchParams.get("state");
  const stateCookie = started.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] as string)
    .find((c) => c.startsWith("__Host-nemar_oauth_state="));
  if (!csrf || !stateCookie) throw new Error("start did not arm a state cookie");
  return app.request(
    `${APP}/auth/orcid/callback?state=${csrf}&code=${await orcid.code(iD)}`,
    { headers: { Cookie: stateCookie } },
    env(),
  );
}

/** The pending cookie a response set, as `name=value`, or null. */
function pendingCookieOf(res: Response): string | null {
  for (const raw of res.headers.getSetCookie()) {
    const pair = raw.split(";")[0] as string;
    if (
      pair.startsWith(`${PENDING_COOKIE_NAME}=`) &&
      pair.length > PENDING_COOKIE_NAME.length + 1
    ) {
      return pair;
    }
  }
  return null;
}

/** The account the session cookie a response set belongs to, or null when it set none. */
async function sessionAccountOf(res: Response): Promise<number | null> {
  for (const raw of res.headers.getSetCookie()) {
    const pair = raw.split(";")[0] as string;
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq);
    if ((name === "nemar_session" || name === "__Host-nemar_session") && eq < pair.length - 1) {
      return (
        db
          .query<{ user_id: number }, [string]>(
            "SELECT user_id FROM web_sessions WHERE cookie_id_hash = ?",
          )
          .get(await hashCookieId(pair.slice(eq + 1)))?.user_id ?? null
      );
    }
  }
  return null;
}

function claimRequest(cookie: string | null, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return Promise.resolve(
    app.request(
      `${APP}/auth/orcid/claim/request`,
      { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) },
      env(),
    ),
  );
}

function claimVerify(cookie: string | null, code: string): Promise<Response> {
  const headers: Record<string, string> = { Origin: ORIGIN, "content-type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  return Promise.resolve(
    app.request(
      `${APP}/auth/orcid/claim/verify`,
      { method: "POST", headers, body: JSON.stringify({ code }) },
      env(),
    ),
  );
}

function finalize(cookie: string, email: string): Promise<Response> {
  return Promise.resolve(
    app.request(
      `${APP}/auth/orcid/finalize`,
      {
        method: "POST",
        headers: { Origin: ORIGIN, "content-type": "application/json", Cookie: cookie },
        body: JSON.stringify({ email, city: "City", country: "US" }),
      },
      env(),
    ),
  );
}

/** Sign in as `iD`, land on the claim page, and ask for a code. */
async function claimUpToCode(iD: string): Promise<{ cookie: string; code: string }> {
  const cb = await signInWithOrcid(iD);
  expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/claim`);
  const cookie = pendingCookieOf(cb);
  if (!cookie) throw new Error("callback set no pending cookie");
  const req = await claimRequest(cookie);
  expect(req.status).toBe(200);
  const body = accountClaimRequestResponseSchema.parse(await req.json());
  if (!body.dev_code) throw new Error("request echoed no code");
  return { cookie, code: body.dev_code };
}

function errorOf(res: Response): string | null {
  const location = res.headers.get("Location");
  return location ? new URL(location).searchParams.get("error") : null;
}

// --------------------------------------------------------------------------------------------
// Reading state
// --------------------------------------------------------------------------------------------

interface AccountState {
  id: number;
  email: string;
  status: string;
  orcid: string | null;
  orcid_verified: number;
  email_verified: number;
  service_access: number;
}

function account(id: number): AccountState {
  return db
    .query<AccountState, [number]>(
      `SELECT id, email, status, orcid, orcid_verified, email_verified, service_access
         FROM users WHERE id = ?`,
    )
    .get(id) as AccountState;
}

function identitiesFor(iD: string): number[] {
  return db
    .query<{ user_id: number }, [string]>(
      "SELECT user_id FROM oauth_identities WHERE provider = 'orcid' AND provider_subject = ?",
    )
    .all(iD)
    .map((r) => r.user_id);
}

function count(sql: string, ...binds: (string | number)[]): number {
  return (db.query(sql).get(...binds) as { n: number }).n;
}

const sessionsOf = (id: number) =>
  count("SELECT COUNT(*) AS n FROM web_sessions WHERE user_id = ?", id);
const claimsOf = (id: number) =>
  count("SELECT COUNT(*) AS n FROM account_claims WHERE user_id = ?", id);
const usersListing = (iD: string) =>
  count("SELECT COUNT(*) AS n FROM users WHERE orcid = ? AND deleted_at IS NULL", iD);

function auditDetails(action: string, userId: number): Record<string, unknown>[] {
  return db
    .query<{ details: string }, [string, string]>(
      "SELECT details FROM audit_log WHERE action = ? AND resource_id = ? ORDER BY id",
    )
    .all(action, String(userId))
    .map((r) => JSON.parse(r.details) as Record<string, unknown>);
}

// --------------------------------------------------------------------------------------------
// Shape a: an iD listed and unproven
// --------------------------------------------------------------------------------------------

describe("a listed, unproven iD is completed by a code to the address on record", () => {
  test("an approved account with an upload grant and a dataset is recovered whole", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD, status: "approved", serviceAccess: 1 });
    const datasetId = seedDataset(id);
    const usersBefore = count("SELECT COUNT(*) AS n FROM users");

    const cb = await signInWithOrcid(iD);
    expect(cb.status).toBe(302);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/claim`);
    expect(await sessionAccountOf(cb)).toBeNull();
    const cookie = pendingCookieOf(cb) as string;
    expect(cookie).not.toBeNull();

    const req = await claimRequest(cookie);
    expect(req.status).toBe(200);
    const sent = accountClaimRequestResponseSchema.parse(await req.json());
    expect(sent.code_sent).toBe(true);
    expect(sent.masked_email).toBe(maskEmail(account(id).email));
    expect(sent.message).toBe(
      fillCopy(ACCOUNT_COPY["claim.code_sent"], { label: sent.masked_email }),
    );
    expect(sent.dev_code).toMatch(/^\d{6}$/);
    expect(sessionsOf(id)).toBe(0);

    const res = await claimVerify(cookie, sent.dev_code as string);
    expect(res.status).toBe(200);
    const done = accountClaimVerifyResponseSchema.parse(await res.json());
    expect(done.user.id).toBe(id);
    expect(done.next).toBe("/dashboard");
    expect(done.message).toBe(ACCOUNT_COPY["claim.completed"]);
    expect(await sessionAccountOf(res)).toBe(id);
    // The pending cookie is cleared.
    expect(pendingCookieOf(res)).toBeNull();

    const after = account(id);
    expect(after.status).toBe("approved");
    expect(after.service_access).toBe(1);
    expect(after.orcid).toBe(iD);
    expect(after.orcid_verified).toBe(1);
    expect(after.email_verified).toBe(1);
    expect(
      db
        .query<{ owner_user_id: number }, [string]>(
          "SELECT owner_user_id FROM datasets WHERE dataset_id = ?",
        )
        .get(datasetId)?.owner_user_id,
    ).toBe(id);
    expect(count("SELECT COUNT(*) AS n FROM users")).toBe(usersBefore);
    expect(usersListing(iD)).toBe(1);
    expect(identitiesFor(iD)).toEqual([id]);
    expect(auditDetails("orcid_claim_completed", id)).toEqual([{ via: "inbox_code" }]);
    // Not promoted (already approved), so no email_verified row.
    expect(auditDetails("email_verified", id)).toEqual([]);
    // The next sign-in is a plain one.
    const again = await signInWithOrcid(iD);
    expect(await sessionAccountOf(again)).toBe(id);
  });

  test("a pending account is moved to verified by the same write", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD, status: "pending", emailVerified: 0 });
    const { cookie, code } = await claimUpToCode(iD);
    const res = await claimVerify(cookie, code);
    expect(res.status).toBe(200);
    const done = accountClaimVerifyResponseSchema.parse(await res.json());
    expect(done.user.status).toBe("verified");
    const after = account(id);
    expect(after.status).toBe("verified");
    expect(after.email_verified).toBe(1);
    expect(after.orcid_verified).toBe(1);
    expect(auditDetails("email_verified", id)).toEqual([
      { via: "account_claim", status: "verified" },
    ]);
  });

  test("the path the sign-in started from rides through the claim", async () => {
    const iD = await mintId();
    seedAccount({ orcid: iD });
    const cb = await signInWithOrcid(iD, "/settings");
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/claim?next=%2Fsettings`);
    const cookie = pendingCookieOf(cb) as string;
    const sent = accountClaimRequestResponseSchema.parse(await (await claimRequest(cookie)).json());
    const done = accountClaimVerifyResponseSchema.parse(
      await (await claimVerify(cookie, sent.dev_code as string)).json(),
    );
    expect(done.next).toBe("/settings");
  });
});

// --------------------------------------------------------------------------------------------
// Shapes b and c: the flag set, with and without an owner's attestation
// --------------------------------------------------------------------------------------------

describe("the verified flag", () => {
  test("an iD an owner attested through the admin edit route completes on the sign-in alone", async () => {
    await seedOwner();
    const iD = await mintId();
    const id = seedAccount({ status: "approved", emailVerified: 0 });
    const edit = await app.request(
      `/admin/users/by-id/${id}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${OWNER_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ orcid: iD }),
      },
      env(),
    );
    expect(edit.status).toBe(200);
    expect(account(id).orcid_verified).toBe(1);

    const cb = await signInWithOrcid(iD);
    expect(cb.status).toBe(302);
    expect(cb.headers.get("Location")).toBe(`${APP}/dashboard`);
    expect(await sessionAccountOf(cb)).toBe(id);
    expect(pendingCookieOf(cb)).toBeNull();
    expect(claimsOf(id)).toBe(0);
    expect(identitiesFor(iD)).toEqual([id]);
    // No inbox was proved.
    expect(account(id).email_verified).toBe(0);
    expect(auditDetails("orcid_claim_completed", id)).toEqual([{ via: "attested" }]);
  });

  test("the flag with no attestation row asks for a code, and does not sign in at the callback", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD, orcidVerified: 1 });
    const cb = await signInWithOrcid(iD);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/claim`);
    expect(await sessionAccountOf(cb)).toBeNull();
    expect(identitiesFor(iD)).toEqual([]);
    const { cookie, code } = await claimUpToCode(iD);
    const res = await claimVerify(cookie, code);
    expect(res.status).toBe(200);
    expect(await sessionAccountOf(res)).toBe(id);
  });

  test("an attestation of a different iD does not make this one attested", async () => {
    await seedOwner();
    const attested = await mintId();
    const listed = await mintId();
    const id = seedAccount();
    const edit = await app.request(
      `/admin/users/by-id/${id}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${OWNER_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ orcid: attested }),
      },
      env(),
    );
    expect(edit.status).toBe(200);
    db.run("UPDATE users SET orcid = ? WHERE id = ?", [listed, id]);
    const cb = await signInWithOrcid(listed);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/claim`);
    expect(await sessionAccountOf(cb)).toBeNull();
  });
});

// --------------------------------------------------------------------------------------------
// Refused at the callback
// --------------------------------------------------------------------------------------------

describe("an account that cannot be claimed here is refused at the callback, with nothing written", () => {
  async function refusedAtCallback(iD: string, ids: number[], expected: string): Promise<void> {
    const before = ids.map(account);
    const cb = await signInWithOrcid(iD);
    expect(cb.status).toBe(302);
    expect(errorOf(cb)).toBe(expected);
    expect(await sessionAccountOf(cb)).toBeNull();
    expect(pendingCookieOf(cb)).toBeNull();
    expect(identitiesFor(iD)).toEqual([]);
    expect(count("SELECT COUNT(*) AS n FROM account_claims")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM web_sessions")).toBe(0);
    expect(ids.map(account)).toEqual(before);
  }

  test("two live accounts that list one iD: ambiguous", async () => {
    const iD = await mintId();
    const first = seedAccount({ orcid: iD });
    const second = seedAccount({ orcid: iD, identityConflict: 1 });
    await refusedAtCallback(iD, [first, second], "orcid_claim_ambiguous");
  });

  test("a revoked holder", async () => {
    const iD = await mintId();
    await refusedAtCallback(iD, [seedAccount({ orcid: iD, status: "revoked" })], "orcid_account");
  });

  test("a service account", async () => {
    const iD = await mintId();
    await refusedAtCallback(
      iD,
      [seedAccount({ orcid: iD, kind: "service" })],
      "orcid_claim_unavailable",
    );
  });

  test("an owner account", async () => {
    const iD = await mintId();
    await refusedAtCallback(
      iD,
      [seedAccount({ orcid: iD, role: "owner" })],
      "orcid_claim_unavailable",
    );
  });

  test("an account that already signs in with another iD", async () => {
    const iD = await mintId();
    const other = await mintId();
    await refusedAtCallback(
      iD,
      [seedAccount({ orcid: iD, identity: other })],
      "orcid_claim_unavailable",
    );
  });
});

// --------------------------------------------------------------------------------------------
// No account is reached by a typed address
// --------------------------------------------------------------------------------------------

describe("an address typed at the sign-up form selects nothing", () => {
  test("a person who proves iD Y and types the address of an account that lists iD X", async () => {
    const listed = await mintId();
    const proven = await mintId();
    const holder = seedAccount({ orcid: listed });
    const before = account(holder);
    const usersBefore = count("SELECT COUNT(*) AS n FROM users");

    const cb = await signInWithOrcid(proven);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/complete`);
    const res = await finalize(pendingCookieOf(cb) as string, before.email);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("email_in_use");
    expect(body.message).toBe(IDENTITY_CONFLICT_MESSAGES.email_in_use);
    expect(account(holder)).toEqual(before);
    expect(count("SELECT COUNT(*) AS n FROM users")).toBe(usersBefore);
    expect(identitiesFor(proven)).toEqual([]);
    expect(identitiesFor(listed)).toEqual([]);
  });

  test("an account with no iD (shape d) gets the same refusal", async () => {
    const proven = await mintId();
    const holder = seedAccount();
    const before = account(holder);
    const cb = await signInWithOrcid(proven);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/complete`);
    const res = await finalize(pendingCookieOf(cb) as string, before.email);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body).toMatchObject({
      error: "email_in_use",
      message: IDENTITY_CONFLICT_MESSAGES.email_in_use,
    });
    expect(account(holder)).toEqual(before);
  });

  test("a request whose body names another account goes to the cookie's account all the same", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const other = seedAccount({ email: "claim-other-target@nemar.test" });
    const cb = await signInWithOrcid(iD);
    const cookie = pendingCookieOf(cb) as string;
    const res = await claimRequest(cookie, {
      email: "claim-other-target@nemar.test",
      user_id: other,
      account_id: other,
    });
    expect(res.status).toBe(200);
    const sent = accountClaimRequestResponseSchema.parse(await res.json());
    expect(sent.masked_email).toBe(maskEmail(account(id).email));
    const rows = db
      .query<{ user_id: number; email: string }, []>("SELECT user_id, email FROM account_claims")
      .all();
    expect(rows).toEqual([{ user_id: id, email: account(id).email }]);
    expect(claimsOf(other)).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------
// The code
// --------------------------------------------------------------------------------------------

describe("the code is redeemed once, in time, in five guesses", () => {
  test("five wrong codes spend it, and the right one is refused after", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const { cookie, code } = await claimUpToCode(iD);
    const wrong = code === "000000" ? "111111" : "000000";
    for (const left of [4, 3, 2, 1, 0]) {
      const res = await claimVerify(cookie, wrong);
      expect(res.status).toBe(401);
      const body = accountClaimRefusalSchema.parse(await res.json());
      expect(body.error).toBe("code_incorrect");
      expect(body.attempts_left).toBe(left);
      expect(body.message).toBe(
        fillCopy(ACCOUNT_COPY["claim.code_incorrect"], { count: String(left) }),
      );
    }
    const res = await claimVerify(cookie, code);
    expect(res.status).toBe(409);
    expect(accountClaimRefusalSchema.parse(await res.json()).error).toBe("claim_expired");
    expect(identitiesFor(iD)).toEqual([]);
    expect(sessionsOf(id)).toBe(0);
  });

  test("a used code is refused when replayed", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const { cookie, code } = await claimUpToCode(iD);
    expect((await claimVerify(cookie, code)).status).toBe(200);
    const sessions = sessionsOf(id);
    const replay = await claimVerify(cookie, code);
    expect(replay.status).toBe(409);
    expect(accountClaimRefusalSchema.parse(await replay.json()).error).toBe("claim_expired");
    expect(sessionsOf(id)).toBe(sessions);
    expect(identitiesFor(iD)).toEqual([id]);
  });

  test("an expired claim is refused", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const { cookie, code } = await claimUpToCode(iD);
    db.run("UPDATE account_claims SET expires_at = datetime('now', '-1 minute')");
    const res = await claimVerify(cookie, code);
    expect(res.status).toBe(409);
    expect(accountClaimRefusalSchema.parse(await res.json()).error).toBe("claim_expired");
    expect(identitiesFor(iD)).toEqual([]);
    expect(sessionsOf(id)).toBe(0);
  });

  test("expires_at is SQLite's format, ten minutes out", async () => {
    const iD = await mintId();
    seedAccount({ orcid: iD });
    await claimUpToCode(iD);
    const row = db
      .query<{ ttl: number; fmt: number }, []>(
        `SELECT CAST(round((julianday(expires_at) - julianday(created_at)) * 1440) AS INTEGER) AS ttl,
                expires_at = datetime(expires_at) AS fmt FROM account_claims`,
      )
      .get();
    expect(row).toEqual({ ttl: 10, fmt: 1 });
  });
});

// --------------------------------------------------------------------------------------------
// The account changes under the claim
// --------------------------------------------------------------------------------------------

describe("an account that changed since the code was sent gains nothing", () => {
  type Change = (id: number) => Promise<void>;
  const changes: Array<[string, Change]> = [
    [
      "its address",
      async (id) => {
        db.run("UPDATE users SET email = ? WHERE id = ?", [`claim-moved-${id}@nemar.test`, id]);
      },
    ],
    [
      "its iD",
      async (id) => {
        db.run("UPDATE users SET orcid = ? WHERE id = ?", [await mintId(), id]);
      },
    ],
    [
      "its standing (revoked)",
      async (id) => {
        db.run("UPDATE users SET status = 'revoked' WHERE id = ?", [id]);
      },
    ],
  ];

  /** The refusal, and that nothing of the claim landed. */
  async function refused(res: Response, iD: string, id: number, emailVerified: number) {
    expect(res.status).toBe(409);
    expect(accountClaimRefusalSchema.parse(await res.json()).error).toBe("claim_expired");
    expect(await sessionAccountOf(res)).toBeNull();
    expect(sessionsOf(id)).toBe(0);
    expect(identitiesFor(iD)).toEqual([]);
    expect(account(id).email_verified).toBe(emailVerified);
    expect(account(id).orcid_verified).toBe(0);
  }

  for (const [what, change] of changes) {
    test(`${what}, between request and verify`, async () => {
      const iD = await mintId();
      const id = seedAccount({ orcid: iD, status: "verified", emailVerified: 0 });
      const { cookie, code } = await claimUpToCode(iD);
      await change(id);
      await refused(await claimVerify(cookie, code), iD, id, 0);
    });

    test(`${what}, landing just before the code is spent`, async () => {
      const iD = await mintId();
      const id = seedAccount({ orcid: iD, status: "verified", emailVerified: 0 });
      const { cookie, code } = await claimUpToCode(iD);
      hook = (sql) => (sql === CLAIM_CONSUME_SQL ? change(id) : undefined);
      const res = await claimVerify(cookie, code);
      await refused(res, iD, id, 0);
      // Refused at the consume: the code is not spent.
      expect(count("SELECT COUNT(*) AS n FROM account_claims WHERE used_at IS NOT NULL")).toBe(0);
    });

    test(`${what}, landing between the consume and the completing batch`, async () => {
      const iD = await mintId();
      const id = seedAccount({ orcid: iD, status: "verified", emailVerified: 0 });
      const { cookie, code } = await claimUpToCode(iD);
      const next = await mintId();
      batchHook = (statements) => {
        if (!statements.some((s) => s.sql === CLAIM_COMPLETE_USER_SQL)) return;
        if (what === "its address") {
          db.run("UPDATE users SET email = ? WHERE id = ?", [`claim-moved-${id}@nemar.test`, id]);
        } else if (what === "its iD") {
          db.run("UPDATE users SET orcid = ? WHERE id = ?", [next, id]);
        } else {
          db.run("UPDATE users SET status = 'revoked' WHERE id = ?", [id]);
        }
      };
      await refused(await claimVerify(cookie, code), iD, id, 0);
    });
  }
});

// --------------------------------------------------------------------------------------------
// The pending cookie, the limits and the fence
// --------------------------------------------------------------------------------------------

describe("the claim routes need the callback's claim cookie", () => {
  test("no pending cookie: 401 on both routes", async () => {
    for (const res of [await claimRequest(null), await claimVerify(null, "123456")]) {
      expect(res.status).toBe(401);
      const body = accountClaimRefusalSchema.parse(await res.json());
      expect(body.error).toBe("orcid_pending_expired");
      expect(body.message).toBe(ACCOUNT_COPY["claim.expired"]);
    }
  });

  test("a sign-up's pending cookie, which names no claim: 401 on both routes", async () => {
    const iD = await mintId();
    seedAccount({ orcid: null });
    const cb = await signInWithOrcid(iD);
    expect(cb.headers.get("Location")).toBe(`${APP}/auth/orcid/complete`);
    const cookie = pendingCookieOf(cb) as string;
    for (const res of [await claimRequest(cookie), await claimVerify(cookie, "123456")]) {
      expect(res.status).toBe(401);
      expect(accountClaimRefusalSchema.parse(await res.json()).error).toBe("orcid_pending_expired");
    }
    expect(count("SELECT COUNT(*) AS n FROM account_claims")).toBe(0);
  });

  test("a cookie signed with another key is refused, whatever account it names", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const forged = await signPending(
      { orcid: iD, name: null, exp: Date.now() + 60_000, claim: { userId: id, next: "/" } },
      "a-different-key-0123456789abcdef0123456789",
    );
    const res = await claimRequest(`${PENDING_COOKIE_NAME}=${forged}`);
    expect(res.status).toBe(401);
    expect(claimsOf(id)).toBe(0);
  });

  test("a request without an allowed Origin is refused", async () => {
    const iD = await mintId();
    seedAccount({ orcid: iD });
    const cookie = pendingCookieOf(await signInWithOrcid(iD)) as string;
    const res = await app.request(
      `${APP}/auth/orcid/claim/request`,
      { method: "POST", headers: { Cookie: cookie } },
      env(),
    );
    expect(res.status).toBe(403);
  });
});

describe("the per-account limits", () => {
  test("a second code within a minute, and a sixth within an hour, are 429", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const cookie = pendingCookieOf(await signInWithOrcid(iD)) as string;
    expect((await claimRequest(cookie)).status).toBe(200);
    const soon = await claimRequest(cookie);
    expect(soon.status).toBe(429);
    expect(accountClaimRefusalSchema.parse(await soon.json())).toMatchObject({
      error: "claim_too_many",
      message: ACCOUNT_COPY["claim.too_many"],
    });
    for (let i = 2; i <= 5; i++) {
      db.run(
        "UPDATE account_claims SET created_at = datetime(created_at, '-2 minutes') WHERE user_id = ?",
        [id],
      );
      expect((await claimRequest(cookie)).status).toBe(200);
    }
    expect(claimsOf(id)).toBe(5);
    db.run(
      "UPDATE account_claims SET created_at = datetime(created_at, '-2 minutes') WHERE user_id = ?",
      [id],
    );
    const sixth = await claimRequest(cookie);
    expect(sixth.status).toBe(429);
    expect(claimsOf(id)).toBe(5);
  });

  test("a new code retires the earlier one", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const cookie = pendingCookieOf(await signInWithOrcid(iD)) as string;
    const first = accountClaimRequestResponseSchema.parse(
      await (await claimRequest(cookie)).json(),
    );
    db.run(
      "UPDATE account_claims SET created_at = datetime(created_at, '-2 minutes') WHERE user_id = ?",
      [id],
    );
    const second = accountClaimRequestResponseSchema.parse(
      await (await claimRequest(cookie)).json(),
    );
    if (first.dev_code !== second.dev_code) {
      const stale = await claimVerify(cookie, first.dev_code as string);
      expect(stale.status).toBe(401);
    }
    expect((await claimVerify(cookie, second.dev_code as string)).status).toBe(200);
  });
});

describe("the mail fence", () => {
  test("outside production, an address that is not synthetic gets no row and no code", async () => {
    const iD = await mintId();
    const id = seedAccount({ orcid: iD, email: `claim-real-shape-${counter}@example.org` });
    const cookie = pendingCookieOf(await signInWithOrcid(iD)) as string;
    const res = await claimRequest(cookie);
    expect(res.status).toBe(200);
    const body = accountClaimRequestResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ code_sent: false, message: null, dev_skip: "not_allowlisted" });
    expect(body.dev_code).toBeUndefined();
    expect(claimsOf(id)).toBe(0);
  });

  test("in production the code is mailed to the address on record, never echoed, and redeems", async () => {
    environment = "production";
    resendKey = "test-resend-key-not-real";
    const iD = await mintId();
    const id = seedAccount({ orcid: iD, email: "claim-production-shape@example.org" });
    const cookie = pendingCookieOf(await signInWithOrcid(iD)) as string;
    await withFakeResend(async (calls) => {
      const res = await claimRequest(cookie);
      expect(res.status).toBe(200);
      const body = accountClaimRequestResponseSchema.parse(await res.json());
      expect(body.code_sent).toBe(true);
      expect(body.dev_code).toBeUndefined();
      expect(body.dev_skip).toBeUndefined();
      const mails = sendsTo(calls, "claim-production-shape@example.org");
      expect(mails).toHaveLength(1);
      expect(mails[0]?.subject).toBe("Link your ORCID iD to your NEMAR account");
      const code = /(\d{6})/.exec((mails[0]?.html ?? "").replace(/<[^>]*>/g, " "))?.[1];
      if (!code) throw new Error("no code in the mail");
      const done = await claimVerify(cookie, code);
      expect(done.status).toBe(200);
      expect(await sessionAccountOf(done)).toBe(id);
    });
  });
});

// --------------------------------------------------------------------------------------------
// Ending the account ends its claims
// --------------------------------------------------------------------------------------------

describe("the admin revocation and the owner's soft delete purge the claims", () => {
  test("a revoke by id deletes the open claim, and its code no longer completes anything", async () => {
    await seedOwner();
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    const { cookie, code } = await claimUpToCode(iD);
    expect(claimsOf(id)).toBe(1);
    const res = await app.request(
      `/admin/revoke/by-id/${id}`,
      { method: "POST", headers: { Authorization: `Bearer ${OWNER_KEY}` } },
      env(),
    );
    expect(res.status).toBe(200);
    expect(account(id).status).toBe("revoked");
    expect(claimsOf(id)).toBe(0);
    const late = await claimVerify(cookie, code);
    expect(late.status).toBe(409);
    expect(identitiesFor(iD)).toEqual([]);
    expect(sessionsOf(id)).toBe(0);
  });

  test("a soft delete deletes the open claim", async () => {
    await seedOwner();
    const iD = await mintId();
    const id = seedAccount({ orcid: iD });
    await claimUpToCode(iD);
    expect(claimsOf(id)).toBe(1);
    const res = await app.request(
      `/admin/users/by-id/${id}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${OWNER_KEY}` } },
      env(),
    );
    expect(res.status).toBe(200);
    expect(claimsOf(id)).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------
// The class guard: no shape ends in a loop
// --------------------------------------------------------------------------------------------

describe("every shape of account with no ORCID sign-in record ends signed in or at a ladder sentence", () => {
  const LADDER = new Set<string>([
    ...Object.entries(ACCOUNT_COPY)
      .filter(([key]) => key.startsWith("claim."))
      .map(([, sentence]) => sentence),
    IDENTITY_CONFLICT_MESSAGES.email_in_use,
    IDENTITY_CONFLICT_MESSAGES.orcid_in_use,
  ]);

  /** Drive the whole flow as a browser would; the end is a session or a sentence. */
  async function walk(iD: string, typedEmail: string): Promise<number | string> {
    const cb = await signInWithOrcid(iD);
    const signedIn = await sessionAccountOf(cb);
    if (signedIn !== null) return signedIn;
    const location = cb.headers.get("Location") as string;
    const cookie = pendingCookieOf(cb) as string;
    if (location.startsWith(`${APP}/auth/orcid/claim`)) {
      const sent = accountClaimRequestResponseSchema.parse(
        await (await claimRequest(cookie)).json(),
      );
      const res = await claimVerify(cookie, sent.dev_code as string);
      return (await sessionAccountOf(res)) ?? ((await res.json()) as { message: string }).message;
    }
    if (location.startsWith(`${APP}/auth/orcid/complete`)) {
      const res = await finalize(cookie, typedEmail);
      return (await sessionAccountOf(res)) ?? ((await res.json()) as { message: string }).message;
    }
    throw new Error(`the flow ended at ${location}`);
  }

  test("shapes a, b, c and d", async () => {
    await seedOwner();
    const a = await mintId();
    const idA = seedAccount({ orcid: a });
    const b = await mintId();
    const idB = seedAccount();
    const attest = await app.request(
      `/admin/users/by-id/${idB}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${OWNER_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ orcid: b }),
      },
      env(),
    );
    expect(attest.status).toBe(200);
    const c = await mintId();
    const idC = seedAccount({ orcid: c, orcidVerified: 1 });
    const d = await mintId();
    const idD = seedAccount();

    expect(await walk(a, account(idA).email)).toBe(idA);
    expect(await walk(b, account(idB).email)).toBe(idB);
    expect(await walk(c, account(idC).email)).toBe(idC);
    const endD = await walk(d, account(idD).email);
    expect(typeof endD).toBe("string");
    expect(LADDER.has(endD as string)).toBe(true);
  });
});
