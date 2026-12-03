/**
 * Finalize's data check through the import-state callback (ADR 0152).
 *
 * The CLI builds the body (`dataVerifiedPayload`, the function finalize posts); the Worker's route
 * runs for real over bun:sqlite with every migration applied. The order of the release matters:
 * the onboard workflow's org copy and the CLI ship before the Worker that reads the fields, so the
 * body must pass the validator as `dev` had it (a frozen copy), which ignores fields it does not
 * know, and the route as it was must have left the row as the ordinary `finalizing` post would.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { dataVerifiedPayload } from "../../src/lib/import-openneuro";
import { validateImportStateBody } from "../src/routes/callbacks/import-state";
import webhooks from "../src/routes/webhooks";
import { validateImportStateBodyAtDev } from "./fixtures/import-state-dev/validator";
import { freshDb, realD1 } from "./helpers/d1";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const body = () => dataVerifiedPayload("ds000123", "on000123", { commit: COMMIT, keys: 184 });

describe("the data check's payload", () => {
  test("passes the import-state validator as dev had it: the new fields are ignored, not refused", () => {
    expect(validateImportStateBodyAtDev(body())).toBeNull();
    // The control: the frozen validator does refuse a body that is wrong in a field it knows.
    expect(validateImportStateBodyAtDev({ ...body(), status: "verified" })).not.toBeNull();
  });

  test("passes the current validator, which checks the two fields", () => {
    expect(validateImportStateBody(body())).toBeNull();
    const { data_verified_keys: _keys, ...commitOnly } = body();
    expect(validateImportStateBody(commitOnly)).toBe(
      "data_verified_commit and data_verified_keys are sent together",
    );
    expect(validateImportStateBody({ ...body(), data_verified_commit: "abc" })).toContain(
      "full commit id",
    );
    expect(validateImportStateBody({ ...body(), data_verified_keys: -1 })).toContain(
      "non-negative integer",
    );
  });
});

describe("the import-state route", () => {
  const TOKEN = "import-state-token";
  const post = async (db: ReturnType<typeof freshDb>, b: unknown) => {
    const app = new Hono();
    app.route("/webhooks", webhooks);
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => pending.push(p),
      passThroughOnException() {},
    };
    const res = await app.request(
      "/webhooks/import-state",
      {
        method: "POST",
        headers: { "X-Webhook-Token": TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify(b),
      },
      { DB: realD1(db), NEMAR_WEBHOOK_TOKEN: TOKEN, ENVIRONMENT: "test" } as never,
      ctx as never,
    );
    await Promise.allSettled(pending);
    return res;
  };
  const row = (db: ReturnType<typeof freshDb>) =>
    db
      .query(
        "SELECT status, attempt_started_at, data_verified_at, data_verified_commit, data_verified_keys FROM import_jobs WHERE dataset_id = 'on000123'",
      )
      .get() as Record<string, unknown>;

  test("a preparing post stamps the attempt and clears the previous attempt's check", async () => {
    const db = freshDb();
    db.run(
      `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, data_verified_at,
                                data_verified_commit, data_verified_keys)
       VALUES ('on000123', 'openneuro', 'ds000123', 'finalize', 'complete', '2026-01-01', ?, 9)`,
      [COMMIT],
    );
    // Even a preparing post that carries a check records none: the attempt has copied nothing.
    const res = await post(db, { ...body(), status: "preparing", stage: "prepare" });
    expect(res.status).toBe(200);
    const r = row(db);
    expect(r.status).toBe("preparing");
    expect(typeof r.attempt_started_at).toBe("string");
    expect(r.data_verified_at).toBeNull();
    expect(r.data_verified_commit).toBeNull();
    expect(r.data_verified_keys).toBeNull();
  });

  test("finalize's post records the check and moves nothing else", async () => {
    const db = freshDb();
    await post(db, { ...body(), status: "preparing", stage: "prepare" });
    db.run("UPDATE import_jobs SET status = 'finalizing', stage = 'finalize'");
    const res = await post(db, body());
    expect(res.status).toBe(200);
    const r = row(db);
    expect(r.status).toBe("finalizing");
    expect(r.data_verified_commit).toBe(COMMIT);
    expect(r.data_verified_keys).toBe(184);
    expect(typeof r.data_verified_at).toBe("string");
  });

  test("a check posted after the job completed is still recorded; a rolled-back job's is not", async () => {
    const db = freshDb();
    db.run(
      "INSERT INTO import_jobs (dataset_id, source, source_id, stage, status) VALUES ('on000123', 'openneuro', 'ds000123', 'finalize', 'complete')",
    );
    expect((await post(db, body())).status).toBe(200);
    expect(row(db).status).toBe("complete");
    expect(row(db).data_verified_commit).toBe(COMMIT);
    db.run(
      "UPDATE import_jobs SET status = 'rolled_back', data_verified_commit = NULL, data_verified_keys = NULL",
    );
    expect((await post(db, body())).status).toBe(200);
    expect(row(db).data_verified_commit).toBeNull();
  });
});
