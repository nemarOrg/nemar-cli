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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import { datasetRoutes } from "../src/routes/datasets";
import {
  ACCOUNT_REMOVAL_LIMITS,
  performOwedGithubRemovals,
} from "../src/services/github-removals-owed";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, interceptingD1, realD1 } from "./helpers/d1";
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

function env(d1: D1Database = realD1(db)): Bindings {
  return { DB: d1, ENVIRONMENT: "test", GITHUB_ADMIN_PAT: PAT, RESEND_API_KEY: "" } as Bindings;
}

function request(
  method: "GET" | "POST" | "DELETE",
  path: string,
  d1?: D1Database,
): Promise<Response> {
  return app.request(
    path,
    {
      method,
      headers: { "X-CLI-Version": CLI_VERSION, Authorization: `Bearer ${OWNER_KEY}` },
    },
    env(d1),
  );
}

interface OwedRow {
  repo: string;
  github_login: string | null;
  github_user_id: number | null;
  github_invitation_id: number | null;
  work: string;
  source: string;
  reason: string | null;
  attempts: number;
  done_at: string | null;
  done_by_kind: string | null;
}

/** Every record of GitHub work the target's removals left, in the order written. */
const owedRows = () =>
  db
    .query<OwedRow, [number]>(
      `SELECT repo, github_login, github_user_id, github_invitation_id, work, source, reason,
              attempts, done_at, done_by_kind
         FROM github_removals_owed WHERE user_id = ? ORDER BY id`,
    )
    .all(targetId);

const openOwed = () => owedRows().filter((r) => r.done_at === null);

function auditDetails(action: string): Record<string, unknown> {
  const row = db
    .query<{ details: string }, [string]>("SELECT details FROM audit_log WHERE action = ?")
    .get(action);
  return JSON.parse(row?.details ?? "null") as Record<string, unknown>;
}

/**
 * What NEMAR held at the moment GitHub was first asked: the grant rows, the upload permissions and
 * the records of owed work. The removal is right only when the first two are already 0 and the
 * records already exist, so that nothing GitHub does or fails to do can keep access or lose work.
 */
function watchFirstGithubRequest(): { seen: { grants: number; s3: number; owed: number } | null } {
  const watch: { seen: { grants: number; s3: number; owed: number } | null } = { seen: null };
  github.onRequest = () => {
    watch.seen ??= { grants: grantRows(), s3: s3Rows(), owed: openOwed().length };
  };
  return watch;
}

const limits = { ...ACCOUNT_REMOVAL_LIMITS };
afterEach(() => {
  Object.assign(ACCOUNT_REMOVAL_LIMITS, limits);
});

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

describe("the order: NEMAR-side removal and the record first, GitHub after", () => {
  test("the dataset owner's removal", async () => {
    const dataset = addDataset();
    const id = github.addInvitation(dataset, TARGET_LOGIN);
    seedGrant(dataset, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: id });
    const watch = watchFirstGithubRequest();

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(watch.seen).toEqual({ grants: 0, s3: 0, owed: 1 });
    // Done, and the login is not kept past the work.
    expect(owedRows()).toEqual([
      expect.objectContaining({
        repo: dataset,
        source: "owner_removal",
        work: "resolve",
        done_by_kind: "request",
        github_login: null,
        reason: null,
      }),
    ]);
    expect(auditDetails("dataset_collaborator_removed")).toMatchObject({ github: "ended" });
  });

  test("an admin's revoke", async () => {
    seedThreeGrants();
    const watch = watchFirstGithubRequest();

    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as { repos_removed?: number; owed?: unknown };

    expect(res.status).toBe(200);
    expect(watch.seen).toEqual({ grants: 0, s3: 0, owed: 3 });
    expect(body.repos_removed).toBe(3);
    expect(body.owed).toBeUndefined();
    expect(owedRows().map((r) => [r.work, r.source, r.done_by_kind, r.github_login])).toEqual([
      ["collaborator", "revoke", "request", null],
      ["invitation_by_id", "revoke", "request", null],
      ["invitation_by_list", "revoke", "request", null],
    ]);
    expect(auditDetails("user_revoked")).toMatchObject({ repos_removed: 3, owed: [] });
  });

  test("the deletion of an account", async () => {
    seedThreeGrants();
    const watch = watchFirstGithubRequest();

    const res = await request("DELETE", `/admin/users/by-id/${targetId}`);

    expect(res.status).toBe(200);
    expect(watch.seen).toEqual({ grants: 0, s3: 0, owed: 3 });
    expect(openOwed()).toEqual([]);
    expect(auditDetails("user_deleted")).toMatchObject({ repos_removed: 3, owed: [] });
  });
});

