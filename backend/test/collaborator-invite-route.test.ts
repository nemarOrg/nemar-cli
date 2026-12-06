/**
 * A collaborator grant is recorded after GitHub is read back, and a repeated invite renews a dead
 * invitation (#2196).
 *
 * The two faults this file reproduces, both through the real routes:
 *
 * 1. `POST /datasets/:id/invite` recorded a grant whatever GitHub answered. A refused request (an
 *    unknown login, a rate limit, a server error) and a request GitHub accepted but kept nothing
 *    of both left a `dataset_collaborators` row and an upload permission, and told the owner the
 *    person was invited.
 * 2. Any existing row answered 409 "already has access", so an owner whose collaborator's
 *    invitation had expired (GitHub drops one after 7 days) or been declined could never send
 *    another.
 *
 * Real engine: every migration on bun:sqlite behind realD1, real Hono dispatch through
 * authMiddleware with real hashed tokens, and a stateful stand-in for GitHub on 127.0.0.1
 * (helpers/github-collaborators-standin.ts) reached through `NEMAR_GITHUB_API_URL`. The repository
 * is a fixture dataset id and every login ends in a hyphen, which GitHub issues to nobody.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { accountCopy } from "../../shared/contract/account-copy";
import { datasetRoutes } from "../src/routes/datasets";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { nextTestDatasetId } from "./helpers/fixture-ids";
import {
  type CollaboratorStandIn,
  startCollaboratorStandIn,
} from "./helpers/github-collaborators-standin";

const CLI_VERSION = "0.10.70";
const PAT = "collab-standin-token";
const OWNER_KEY = "collabinvite-owner-key-0123456789abcdef0123456";
const OWNER_LOGIN = "c1-owner-";
const INVITEE_LOGIN = "c1-invitee-";
const INVITEE_GITHUB_ID = 900_001;

let github: CollaboratorStandIn;
let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let dataset: string;
let ownerId: number;
let inviteeId: number;
let originalError: typeof console.error;

beforeAll(() => {
  github = startCollaboratorStandIn(PAT);
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = github.url;
  originalError = console.error;
  console.error = () => {};
});

afterAll(() => {
  console.error = originalError;
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  github.stop();
});

function addUser(username: string, githubLogin: string | null): number {
  db.query(
    `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified, service_access, sandbox_completed)
     VALUES (?, ?, 'x', ?, 'approved', 'member', 1, 1, 1)`,
  ).run(username, `${username}@nemar.test`, githubLogin);
  const row = db
    .query<{ id: number }, [string]>("SELECT id FROM users WHERE username = ?")
    .get(username);
  if (!row) throw new Error(`seed: ${username} insert failed`);
  return row.id;
}

beforeEach(async () => {
  github.reset();
  github.addUser(INVITEE_LOGIN, INVITEE_GITHUB_ID);
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/datasets", datasetRoutes);
  dataset = nextTestDatasetId();
  ownerId = addUser("c1-owner", OWNER_LOGIN);
  inviteeId = addUser("c1-invitee", INVITEE_LOGIN);
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    ownerId,
    await hashApiKey(OWNER_KEY),
    OWNER_KEY.slice(0, 8),
  );
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, github_repo, is_sandbox, visibility, status)
     VALUES (?, 'Collaborator Fixture', ?, ?, 0, 'private', 'active')`,
  ).run(dataset, ownerId, `nemarDatasets/${dataset}`);
});

function post(path: string, body: unknown = {}): Promise<Response> {
  return app.request(
    `/datasets/${dataset}${path}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-CLI-Version": CLI_VERSION,
        Authorization: `Bearer ${OWNER_KEY}`,
      },
      body: JSON.stringify(body),
    },
    { DB: realD1(db), ENVIRONMENT: "test", GITHUB_ADMIN_PAT: PAT } as Bindings,
  );
}

const invite = () => post("/invite", { username: "c1-invitee" });

interface Answer {
  code?: string;
  message?: string;
  github_state?: string;
}

/** The grant as NEMAR holds it: the collaborator row and the upload permission. */
function grant(): { row: { granted_at: string } | null; s3: boolean } {
  const row = db
    .query<{ granted_at: string }, [number]>(
      "SELECT dc.granted_at FROM dataset_collaborators dc WHERE dc.user_id = ?",
    )
    .get(inviteeId);
  const s3 = db
    .query("SELECT 1 FROM user_s3_permissions WHERE user_id = ? AND s3_prefix = ?")
    .get(inviteeId, dataset);
  return { row: row ?? null, s3: s3 !== null };
}

/** A grant recorded on an earlier day, as the rows of #2196 were. */
function seedExistingGrant(): string {
  const grantedAt = "2026-09-01 10:00:00";
  db.query(
    `INSERT INTO dataset_collaborators (dataset_id, user_id, granted_by, access_type, granted_at)
     SELECT id, ?, ?, 'invited', ? FROM datasets WHERE dataset_id = ?`,
  ).run(inviteeId, ownerId, grantedAt, dataset);
  db.query(
    "INSERT INTO user_s3_permissions (user_id, s3_prefix, permission, granted_by) VALUES (?, ?, 'read_write', ?)",
  ).run(inviteeId, dataset, ownerId);
  return grantedAt;
}

