/**
 * A mirror's content-recovery report and the availability finalize records (ADR 0164, #2868).
 *
 * The Worker's routes run for real over bun:sqlite with every migration applied: the admin routes
 * that record and read a report, behind the router's own authentication, and the import-state
 * callback that records finalize's data check. The bodies are the CLI's own: `recoveryReportBody`
 * builds the report from a recovery outcome, and `dataVerifiedPayload` builds the check.
 */

import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { recoveryCovers } from "../../shared/content-recovery-report";
import { keySetDigest, recoveryReportBody } from "../../src/lib/content-recovery-report";
import type { DatasetRecoveryOutcome } from "../../src/lib/fleet-content-recovery";
import { dataVerifiedPayload } from "../../src/lib/import-openneuro";
import { adminRoutes } from "../src/routes/admin";
import { RECOVERY_REPORT_AUDIT_ACTION } from "../src/routes/admin/import-recovery-report";
import { validateImportStateBody } from "../src/routes/callbacks/import-state";
import webhooks from "../src/routes/webhooks";
import { hashApiKey } from "../src/services/token";
import { validateImportStateBodyAtDev } from "./fixtures/import-state-dev/validator";
import { freshDb, realD1 } from "./helpers/d1";

const ADMIN_KEY = "recovery-report-admin-key-0123456789abcdef0123456789";
const MEMBER_KEY = "recovery-report-member-key-0123456789abcdef012345678";
const TOKEN = "recovery-report-webhook-token";
const MIRROR = "on000601";
const DEPOSIT = "nm000601";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const KEYS = [
  "SHA256E-s100--aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.edf",
  "SHA256E-s200--bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.edf",
  "SHA256E-s300--cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.edf",
] as const;

let db: Database;
let app: Hono;

const env = () => ({ DB: realD1(db), NEMAR_WEBHOOK_TOKEN: TOKEN, ENVIRONMENT: "test" }) as never;
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;