describe("GitHub is down", () => {
  test("a revoke still completes; every repository is owed and the owed work finishes it later", async () => {
    const repos = seedThreeGrants();
    github.failEverything = 500;

    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as {
      user?: { status?: string };
      repos_removed?: number;
      owed?: Array<{ repo: string; reason: string }>;
    };

    expect(res.status).toBe(200);
    expect(body.user?.status).toBe("revoked");
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    // A 500 is never a removal.
    expect(body.repos_removed).toBe(0);
    const owed = [repos.accepted, repos.pending, repos.unchecked]
      .map((repo) => ({ repo, reason: "unavailable" }))
      .sort((a, b) => a.repo.localeCompare(b.repo));
    expect([...(body.owed ?? [])].sort((a, b) => a.repo.localeCompare(b.repo))).toEqual(owed);
    expect(JSON.stringify(body)).not.toContain(TARGET_LOGIN);
    expect(JSON.stringify(auditDetails("user_revoked"))).not.toContain(TARGET_LOGIN);
    expect((auditDetails("user_revoked").owed as unknown[]).length).toBe(3);
    expect(githubHolds(repos.accepted).collaborator).toBe(1);
    expect(openOwed().map((r) => [r.reason, r.attempts, r.github_login])).toEqual([
      ["unavailable", 1, TARGET_LOGIN],
      ["unavailable", 1, TARGET_LOGIN],
      ["unavailable", 1, TARGET_LOGIN],
    ]);

    // The admin listing shows what is owed, and never the login.
    const listing = await request("GET", "/admin/github-removals");
    const listed = (await listing.json()) as { open: number; records: Array<{ repo: string }> };
    expect(listing.status).toBe(200);
    expect(listed.open).toBe(3);
    expect(listed.records.map((r) => r.repo).sort()).toEqual(owed.map((o) => o.repo));
    expect(JSON.stringify(listed)).not.toContain(TARGET_LOGIN);

    // GitHub comes back; the owed work is done by doing it.
    github.failEverything = undefined;
    const later = await performOwedGithubRemovals(env());
    expect(later).toMatchObject({ examined: 3, done: 3, owed: [] });
    expectNothingLeft(repos);
    expect(owedRows().map((r) => [r.done_by_kind, r.github_login])).toEqual([
      ["owed_work", null],
      ["owed_work", null],
      ["owed_work", null],
    ]);
    expect(
      ((await (await request("GET", "/admin/github-removals")).json()) as { open: number }).open,
    ).toBe(0);
  });

  test("the dataset owner's removal still removes the NEMAR-side grant and answers 204", async () => {
    const dataset = addDataset();
    github.addInvitation(dataset, TARGET_LOGIN);
    seedGrant(dataset);
    github.failEverything = 503;

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    expect(auditDetails("dataset_collaborator_removed")).toMatchObject({ github: "unavailable" });
    expect(openOwed()).toEqual([
      expect.objectContaining({ repo: dataset, reason: "unavailable", source: "owner_removal" }),
    ]);
    expect(githubHolds(dataset).invitations).toBe(1);

    github.failEverything = undefined;
    expect(await performOwedGithubRemovals(env())).toMatchObject({ done: 1, owed: [] });
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
  });

  test("the deletion of an account still completes and says what is owed", async () => {
    const repos = seedThreeGrants();
    github.failEverything = 502;

    const res = await request("DELETE", `/admin/users/by-id/${targetId}`);
    const body = (await res.json()) as {
      deleted?: boolean;
      steps?: { github_repos_removed?: number; owed?: Array<{ repo: string; reason: string }> };
    };

    expect(res.status).toBe(200);
    expect(body.deleted).toBe(true);
    expect(grantRows()).toBe(0);
    expect(body.steps?.github_repos_removed).toBe(0);
    expect(body.steps?.owed?.map((o) => o.reason)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(JSON.stringify(auditDetails("user_deleted"))).not.toContain(TARGET_LOGIN);

    // The account is masked; the records still hold what the work needs, and finish it.
    github.failEverything = undefined;
    expect(await performOwedGithubRemovals(env())).toMatchObject({ done: 3 });
    expectNothingLeft(repos);
    expect(owedRows().every((r) => r.github_login === null)).toBe(true);
  });

  test("an invitation list that cannot be read is not 'no invitation'", async () => {
    const dataset = addDataset();
    github.addInvitation(dataset, TARGET_LOGIN);
    seedGrant(dataset);
    github.listStatus = { invitations: 500 };

    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as { repos_removed?: number; owed?: unknown };

    expect(res.status).toBe(200);
    expect(body.repos_removed).toBe(0);
    expect(body.owed).toEqual([{ repo: dataset, reason: "unavailable" }]);
    expect(githubHolds(dataset).invitations).toBe(1);
    expect(openOwed()).toHaveLength(1);

    github.listStatus = {};
    expect(await performOwedGithubRemovals(env())).toMatchObject({ done: 1, owed: [] });
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
  });

  test("GitHub stops answering in the middle: access is gone, the rest is owed and finished later", async () => {
    const repos: string[] = [];
    for (let n = 0; n < 3; n++) {
      const dataset = addDataset();
      const id = github.addInvitation(dataset, TARGET_LOGIN);
      seedGrant(dataset, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: id });
      repos.push(dataset);
    }
    // One repository at a time; the first one's two requests are answered and nothing after.
    Object.assign(ACCOUNT_REMOVAL_LIMITS, { pool: 1, deadlineMs: 500 });
    github.hangAfter = 2;

    const started = Date.now();
    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as { repos_removed?: number; owed?: unknown };

    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2_400);
    expect(grantRows()).toBe(0);
    expect(s3Rows()).toBe(0);
    expect(body.repos_removed).toBe(1);
    expect(body.owed).toEqual([
      { repo: repos[1], reason: "unavailable" },
      { repo: repos[2], reason: "budget" },
    ]);
    expect(githubHolds(repos[0] as string)).toEqual(NOTHING_ON_GITHUB);
    expect(githubHolds(repos[2] as string).invitations).toBe(1);
    expect(openOwed().map((r) => [r.repo, r.reason, r.attempts])).toEqual([
      [repos[1], "unavailable", 1],
      [repos[2], "budget", 0],
    ]);

    github.hangAfter = undefined;
    expect(await performOwedGithubRemovals(env())).toMatchObject({
      examined: 2,
      done: 2,
      owed: [],
    });
    for (const repo of repos) expect(githubHolds(repo)).toEqual(NOTHING_ON_GITHUB);
  });
});