const methods = () => github.writes().map((r) => r.method);

describe("POST /datasets/:id/invite, first invitation", () => {
  test("control: GitHub creates the invitation, so the grant is recorded", async () => {
    const res = await invite();
    expect(res.status).toBe(200);
    expect(grant()).toEqual({ row: expect.anything(), s3: true });
    expect(github.invitations(dataset).map((i) => i.invitee.login)).toEqual([INVITEE_LOGIN]);
  });

  // What GitHub refuses is never recorded as a grant, and each refusal has its own answer.
  const REFUSALS = [
    { status: 404, body: { message: "Not Found" }, http: 409, code: "github_handle_not_found" },
    { status: 422, body: { message: "Validation Failed" }, http: 502, code: "github_refused" },
    {
      status: 403,
      body: { message: "Resource not accessible" },
      http: 503,
      code: "github_unavailable",
    },
    { status: 500, body: { message: "Server Error" }, http: 503, code: "github_unavailable" },
  ] as const;
  const SENTENCE = {
    github_handle_not_found: accountCopy("collaborator.invite.handle_not_found"),
    github_refused: accountCopy("collaborator.invite.github_refused"),
    github_unavailable: accountCopy("collaborator.invite.github_unavailable"),
  } as const;

  for (const refusal of REFUSALS) {
    test(`GitHub refuses the invitation with ${refusal.status}: nothing is recorded`, async () => {
      github.put = { kind: "refuse", status: refusal.status, body: refusal.body };
      const res = await invite();
      const body = (await res.json()) as Answer;

      expect(grant()).toEqual({ row: null, s3: false });
      expect(res.status).toBe(refusal.http);
      expect(body.code).toBe(refusal.code);
      expect(body.message).toBe(SENTENCE[refusal.code]);
    });
  }

  test("GitHub answers 201 and then shows nothing: nothing is recorded", async () => {
    github.put = { kind: "created_but_nothing_kept" };
    const res = await invite();
    const body = (await res.json()) as Answer;

    expect(grant()).toEqual({ row: null, s3: false });
    expect(res.status).toBe(502);
    expect(body.code).toBe("github_refused");
  });
});

describe("POST /datasets/:id/invite, a grant that already has a row", () => {
  test("the invitation expired (the #2196 shape): it is replaced, not answered 409", async () => {
    const grantedAt = seedExistingGrant();
    const expiredId = github.addInvitation(dataset, INVITEE_LOGIN, { expired: true });

    const res = await invite();
    const body = (await res.json()) as Answer;

    expect(res.status).toBe(200);
    expect(body.message).toBe(accountCopy("collaborator.invite.resent"));
    expect(methods()).toEqual(["DELETE", "PUT"]);
    const open = github.invitations(dataset);
    expect(open.map((i) => i.expired)).toEqual([false]);
    expect(open[0]?.id).not.toBe(expiredId);
    // The owner's decision keeps its date: a renewal is not a new grant.
    expect(grant().row?.granted_at).toBe(grantedAt);
  });

  test("GitHub shows nothing, as after a decline: the invitation is sent again", async () => {
    seedExistingGrant();

    const res = await invite();
    const body = (await res.json()) as Answer;

    expect(res.status).toBe(200);
    expect(body.message).toBe(accountCopy("collaborator.invite.resent"));
    expect(methods()).toEqual(["PUT"]);
    expect(github.invitations(dataset)).toHaveLength(1);
  });

  test("control: GitHub shows the person has access, the one true 409", async () => {
    seedExistingGrant();
    github.addCollaborator(dataset, INVITEE_LOGIN);

    const res = await invite();
    expect(res.status).toBe(409);
    expect(methods()).toEqual([]);
  });
});

describe("POST /datasets/:id/access-requests/:username/approve", () => {
  test("a grant GitHub refuses leaves the request pending and records nothing", async () => {
    db.query(
      "INSERT INTO access_requests (dataset_id, user_id, status) SELECT id, ?, 'pending' FROM datasets WHERE dataset_id = ?",
    ).run(inviteeId, dataset);
    github.put = { kind: "refuse", status: 500, body: { message: "Server Error" } };

    const res = await post("/access-requests/c1-invitee/approve");
    const body = (await res.json()) as Answer;

    expect(grant()).toEqual({ row: null, s3: false });
    const request = db
      .query<{ status: string }, [number]>("SELECT status FROM access_requests WHERE user_id = ?")
      .get(inviteeId);
    expect(request?.status).toBe("pending");
    expect(res.status).toBe(503);
    expect(body.code).toBe("github_unavailable");
  });
});