async function seedUser(username: string, role: string, key: string): Promise<void> {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES (?, ?, 'x', 'approved', ?, 1)`,
    [username, `${username}@example.org`, role],
  );
  const id = (db.query("SELECT id FROM users WHERE username = ?").get(username) as { id: number })
    .id;
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    id,
    await hashApiKey(key),
    key.slice(0, 8),
  );
}

function seedDataset(id: string, source: string | null): void {
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox,
                           github_repo, source)
     VALUES (?, 'A dataset', 1, 'active', 'private', 0, ?, ?)`,
    [id, `nemarDatasets/${id}`, source],
  );
  db.run(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, attempt_started_at)
     VALUES (?, 'openneuro', ?, 'finalize', 'finalizing', datetime('now', '-1 hour'))`,
    [id, `ds${id.slice(2)}`],
  );
}

/** What an applied recovery run returns: every key named, with its verdict. */
function outcome(
  datasetId: string,
  verdicts: Array<[string, "unrecoverable" | "failed" | "recovered"]>,
): DatasetRecoveryOutcome {
  const n = (a: string) => verdicts.filter(([, action]) => action === a).length;
  return {
    datasetId,
    action: n("failed") > 0 ? "failed" : "unrecoverable",
    measured: true,
    missing: verdicts.length,
    missingBytes: 100 * verdicts.length,
    recovered: n("recovered"),
    recoveredBytes: 100 * n("recovered"),
    unrecoverable: n("unrecoverable"),
    unrecoverableBytes: 100 * n("unrecoverable"),
    failed: n("failed"),
    keys: verdicts.map(([key, action]) => ({ key, size: 100, action })),
  };
}

const report = (id: string, method: string, key: string, body?: unknown) =>
  app.request(
    `/admin/imports/${id}/recovery-report`,
    {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env(),
    ctx,
  );

/** Record an applied run's report as the command does. */
async function record(o: DatasetRecoveryOutcome): Promise<Response> {
  return report(o.datasetId, "POST", ADMIN_KEY, recoveryReportBody(o, true));
}

const stored = (id: string) =>
  db.query("SELECT * FROM content_recovery_reports WHERE dataset_id = ?").get(id) as Record<
    string,
    unknown
  > | null;

/** Finalize's data check for `id`: `present` keys proven, and the keys of `missing` not backed. */
const check = (id: string, present: number, missing: readonly string[]) =>
  dataVerifiedPayload(`ds${id.slice(2)}`, id, {
    commit: COMMIT,
    keys: present,
    ...(missing.length > 0
      ? { missing: { count: missing.length, digest: keySetDigest(missing) } }
      : {}),
  });

const postState = (body: unknown) =>
  app.request(
    "/webhooks/import-state",
    {
      method: "POST",
      headers: { "X-Webhook-Token": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    env(),
    ctx,
  );

const job = (id: string) =>
  db
    .query(
      "SELECT status, data_verified_commit, data_verified_keys, data_keys_missing, data_missing_digest FROM import_jobs WHERE dataset_id = ?",
    )
    .get(id) as Record<string, unknown>;

beforeEach(async () => {
  db = freshDb();
  app = new Hono();
  app.route("/admin", adminRoutes);
  app.route("/webhooks", webhooks);
  await seedUser("nemaradmin", "admin", ADMIN_KEY);
  await seedUser("member", "member", MEMBER_KEY);
  seedDataset(MIRROR, "openneuro");
});

describe("the body an applied recovery run records", () => {
  const o = outcome(MIRROR, [
    [KEYS[0], "unrecoverable"],
    [KEYS[1], "failed"],
    [KEYS[2], "recovered"],
  ]);

  test("its digest is of the unrecoverable keys only: a failed key is counted, never in the set", () => {
    expect(recoveryReportBody(o, true)).toEqual({
      applied: true,
      missing: 3,
      recovered: 1,
      unrecoverable: 1,
      failed: 1,
      unrecoverable_bytes: 100,
      unrecoverable_digest: keySetDigest([KEYS[0]]),
    });
    // The set is a set: order and repeats do not change it, another key does.
    expect(keySetDigest([KEYS[1], KEYS[0], KEYS[0]])).toBe(keySetDigest([KEYS[0], KEYS[1]]));
    expect(keySetDigest([KEYS[0]])).not.toBe(keySetDigest([KEYS[1]]));
    expect(keySetDigest([])).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a read-only run, an unmeasured dataset and a dataset that is not a mirror record nothing", () => {
    expect(recoveryReportBody(o, false)).toBeNull();
    expect(recoveryReportBody({ ...o, measured: false }, true)).toBeNull();
    expect(recoveryReportBody({ ...o, datasetId: DEPOSIT }, true)).toBeNull();
    expect(recoveryReportBody({ ...o, datasetId: "xx099901" }, true)).toBeNull();
  });
});

describe("the recovery-report routes", () => {
  test("an applied run's report is recorded for a mirror, read back, and replaced by the next run", async () => {
    expect(await (await report(MIRROR, "GET", ADMIN_KEY)).json()).toEqual({ report: null });
    const first = await record(
      outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "failed"],
      ]),
    );
    expect(first.status).toBe(200);
    const read = (await (await report(MIRROR, "GET", ADMIN_KEY)).json()) as {
      report: Record<string, unknown>;
    };
    expect(read.report).toMatchObject({
      dataset_id: MIRROR,
      missing: 2,
      recovered: 0,
      unrecoverable: 1,
      failed: 1,
      unrecoverable_bytes: 100,
      unrecoverable_digest: keySetDigest([KEYS[0]]),
    });
    expect(typeof read.report.reported_at).toBe("string");
    expect(stored(MIRROR)?.reported_by).toBe(1);

    await record(
      outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "unrecoverable"],
      ]),
    );
    expect(stored(MIRROR)).toMatchObject({
      unrecoverable: 2,
      failed: 0,
      unrecoverable_digest: keySetDigest([KEYS[0], KEYS[1]]),
    });
    const audits = db
      .query("SELECT user_id, resource_id, details FROM audit_log WHERE action = ?")
      .all(RECOVERY_REPORT_AUDIT_ACTION) as Array<{ user_id: number; details: string }>;
    expect(audits).toHaveLength(2);
    expect(JSON.parse(audits[1]?.details ?? "{}")).toMatchObject({ unrecoverable: 2, failed: 0 });
  });

  test("a dataset that is not a mirror has no report: by its id, and by its source", async () => {
    seedDataset(DEPOSIT, null);
    seedDataset("on000602", null);
    const body = recoveryReportBody(outcome(MIRROR, [[KEYS[0], "unrecoverable"]]), true);
    for (const id of [DEPOSIT, "on000602", "on000699"]) {
      const res = await report(id, "POST", ADMIN_KEY, body);
      expect(res.status, id).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("not_mirror");
      expect(stored(id)).toBeNull();
    }
  });

  test("a read-only run's body, a bad digest and impossible counts are refused", async () => {
    const good = recoveryReportBody(outcome(MIRROR, [[KEYS[0], "unrecoverable"]]), true);
    for (const bad of [
      { ...good, applied: false },
      { ...good, unrecoverable_digest: "abc" },
      { ...good, unrecoverable: -1 },
      { ...good, missing: 0 },
      { ...good, failed: "0" },
    ]) {
      const res = await report(MIRROR, "POST", ADMIN_KEY, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(stored(MIRROR)).toBeNull();
  });

  test("only an administrator records or reads one", async () => {
    const body = recoveryReportBody(outcome(MIRROR, [[KEYS[0], "unrecoverable"]]), true);
    expect((await report(MIRROR, "POST", MEMBER_KEY, body)).status).toBe(403);
    expect((await report(MIRROR, "GET", MEMBER_KEY)).status).toBe(403);
    expect((await report(MIRROR, "POST", "no-such-key", body)).status).toBe(401);
    expect(stored(MIRROR)).toBeNull();
  });
});

describe("finalize's data check with keys missing, through the import-state callback", () => {
  test("the body passes the validator as dev had it, and the current one checks the two fields", () => {
    const body = check(MIRROR, 5, [KEYS[0]]);
    expect(validateImportStateBodyAtDev(body)).toBeNull();
    expect(validateImportStateBody(body)).toBeNull();
    // A full check's body is what it was before the fields existed.
    expect(Object.keys(check(MIRROR, 5, []))).not.toContain("data_keys_missing");
    const { data_missing_digest: _d, ...countOnly } = body;
    expect(validateImportStateBody(countOnly)).toBe(
      "data_keys_missing and data_missing_digest are sent together",
    );
    expect(validateImportStateBody({ ...body, data_keys_missing: 0 })).toContain(
      "positive integer",
    );
    expect(validateImportStateBody({ ...body, data_missing_digest: "xyz" })).toContain("SHA-256");
    const { data_verified_commit: _c, data_verified_keys: _k, ...noCheck } = body;
    expect(validateImportStateBody(noCheck)).toContain("only with the data check");
  });

  test("a mirror whose report covers exactly the missing keys has the check and the availability recorded", async () => {
    await record(
      outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "unrecoverable"],
      ]),
    );
    const res = await postState(check(MIRROR, 1, [KEYS[1], KEYS[0]]));
    expect(res.status).toBe(200);
    expect(job(MIRROR)).toEqual({
      status: "finalizing",
      data_verified_commit: COMMIT,
      data_verified_keys: 1,
      data_keys_missing: 2,
      data_missing_digest: keySetDigest([KEYS[0], KEYS[1]]),
    });
  });

  test("0 of N present is recorded as such", async () => {
    await record(
      outcome(
        MIRROR,
        KEYS.map((k) => [k, "unrecoverable"]),
      ),
    );
    expect((await postState(check(MIRROR, 0, KEYS))).status).toBe(200);
    expect(job(MIRROR)).toMatchObject({ data_verified_keys: 0, data_keys_missing: 3 });
  });

  test("a mirror whose recovery has not run is refused, and nothing of the post is recorded", async () => {
    const res = await postState({ ...check(MIRROR, 1, [KEYS[0]]), status: "complete" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("data_unverified");
    expect(body.error).toContain("content-recovery");
    expect(job(MIRROR)).toEqual({
      status: "finalizing",
      data_verified_commit: null,
      data_verified_keys: null,
      data_keys_missing: null,
      data_missing_digest: null,
    });
  });

  test("a report of another set is refused: a failed key, a key recovery never reached", async () => {
    // Recovery reported one key unrecoverable; the other key's read failed.
    await record(
      outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "failed"],
      ]),
    );
    expect((await postState(check(MIRROR, 1, [KEYS[0], KEYS[1]]))).status).toBe(409);
    // The same count, another key.
    expect((await postState(check(MIRROR, 2, [KEYS[2]]))).status).toBe(409);
    expect(job(MIRROR).data_verified_commit).toBeNull();
    // The reported key alone is covered.
    expect((await postState(check(MIRROR, 2, [KEYS[0]]))).status).toBe(200);
  });

  test("a dataset that is not a mirror is refused even with a report row for it", async () => {
    seedDataset(DEPOSIT, null);
    seedDataset("on000602", "upload");
    for (const id of [DEPOSIT, "on000602"]) {
      // No route records such a row; written here to show the callback does not lean on that.
      db.run(
        `INSERT INTO content_recovery_reports (dataset_id, missing, recovered, unrecoverable, failed,
                                               unrecoverable_bytes, unrecoverable_digest)
         VALUES (?, 1, 0, 1, 0, 100, ?)`,
        [id, keySetDigest([KEYS[0]])],
      );
      const res = await postState(check(id, 1, [KEYS[0]]));
      expect(res.status, id).toBe(409);
      expect(job(id).data_verified_commit, id).toBeNull();
      // The control: the same dataset's full check is recorded as before.
      expect((await postState(check(id, 2, []))).status, id).toBe(200);
      expect(job(id), id).toMatchObject({ data_verified_keys: 2, data_keys_missing: null });
    }
  });

  test("a later full check replaces a partial one, and a new attempt clears it", async () => {
    await record(outcome(MIRROR, [[KEYS[0], "unrecoverable"]]));
    await postState(check(MIRROR, 2, [KEYS[0]]));
    expect(job(MIRROR).data_keys_missing).toBe(1);
    await postState(check(MIRROR, 3, []));
    expect(job(MIRROR)).toMatchObject({
      data_verified_keys: 3,
      data_keys_missing: null,
      data_missing_digest: null,
    });
    await postState(check(MIRROR, 2, [KEYS[0]]));
    await postState({ ...check(MIRROR, 2, [KEYS[0]]), status: "preparing", stage: "prepare" });
    expect(job(MIRROR)).toEqual({
      status: "preparing",
      data_verified_commit: null,
      data_verified_keys: null,
      data_keys_missing: null,
      data_missing_digest: null,
    });
  });
});

describe("the one rule that reads a report", () => {
  const r = { unrecoverable: 2, unrecoverable_digest: keySetDigest([KEYS[0], KEYS[1]]) };
  test("covers the same set, and nothing else", () => {
    expect(recoveryCovers(r, { count: 2, digest: keySetDigest([KEYS[1], KEYS[0]]) })).toBe(true);
    expect(recoveryCovers(null, { count: 2, digest: r.unrecoverable_digest })).toBe(false);
    expect(recoveryCovers(undefined, { count: 2, digest: r.unrecoverable_digest })).toBe(false);
    expect(recoveryCovers(r, { count: 1, digest: r.unrecoverable_digest })).toBe(false);
    expect(recoveryCovers(r, { count: 2, digest: keySetDigest([KEYS[0], KEYS[2]]) })).toBe(false);
    // Nothing missing is never "covered": a full check needs no report.
    const none = { unrecoverable: 0, unrecoverable_digest: keySetDigest([]) };
    expect(recoveryCovers(none, { count: 0, digest: keySetDigest([]) })).toBe(false);
  });
});