describe("the request budget", () => {
  test("a budget of two repositories with three grants: the third is owed with `budget`", async () => {
    const repos: string[] = [];
    for (let n = 0; n < 3; n++) {
      const dataset = addDataset();
      const id = github.addInvitation(dataset, TARGET_LOGIN);
      seedGrant(dataset, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: id });
      repos.push(dataset);
    }
    // Two requests a repository (the collaborator, the recorded invitation).
    Object.assign(ACCOUNT_REMOVAL_LIMITS, { pool: 1, requests: 4 });

    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as { repos_removed?: number; owed?: unknown };

    expect(res.status).toBe(200);
    expect(body.repos_removed).toBe(2);
    expect(body.owed).toEqual([{ repo: repos[2], reason: "budget" }]);
    expect(auditDetails("user_revoked")).toMatchObject({
      owed: [{ repo: repos[2], reason: "budget" }],
    });
    expect(github.requests).toHaveLength(4);
    expect(githubHolds(repos[2] as string).invitations).toBe(1);
    expect(grantRows()).toBe(0);
  });
});

describe("who is asked about", () => {
  test("no handle, no recorded GitHub id, no recorded invitation: GitHub is not asked", async () => {
    db.query("UPDATE users SET github_username = NULL WHERE id = ?").run(targetId);
    seedGrant(addDataset());

    const res = await request("POST", "/admin/revoke/c4-target");

    expect(res.status).toBe(200);
    expect(grantRows()).toBe(0);
    expect(github.requests).toEqual([]);
    expect(owedRows()).toEqual([]);
  });

  test("no handle on the profile, a recorded invitation: it is cancelled by its id", async () => {
    db.query("UPDATE users SET github_username = NULL WHERE id = ?").run(targetId);
    const dataset = addDataset();
    const id = github.addInvitation(dataset, TARGET_LOGIN);
    seedGrant(dataset, { state: "pending", userId: TARGET_GITHUB_ID, invitationId: id });

    const res = await request("POST", "/admin/revoke/c4-target");

    expect(res.status).toBe(200);
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
    expect(openOwed()).toEqual([]);
  });

  test("a renamed account: a 404 for the old login proves nothing, and the owed work finds it by id", async () => {
    const dataset = addDataset();
    github.addCollaborator(dataset, TARGET_LOGIN);
    seedGrant(dataset, { state: "accepted", userId: TARGET_GITHUB_ID });
    github.renameUser(TARGET_LOGIN, "c4-renamed-");

    const res = await request("POST", "/admin/revoke/c4-target");
    const body = (await res.json()) as { repos_removed?: number; owed?: unknown };

    expect(res.status).toBe(200);
    expect(grantRows()).toBe(0);
    expect(body.repos_removed).toBe(0);
    expect(body.owed).toEqual([{ repo: dataset, reason: "unproven" }]);
    expect(githubHolds(dataset).collaborator).toBe(1);
    expect(openOwed()).toEqual([
      expect.objectContaining({ work: "resolve", github_user_id: TARGET_GITHUB_ID }),
    ]);

    expect(await performOwedGithubRemovals(env())).toMatchObject({ done: 1, owed: [] });
    expect(githubHolds(dataset)).toEqual(NOTHING_ON_GITHUB);
  });

  test("the dataset owner's removal reaches a renamed account by its recorded id", async () => {
    const dataset = addDataset();
    github.addCollaborator(dataset, TARGET_LOGIN);
    github.addCollaborator(dataset, OTHER_LOGIN);
    seedGrant(dataset, { state: "accepted", userId: TARGET_GITHUB_ID });
    github.renameUser(TARGET_LOGIN, "c4-renamed-");

    const res = await request("DELETE", `/datasets/${dataset}/collaborators/c4-target`);

    expect(res.status).toBe(204);
    expect(github.collaborators(dataset).map((c) => c.login)).toEqual([OTHER_LOGIN]);
  });
});

describe("a deletion whose tombstone fails", () => {
  test("the account stands, its grants stand, and no GitHub work is left owed or done", async () => {
    const repos = seedThreeGrants();
    const failing = interceptingD1(
      realD1(db),
      () => {},
      (statements) => {
        if (statements.some((s) => s.sql.includes("DELETE FROM user_s3_permissions"))) {
          throw new Error("D1 is unavailable (injected)");
        }
      },
    );

    const res = await request("DELETE", `/admin/users/by-id/${targetId}`, failing);

    expect(res.status).toBe(500);
    expect(grantRows()).toBe(3);
    expect(owedRows()).toEqual([]);
    expect(github.requests).toEqual([]);
    expect(githubHolds(repos.pending).invitations).toBe(1);
  });
});
