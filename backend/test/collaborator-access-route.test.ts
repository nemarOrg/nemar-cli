/** CI TIER: unit-pure. Hono dispatch and auth against the real SQLite schema. */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { accountCopy } from "../../shared/contract/account-copy";
import {
  COLLABORATOR_ATTESTATION_VERSION,
  type CollaboratorAccess,
} from "../../shared/contract/collaborators";
import { datasetRoutes } from "../src/routes/datasets";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { nextTestDatasetId } from "./helpers/fixture-ids";

const OWNER_KEY = "access-fixture-owner-0123456789abcdef";
const PERSON_KEY = "access-fixture-person-0123456789abcdef";
const ATTESTATION = { version: COLLABORATOR_ATTESTATION_VERSION };
let db: Database;
let datasetId: string;
let otherPrefix: string;
let ownerId: number;
let personId: number;
let outsiderId: number;

async function addUser(name: string, key?: string): Promise<number> {
  const { lastInsertRowid } = db
    .query(
      `INSERT INTO users (username, email, password_hash, status, role, email_verified, service_access)
     VALUES (?, ?, 'x', 'approved', 'member', 1, 1)`,
    )
    .run(name, `${name}@nemar.test`);
  const id = Number(lastInsertRowid);
  if (key) {
    db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
      id,
      await hashApiKey(key),
      key.slice(0, 8),
    );
  }
  return id;
}

beforeEach(async () => {
  db = freshDb();
  datasetId = nextTestDatasetId();
  otherPrefix = nextTestDatasetId();
  ownerId = await addUser("tier-owner", OWNER_KEY);
  personId = await addUser("tier-person", PERSON_KEY);
  outsiderId = await addUser("tier-outsider");
  const { lastInsertRowid: datasetPk } = db
    .query(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, status)
     VALUES (?, 'Access fixture', ?, 'private', 'active')`,
    )
    .run(datasetId, ownerId);
  db.query(
    `INSERT INTO dataset_collaborators
       (dataset_id, user_id, access_type, granted_by, attested_at, attestation_version)
     VALUES (?, ?, 'invited', ?, '2026-01-01 00:00:00', 'earlier')`,
  ).run(datasetPk, personId, ownerId);
  db.query(
    `INSERT INTO user_s3_permissions (user_id, s3_prefix, permission, granted_by)
     VALUES (?, ?, 'read', ?), (?, ?, 'read_write', ?), (?, ?, 'read_write', ?)`,
  ).run(personId, datasetId, ownerId, ownerId, datasetId, ownerId, personId, otherPrefix, ownerId);
});

afterEach(() => db.close());

function change(
  username: string,
  access: CollaboratorAccess,
  opts: { key?: string; version?: string | null } = {},
): Promise<Response> {
  return new Hono<{ Bindings: Bindings; Variables: Variables }>()
    .route("/datasets", datasetRoutes)
    .request(
      `/datasets/${datasetId}/collaborators/${username}/access`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${opts.key ?? OWNER_KEY}`,
          "content-type": "application/json",
          "X-CLI-Version": "0.10.70",
        },
        body: JSON.stringify({
          access,
          ...(opts.version === null
            ? {}
            : { attestation: { version: opts.version ?? ATTESTATION.version } }),
        }),
      },
      { DB: realD1(db), ENVIRONMENT: "test" } as Bindings,
    );
}

function permission(user = personId, prefix = datasetId) {
  return db
    .query("SELECT permission FROM user_s3_permissions WHERE user_id = ? AND s3_prefix = ?")
    .get(user, prefix);
}

function record() {
  return db
    .query<{ granted_by: number; attested_at: string; attestation_version: string }, [number]>(
      "SELECT granted_by, attested_at, attestation_version FROM dataset_collaborators WHERE user_id = ?",
    )
    .get(personId);
}

function audits() {
  return db
    .query<{ user_id: number; details: string }, [string]>(
      "SELECT user_id, details FROM audit_log WHERE action = 'dataset_access_changed' AND resource_id = ? ORDER BY id",
    )
    .all(datasetId)
    .map(({ user_id, details }) => ({ user_id, details: JSON.parse(details) }));
}

