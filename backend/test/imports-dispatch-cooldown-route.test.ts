/**
 * Real POST /admin/imports/dispatch-cooldown route tests (#981).
 *
 * `recover --execute` verifies each target (reclassifying a `complete` row to
 * `incomplete` with next_retry_at = now, or leaving an already
 * failed/quarantined row as-is) and then dispatches onboard-openneuro.yml
 * itself; without this route the Phase-2 retry cron (sweepImportRetries,
 * services/import-retry.ts) would see the same cron-eligible row and due
 * next_retry_at on its next tick and re-dispatch it a second time. This
 * route pushes next_retry_at forward for every status the cron would still
 * consider (incomplete/failed/quarantined) so it backs off regardless of
 * which of those a target landed on. No S3/GitHub calls on this path, so
 * the full route (validation, the UPDATE, the audit log) is exercised
 * against a real D1.
 */

import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import { parseSqliteUtc } from "../src/services/auto-import";
import {
  IMPORT_RETRY_CANDIDATES_QUERY,
  LEASED_SOURCE_IDS_QUERY,
} from "../src/services/import-retry";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const ADMIN_KEY = "cooldown-admin-key-0123456789abcdef0123456789ab";
const USER_KEY = "cooldown-user-key-0123456789abcdef0123456789abc";

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;

async function seedAdmin(): Promise<void> {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('cooldownadmin', 'cooldownadmin@example.org', 'x', 'approved', 'admin', 1)`,
  );
  const u = db
    .query<{ id: number }, []>("SELECT id FROM users WHERE username='cooldownadmin'")
    .get();
  if (!u) throw new Error("seed: admin insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
}

async function seedNonAdmin(): Promise<void> {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('cooldownuser', 'cooldownuser@example.org', 'x', 'approved', 'member', 1)`,
  );
  const u = db
    .query<{ id: number }, []>("SELECT id FROM users WHERE username='cooldownuser'")
    .get();
  if (!u) throw new Error("seed: user insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(USER_KEY),
    USER_KEY.slice(0, 8),
  );
}

function seedImportJob(datasetId: string, status: string): void {
  db.run(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, next_retry_at, created_at, updated_at)
     VALUES (?, 'openneuro', ?, 'copy', ?, datetime('now'), datetime('now'), datetime('now'))`,
    [datasetId, `ds${datasetId.slice(2)}`, status],
  );
}

function getNextRetryAt(datasetId: string): string {
  const row = db
    .query<{ next_retry_at: string }, [string]>(
      "SELECT next_retry_at FROM import_jobs WHERE dataset_id = ?",
    )
    .get(datasetId);
  if (!row) throw new Error(`no import_jobs row for ${datasetId}`);
  return row.next_retry_at;
}

function env(): Bindings {
  return { DB: realD1(db), ENVIRONMENT: "development" } as Bindings;
}

function postCooldown(datasetIds: unknown, apiKey = ADMIN_KEY): Promise<Response> {
  return app.request(
    "/admin/imports/dispatch-cooldown",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ dataset_ids: datasetIds }),
    },
    env(),
  );
}

beforeEach(async () => {
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  await seedAdmin();
});

describe("POST /admin/imports/dispatch-cooldown (#981)", () => {
  test("cools down every cron-eligible status (incomplete/failed/quarantined), leaves complete rows untouched", async () => {
    // Pins the WHERE against IMPORT_RETRY_CANDIDATES_QUERY's cron-eligible
    // status set (import-retry.ts): a `recover --execute` target can land
    // on any of incomplete/failed/quarantined depending on what it started
    // as (see /imports/:id/verify), and each of those is still a candidate
    // the retry cron could re-dispatch, so the cooldown must cover all
    // three. Only `complete` -- nothing left for the cron to re-dispatch --
    // is excluded.
    seedImportJob("on000001", "incomplete");
    seedImportJob("on000002", "failed");
    seedImportJob("on000003", "quarantined");
    seedImportJob("on000004", "complete");
    const completeBefore = getNextRetryAt("on000004");

    const res = await postCooldown(["on000001", "on000002", "on000003", "on000004"]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(3);

    for (const id of ["on000001", "on000002", "on000003"]) {
      const after = parseSqliteUtc(getNextRetryAt(id));
      expect(after).not.toBeNull();
      expect(after as number).toBeGreaterThan(Date.now());
    }

    expect(getNextRetryAt("on000004")).toBe(completeBefore);
  });

  test("ids with no import_jobs row don't count toward updated", async () => {
    seedImportJob("on000001", "incomplete");

    const res = await postCooldown(["on000001", "on999999"]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(1);
  });

  test("400 on an empty dataset_ids array", async () => {
    const res = await postCooldown([]);
    expect(res.status).toBe(400);
  });

  test("400 when dataset_ids is not an array of strings", async () => {
    const res = await postCooldown(["on000001", 42]);
    expect(res.status).toBe(400);
  });

  test("non-admin cannot set a dispatch cooldown", async () => {
    await seedNonAdmin();
    seedImportJob("on000001", "incomplete");
    const res = await postCooldown(["on000001"], USER_KEY);
    expect(res.status).toBe(403);
  });
});

describe("POST /admin/imports/dispatch-lease (ADR 0158)", () => {
  function postLease(sourceIds: unknown, apiKey = ADMIN_KEY): Promise<Response> {
    return app.request(
      "/admin/imports/dispatch-lease",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ source_ids: sourceIds }),
      },
      env(),
    );
  }
  const leased = () => {
    const now = new Date()
      .toISOString()
      .replace("T", " ")
      .replace(/\.\d+Z$/, "");
    return (db.query(LEASED_SOURCE_IDS_QUERY).all(now) as { resource_id: string }[]).map(
      (r) => r.resource_id,
    );
  };

  test("leases the operator's ids as the tick leases its own, and the retry lane leaves them", async () => {
    seedImportJob("on000001", "failed");
    db.run(
      "UPDATE import_jobs SET workflow_run_url = 'https://github.com/x/runs/1' WHERE dataset_id = 'on000001'",
    );
    const res = await postLease(["ds000001", "ds000002"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ leased: 2 });
    expect(leased().sort()).toEqual(["ds000001", "ds000002"]);
    // The run URL is cleared, so only the operator's run's first callback ends the lease early.
    expect(
      db.query("SELECT workflow_run_url FROM import_jobs WHERE dataset_id = 'on000001'").get(),
    ).toEqual({ workflow_run_url: null });
    const now = new Date()
      .toISOString()
      .replace("T", " ")
      .replace(/\.\d+Z$/, "");
    expect(db.query(IMPORT_RETRY_CANDIDATES_QUERY).all(now, 25)).toEqual([]);
  });

  test("refuses anything that is not an OpenNeuro id, and a non-admin", async () => {
    expect((await postLease(["on000001"])).status).toBe(400);
    expect((await postLease([])).status).toBe(400);
    await seedNonAdmin();
    expect((await postLease(["ds000001"], USER_KEY)).status).toBe(403);
    expect(leased()).toEqual([]);
  });
});
