/**
 * Ending a collaborator's access cancels the open invitation behind it (#2196; ADR "A collaborator
 * grant records what GitHub confirmed", whose residual this closes; hard rule "Revocation
 * cascades, always").
 *
 * The fault: the three paths that end a grant (the dataset owner's removal, an admin's revocation
 * of the account, the owner-only deletion of the account) asked GitHub to remove a collaborator
 * and never looked at invitations. A person whose invitation was still open had no collaborator
 * entry to remove, so the invitation outlived the NEMAR-side removal and accepting it gave push on
 * a repository their access to had just ended.
 *
 * Real engine: every migration on bun:sqlite behind realD1, real Hono dispatch through the real
 * middleware with real hashed tokens, and the stateful GitHub stand-in on 127.0.0.1 reached through
 * `NEMAR_GITHUB_API_URL`. Its collaborator DELETE leaves invitations alone, which is the strict
 * reading of what GitHub has not been measured to do. Repositories are fixture dataset ids and
 * every login ends in a hyphen, which GitHub issues to nobody.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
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
const PAT = "c4-standin-token";
const OWNER_KEY = "c4removal-owner-key-0123456789abcdef0123456789";
const TARGET_LOGIN = "c4-target-";
const TARGET_GITHUB_ID = 900_401;
const OTHER_LOGIN = "c4-other-";
const OTHER_GITHUB_ID = 900_402;

let github: CollaboratorStandIn;
let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let ownerId: number;
let targetId: number;
const original = { error: console.error, warn: console.warn, log: console.log };

beforeAll(() => {
  github = startCollaboratorStandIn(PAT);
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = github.url;
  console.error = () => {};
  console.warn = () => {};
  console.log = () => {};
});

afterAll(() => {
  Object.assign(console, original);
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  github.stop();
});

function addUser(username: string, githubLogin: string | null, role = "member"): number {
  db.query(
    `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified, service_access, sandbox_completed)
     VALUES (?, ?, 'x', ?, 'approved', ?, 1, 1, 1)`,
  ).run(username, `${username}@nemar.test`, githubLogin, role);
  const row = db
    .query<{ id: number }, [string]>("SELECT id FROM users WHERE username = ?")
    .get(username);
  if (!row) throw new Error(`seed: ${username} insert failed`);
  return row.id;
}

/** A private dataset the platform owner holds; its repository is named after its id. */
function addDataset(): string {
  const dataset = nextTestDatasetId();
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, github_repo, is_sandbox, visibility, status)
     VALUES (?, 'Removal Fixture', ?, ?, 0, 'private', 'active')`,
  ).run(dataset, ownerId, `nemarDatasets/${dataset}`);
  return dataset;
}

/**
 * The target's grant on a dataset as NEMAR recorded it. With no stamp its GitHub columns are NULL,
 * as every row from before the migration is (the 322 rows of #2196).
 */
function seedGrant(
  dataset: string,
  stamp: { state?: string; userId?: number; invitationId?: number } = {},
): void {
  db.query(
    `INSERT INTO dataset_collaborators
       (dataset_id, user_id, granted_by, access_type, github_state, github_user_id, github_login, github_invitation_id)
     SELECT id, ?, ?, 'invited', ?, ?, ?, ? FROM datasets WHERE dataset_id = ?`,
  ).run(
    targetId,
    ownerId,
    stamp.state ?? null,
    stamp.userId ?? null,
    stamp.userId ? TARGET_LOGIN : null,
    stamp.invitationId ?? null,
    dataset,
  );
  db.query(
    "INSERT INTO user_s3_permissions (user_id, s3_prefix, permission, granted_by) VALUES (?, ?, 'read_write', ?)",
  ).run(targetId, dataset, ownerId);
}

const grantRows = () =>
  db
    .query<{ n: number }, [number]>(
      "SELECT COUNT(*) AS n FROM dataset_collaborators WHERE user_id = ?",
    )
    .get(targetId)?.n ?? -1;

const s3Rows = () =>
  db
    .query<{ n: number }, [number]>(
      "SELECT COUNT(*) AS n FROM user_s3_permissions WHERE user_id = ?",
    )
    .get(targetId)?.n ?? -1;

/** What GitHub still holds for the target on a repository: collaborator entries and invitations. */
function githubHolds(repo: string): { collaborator: number; invitations: number } {
  return {
    collaborator: github.collaborators(repo).filter((c) => c.id === TARGET_GITHUB_ID).length,
    invitations: github.invitations(repo).filter((i) => i.invitee.id === TARGET_GITHUB_ID).length,
  };
}

const NOTHING_ON_GITHUB = { collaborator: 0, invitations: 0 };

function request(method: "POST" | "DELETE", path: string): Promise<Response> {
  return app.request(
    path,
    {
      method,
      headers: { "X-CLI-Version": CLI_VERSION, Authorization: `Bearer ${OWNER_KEY}` },
    },
    { DB: realD1(db), ENVIRONMENT: "test", GITHUB_ADMIN_PAT: PAT, RESEND_API_KEY: "" } as Bindings,
  );
}

beforeEach(async () => {
  github.reset();
  github.addUser(TARGET_LOGIN, TARGET_GITHUB_ID);
  github.addUser(OTHER_LOGIN, OTHER_GITHUB_ID);
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/datasets", datasetRoutes);
  app.route("/admin", adminRoutes);
  // A platform owner: the dataset owner for the first route, and allowed on both account routes.
  ownerId = addUser("c4-owner", "c4-owner-", "owner");
  // A second owner, so deleting or revoking is never refused as "the last owner".
  addUser("c4-owner-two", "c4-owner-two-", "owner");
  targetId = addUser("c4-target", TARGET_LOGIN);
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    ownerId,
    await hashApiKey(OWNER_KEY),
    OWNER_KEY.slice(0, 8),
  );
});

describe("DELETE /datasets/:id/collaborators/:username", () => {
  test("an open invitation is cancelled, and another person's invitation is left alone", async () => {
    const dataset = addDataset();
    const theirs = github.addInvitation(dataset, TARGET_LOGIN);
    const someoneElses = github.addInvitation(dataset, OTHER_LOGIN);
    seedGrant(dataset, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: theirs });

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
    expect(github.invitations(dataset).map((i) => i.id)).toEqual([someoneElses]);
  });

  test("an expired invitation is deleted too", async () => {
    const dataset = addDataset();
    const theirs = github.addInvitation(dataset, TARGET_LOGIN, { expired: true });
    seedGrant(dataset, { state: "expired", userId: TARGET_GITHUB_ID, invitationId: theirs });

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(grantRows()).toBe(0);
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
  });

  test("a row never checked against GitHub: the invitation is found by listing", async () => {
    const dataset = addDataset();
    github.addInvitation(dataset, TARGET_LOGIN);
    seedGrant(dataset);

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
  });
});

/** One accepted grant, one pending grant with its stored invitation id, one row never checked. */
function seedThreeGrants(): { accepted: string; pending: string; unchecked: string; id: number } {
  const accepted = addDataset();
  github.addCollaborator(accepted, TARGET_LOGIN);
  seedGrant(accepted, { state: "accepted", userId: TARGET_GITHUB_ID });

  const pending = addDataset();
  const id = github.addInvitation(pending, TARGET_LOGIN);
  github.addInvitation(pending, OTHER_LOGIN);
  seedGrant(pending, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: id });

  const unchecked = addDataset();
  github.addInvitation(unchecked, TARGET_LOGIN);
  seedGrant(unchecked);
  return { accepted, pending, unchecked, id };
}

function expectNothingLeft(repos: { accepted: string; pending: string; unchecked: string }): void {
  expect(githubHolds(repos.accepted)).toEqual(NOTHING_ON_GITHUB);
  expect(githubHolds(repos.pending)).toEqual(NOTHING_ON_GITHUB);
  expect(githubHolds(repos.unchecked)).toEqual(NOTHING_ON_GITHUB);
  // The other person's invitation on the same repository is not the account's to end.
  expect(github.invitations(repos.pending).map((i) => i.invitee.login)).toEqual([OTHER_LOGIN]);
}

describe("POST /admin/revoke/:username", () => {
  test("an accepted grant, a pending one and a never-checked one all end on GitHub", async () => {
    const repos = seedThreeGrants();

    const res = await request("POST", "/admin/revoke/c4-target");

    expect(res.status).toBe(200);
    expect(
      db.query<{ status: string }, [number]>("SELECT status FROM users WHERE id = ?").get(targetId)
        ?.status,
    ).toBe("revoked");
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    expectNothingLeft(repos);
    // The pending grant's invitation goes by its stored id, with no list read of that repository.
    const onPending = github.requests.filter((r) => r.path.includes(`/${repos.pending}/`));
    expect(onPending.map((r) => `${r.method} ${r.path}`)).toContain(
      `DELETE /repos/nemarDatasets/${repos.pending}/invitations/${repos.id}`,
    );
    expect(onPending.filter((r) => r.method === "GET")).toEqual([]);
  });
});

describe("DELETE /admin/users/by-id/:id", () => {
  test("an accepted grant, a pending one and a never-checked one all end on GitHub", async () => {
    const repos = seedThreeGrants();

    const res = await request("DELETE", `/admin/users/by-id/${targetId}`);

    expect(res.status).toBe(200);
    expect(
      db
        .query<{ deleted_at: string | null }, [number]>("SELECT deleted_at FROM users WHERE id = ?")
        .get(targetId)?.deleted_at,
    ).not.toBeNull();
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    expectNothingLeft(repos);
  });
});