describe("changing an existing collaborator's access tier", () => {
  test("read to write and back records the current attestation and one audit record per request", async () => {
    const upgraded = await change("tier-person", "write");
    expect(upgraded.status).toBe(200);
    expect(await upgraded.json()).toEqual({
      dataset_id: datasetId,
      user_id: personId,
      access: "write",
    });
    expect(permission()).toEqual({ permission: "read_write" });
    expect(record()).toMatchObject({
      granted_by: ownerId,
      attestation_version: COLLABORATOR_ATTESTATION_VERSION,
    });
    expect(
      Math.abs(Date.now() - Date.parse(`${record()?.attested_at.replace(" ", "T")}Z`)),
    ).toBeLessThan(60_000);
    expect(audits()).toHaveLength(1);

    db.query(
      "UPDATE dataset_collaborators SET attested_at = '2026-01-01 00:00:00' WHERE user_id = ?",
    ).run(personId);
    const downgraded = await change("tier-person", "read");
    expect(downgraded.status).toBe(200);
    expect(permission()).toEqual({ permission: "read" });
    expect(permission(personId, otherPrefix)).toEqual({ permission: "read_write" });
    expect(
      Math.abs(Date.now() - Date.parse(`${record()?.attested_at.replace(" ", "T")}Z`)),
    ).toBeLessThan(60_000);
    expect(audits()).toEqual([
      {
        user_id: ownerId,
        details: {
          grantee_user_id: personId,
          previous_granted_by: ownerId,
          from: "read",
          to: "write",
          attestation_version: COLLABORATOR_ATTESTATION_VERSION,
        },
      },
      {
        user_id: ownerId,
        details: {
          grantee_user_id: personId,
          previous_granted_by: ownerId,
          from: "write",
          to: "read",
          attestation_version: COLLABORATOR_ATTESTATION_VERSION,
        },
      },
    ]);
  });

  test("changing access without attestation returns the update instruction and writes nothing", async () => {
    const before = record();
    const res = await change("tier-person", "write", { version: null });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "attestation_required",
      error: accountCopy("collaborator.attestation.required"),
    });
    expect(record()).toEqual(before);
    expect(permission()).toEqual({ permission: "read" });
    expect(audits()).toEqual([]);
  });

  test("a stale attestation is refused and writes nothing", async () => {
    const before = record();
    const res = await change("tier-person", "write", { version: "outdated" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "attestation_required",
      error: accountCopy("collaborator.attestation.required"),
    });
    expect(record()).toEqual(before);
    expect(permission()).toEqual({ permission: "read" });
    expect(audits()).toEqual([]);
  });

  test("an unknown username, including an existing numeric account ID, is 404", async () => {
    expect((await change("unknown-account", "write")).status).toBe(404);
    expect((await change(String(personId), "write")).status).toBe(404);
    expect(permission()).toEqual({ permission: "read" });
    expect(audits()).toEqual([]);
  });

  test("a numeric username addresses its holder, not the account with that ID", async () => {
    db.query("UPDATE users SET username = ? WHERE id = ?").run(String(ownerId), personId);
    const res = await change(String(ownerId), "write");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user_id: personId });
    expect(permission()).toEqual({ permission: "read_write" });
  });

  test("a user without a collaborator grant is 404 and gains no permission", async () => {
    expect((await change("tier-outsider", "write")).status).toBe(404);
    expect(permission(outsiderId)).toBeNull();
    expect(audits()).toEqual([]);
  });

  test("the creator has fixed access", async () => {
    const res = await change("tier-owner", "read");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "owner_access_fixed" });
    expect(permission(ownerId)).toEqual({ permission: "read_write" });
    expect(audits()).toEqual([]);
  });

  test("a collaborator cannot change their own tier", async () => {
    expect((await change("tier-person", "write", { key: PERSON_KEY })).status).toBe(403);
    expect(permission()).toEqual({ permission: "read" });
    expect(audits()).toEqual([]);
  });

  test("an administrator changing the tier records who attested", async () => {
    const key = "access-fixture-admin-0123456789abcdef";
    const adminId = await addUser("tier-admin", key);
    db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(adminId);
    const res = await change("tier-person", "write", { key });
    expect(res.status).toBe(200);
    expect(record()).toMatchObject({
      granted_by: adminId,
      attestation_version: COLLABORATOR_ATTESTATION_VERSION,
    });
    expect(audits()).toMatchObject([
      { user_id: adminId, details: { previous_granted_by: ownerId } },
    ]);
  });
});
