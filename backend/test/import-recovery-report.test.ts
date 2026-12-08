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
import { keySetDigestWeb, recoveryCovers } from "../../shared/content-recovery-report";
import { keySetDigest, recoveryReportBody } from "../../src/lib/content-recovery-report";
import type { DatasetRecoveryOutcome } from "../../src/lib/fleet-content-recovery";
import { dataVerifiedPayload } from "../../src/lib/import-openneuro";
import { adminRoutes } from "../src/routes/admin";
import { RECOVERY_REPORT_AUDIT_ACTION } from "../src/routes/admin/import-recovery-report";
import { validateImportStateBody } from "../src/routes/callbacks/import-state";
import webhooks from "../src/routes/webhooks";
import { computeVersionIntegrity } from "../src/services/import-integrity";
import {
  decideRetryAction,
  judgedIntegrity,
  reclassifyCompleteRows,
} from "../src/services/import-retry";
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

/** The tree every case measures: the three keys. */
const TREE = { count: KEYS.length, digest: keySetDigest(KEYS) };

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
    recoveredSizeOnly: 0,
    unrecoverable: n("unrecoverable"),
    unrecoverableBytes: 100 * n("unrecoverable"),
    failed: n("failed"),
    tree: TREE,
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

/** Finalize's data check for `id` over the three-key tree: the keys of `missing` not backed. */
const check = (id: string, missing: readonly string[], treeDigest = TREE.digest) =>
  dataVerifiedPayload(`ds${id.slice(2)}`, id, {
    commit: COMMIT,
    keys: KEYS.length - missing.length,
    ...(missing.length > 0
      ? { missing: { count: missing.length, digest: keySetDigest(missing), treeDigest } }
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
      "SELECT status, data_verified_commit, data_verified_keys, data_keys_missing, data_missing_digest, data_tree_digest FROM import_jobs WHERE dataset_id = ?",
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
      recovered_size_only: 0,
      unrecoverable: 1,
      failed: 1,
      unrecoverable_bytes: 100,
      unrecoverable_digest: keySetDigest([KEYS[0]]),
      tree_keys: 3,
      tree_digest: TREE.digest,
    });
    // A key recovered on its size and a pin alone is counted apart from a verified copy (#2900).
    const sizeOnly = outcome(MIRROR, [[KEYS[2], "recovered"]]);
    (sizeOnly.keys[0] as { verification?: string }).verification = "size-and-pin";
    expect(recoveryReportBody(sizeOnly, true)).toMatchObject({
      recovered: 1,
      recovered_size_only: 1,
    });
    // The set is a set: order and repeats do not change it, another key does.
    expect(keySetDigest([KEYS[1], KEYS[0], KEYS[0]])).toBe(keySetDigest([KEYS[0], KEYS[1]]));
    expect(keySetDigest([KEYS[0]])).not.toBe(keySetDigest([KEYS[1]]));
    expect(keySetDigest([])).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the Worker's digest of a set is the CLI's", async () => {
    for (const set of [[], [KEYS[0]], [KEYS[2], KEYS[0], KEYS[0], KEYS[1]]]) {
      expect(await keySetDigestWeb(set)).toBe(keySetDigest(set));
    }
  });

  test("a key the source holds that recovery could not prove is not in the set, or its count", () => {
    // An unpinned object above 5 GB: `unrecoverable` to the recovery, present at the source.
    const big = outcome(MIRROR, [
      [KEYS[0], "unrecoverable"],
      [KEYS[1], "unrecoverable"],
    ]);
    (big.keys[1] as { sourceHoldsUnproven?: boolean }).sourceHoldsUnproven = true;
    expect(recoveryReportBody(big, true)).toMatchObject({
      missing: 2,
      unrecoverable: 1,
      unrecoverable_bytes: 100,
      unrecoverable_digest: keySetDigest([KEYS[0]]),
    });
  });

  test("an outcome that does not say which tree it measured records nothing", () => {
    const { tree: _tree, ...untied } = o;
    expect(recoveryReportBody(untied, true)).toBeNull();
  });

  test("a read-only run, an unmeasured dataset and a dataset that is not a mirror record nothing", () => {
    expect(recoveryReportBody(o, false)).toBeNull();
    expect(recoveryReportBody({ ...o, measured: false }, true)).toBeNull();
    expect(recoveryReportBody({ ...o, datasetId: DEPOSIT }, true)).toBeNull();
    expect(recoveryReportBody({ ...o, datasetId: "xx099901" }, true)).toBeNull();
  });
});

describe("the recovery-report routes", () => {
  const publishedAvailability = () =>
    db
      .query(
        `SELECT keys_present, keys_total, source, version, measured_at
         FROM dataset_availability_published WHERE dataset_id = ?`,
      )
      .get(MIRROR);

  function publishMirror() {
    db.run("UPDATE datasets SET visibility = 'public' WHERE dataset_id = ?", [MIRROR]);
    db.run(
      `INSERT INTO dataset_versions (dataset_id, version, doi, created_at)
       VALUES (?, '1.0.0', '10.0000/test', '2026-12-01 00:00:00')`,
      [MIRROR],
    );
  }

  const versionedRun = (version?: string) =>
    record({
      ...outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "recovered"],
      ]),
      version,
    });

  test("a newer recovery report replaces the published import check", async () => {
    publishMirror();
    db.run(
      `INSERT INTO dataset_availability_published
         (dataset_id, keys_present, keys_total, source, version, measured_at, updated_at)
       VALUES (?, 1, 3, 'import_check', 'v1.0.0', '2026-12-01 00:00:00', '2026-12-01 00:00:00')`,
      [MIRROR],
    );
    const res = await versionedRun("v1.0.0");
    expect(res.status).toBe(200);
    expect(publishedAvailability()).toEqual({
      keys_present: 2,
      keys_total: 3,
      source: "content_recovery",
      version: "v1.0.0",
      measured_at: stored(MIRROR)?.reported_at,
    });
  });

  test("an older recovery report cannot replace the published measurement", async () => {
    publishMirror();
    db.run(
      `INSERT INTO dataset_availability_published
         (dataset_id, keys_present, keys_total, source, version, measured_at, updated_at)
       VALUES (?, 1, 3, 'import_check', 'v1.0.0', '2099-01-01 00:00:00', '2099-01-01 00:00:00')`,
      [MIRROR],
    );
    const before = publishedAvailability();
    expect((await versionedRun("v1.0.0")).status).toBe(200);
    expect(String(stored(MIRROR)?.reported_at) < "2099-01-01 00:00:00").toBe(true);
    expect(publishedAvailability()).toEqual(before);
  });

  test("only a report for the current public version creates a published measurement", async () => {
    publishMirror();
    db.run("UPDATE datasets SET visibility = 'private' WHERE dataset_id = ?", [MIRROR]);
    expect((await versionedRun("v1.0.0")).status).toBe(200);
    expect(publishedAvailability()).toBeNull();
    db.run("UPDATE datasets SET visibility = 'public' WHERE dataset_id = ?", [MIRROR]);
    db.run(
      `INSERT INTO dataset_versions (dataset_id, version, doi, created_at)
       VALUES (?, 'v2.0.0', '10.0000/test2', '2026-12-02 00:00:00')`,
      [MIRROR],
    );
    expect((await versionedRun()).status).toBe(200);
    expect((await versionedRun("v1.0.0")).status).toBe(200);
    expect(publishedAvailability()).toBeNull();
    expect((await versionedRun("v2.0.0")).status).toBe(200);
    expect(publishedAvailability()).toMatchObject({
      version: "v2.0.0",
      source: "content_recovery",
    });
  });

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
    expect(JSON.parse(audits[1]?.details ?? "{}")).toMatchObject({
      unrecoverable: 2,
      failed: 0,
      // The size-only count is recorded in the audit entry; the stored row does not carry it.
      recovered_size_only: 0,
    });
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
      { ...good, tree_digest: "ABC" },
      { ...good, tree_keys: 0 },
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
    const body = check(MIRROR, [KEYS[0]]);
    expect(validateImportStateBodyAtDev(body)).toBeNull();
    expect(validateImportStateBody(body)).toBeNull();
    // A full check's body is what it was before the fields existed.
    expect(Object.keys(check(MIRROR, []))).toEqual(Object.keys(check(MIRROR, [])).slice(0, 7));
    expect(Object.keys(check(MIRROR, []))).not.toContain("data_keys_missing");
    const { data_missing_digest: _d, ...countOnly } = body;
    const { data_tree_digest: _t, ...noTree } = body;
    for (const partial of [countOnly, noTree]) {
      expect(validateImportStateBody(partial)).toBe(
        "data_keys_missing, data_missing_digest and data_tree_digest are sent together",
      );
    }
    expect(validateImportStateBody({ ...body, data_tree_digest: "xyz" })).toContain("SHA-256");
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
    const res = await postState(check(MIRROR, [KEYS[1], KEYS[0]]));
    expect(res.status).toBe(200);
    expect(job(MIRROR)).toEqual({
      status: "finalizing",
      data_verified_commit: COMMIT,
      data_verified_keys: 1,
      data_keys_missing: 2,
      data_missing_digest: keySetDigest([KEYS[0], KEYS[1]]),
      data_tree_digest: TREE.digest,
    });
  });

  test("a report of another tree is refused: an earlier snapshot's recovery", async () => {
    await record(
      outcome(MIRROR, [
        [KEYS[0], "unrecoverable"],
        [KEYS[1], "unrecoverable"],
      ]),
    );
    // The same missing keys; the tree finalize read names another third key.
    const other = keySetDigest([KEYS[0], KEYS[1], "SHA256E-s9--other.edf"]);
    expect((await postState(check(MIRROR, [KEYS[0], KEYS[1]], other))).status).toBe(409);
    expect(job(MIRROR).data_verified_commit).toBeNull();
    // And a tree of another size: one more key present than the report's tree held.
    const bigger = { ...check(MIRROR, [KEYS[0], KEYS[1]]), data_verified_keys: 2 };
    expect((await postState(bigger)).status).toBe(409);
    expect((await postState(check(MIRROR, [KEYS[0], KEYS[1]]))).status).toBe(200);
  });

  test("0 of N present is recorded as such", async () => {
    await record(
      outcome(
        MIRROR,
        KEYS.map((k) => [k, "unrecoverable"]),
      ),
    );
    expect((await postState(check(MIRROR, KEYS))).status).toBe(200);
    expect(job(MIRROR)).toMatchObject({ data_verified_keys: 0, data_keys_missing: 3 });
  });

  test("a mirror whose recovery has not run is refused, and nothing of the post is recorded", async () => {
    const res = await postState({ ...check(MIRROR, [KEYS[0]]), status: "complete" });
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
      data_tree_digest: null,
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
    expect((await postState(check(MIRROR, [KEYS[0], KEYS[1]]))).status).toBe(409);
    // The same count, another key.
    expect((await postState(check(MIRROR, [KEYS[2]]))).status).toBe(409);
    expect(job(MIRROR).data_verified_commit).toBeNull();
    // The reported key alone is covered.
    expect((await postState(check(MIRROR, [KEYS[0]]))).status).toBe(200);
  });

  test("a dataset that is not a mirror is refused even with a report row for it", async () => {
    seedDataset(DEPOSIT, null);
    seedDataset("on000602", "upload");
    for (const id of [DEPOSIT, "on000602"]) {
      // No route records such a row; written here to show the callback does not lean on that.
      db.run(
        `INSERT INTO content_recovery_reports (dataset_id, missing, recovered, unrecoverable, failed,
                                               unrecoverable_bytes, unrecoverable_digest,
                                               tree_keys, tree_digest)
         VALUES (?, 1, 0, 1, 0, 100, ?, 3, ?)`,
        [id, keySetDigest([KEYS[0]]), TREE.digest],
      );
      const res = await postState(check(id, [KEYS[0]]));
      expect(res.status, id).toBe(409);
      expect(job(id).data_verified_commit, id).toBeNull();
      // The control: the same dataset's full check is recorded as before.
      expect((await postState(check(id, []))).status, id).toBe(200);
      expect(job(id), id).toMatchObject({ data_verified_keys: 3, data_keys_missing: null });
    }
  });

  test("a later full check replaces a partial one, and a new attempt clears it", async () => {
    await record(outcome(MIRROR, [[KEYS[0], "unrecoverable"]]));
    await postState(check(MIRROR, [KEYS[0]]));
    expect(job(MIRROR).data_keys_missing).toBe(1);
    await postState(check(MIRROR, []));
    expect(job(MIRROR)).toMatchObject({
      data_verified_keys: 3,
      data_keys_missing: null,
      data_missing_digest: null,
      data_tree_digest: null,
    });
    await postState(check(MIRROR, [KEYS[0]]));
    expect(job(MIRROR).data_tree_digest).toBe(TREE.digest);
    await postState({ ...check(MIRROR, [KEYS[0]]), status: "preparing", stage: "prepare" });
    expect(job(MIRROR)).toEqual({
      status: "preparing",
      data_verified_commit: null,
      data_verified_keys: null,
      data_keys_missing: null,
      data_missing_digest: null,
      data_tree_digest: null,
    });
  });
});

describe("the one rule that reads a report", () => {
  const r = {
    unrecoverable: 2,
    unrecoverable_digest: keySetDigest([KEYS[0], KEYS[1]]),
    tree_keys: TREE.count,
    tree_digest: TREE.digest,
  };
  const two = { count: 2, digest: r.unrecoverable_digest };
  test("covers the same set in the same tree, and nothing else", () => {
    expect(recoveryCovers(r, { count: 2, digest: keySetDigest([KEYS[1], KEYS[0]]) }, TREE)).toBe(
      true,
    );
    expect(recoveryCovers(null, two, TREE)).toBe(false);
    expect(recoveryCovers(undefined, two, TREE)).toBe(false);
    expect(recoveryCovers(r, { count: 1, digest: r.unrecoverable_digest }, TREE)).toBe(false);
    expect(recoveryCovers(r, { count: 2, digest: keySetDigest([KEYS[0], KEYS[2]]) }, TREE)).toBe(
      false,
    );
    // Another tree: the same size with another key, and another size with the same digest.
    const otherTree = keySetDigest([KEYS[0], KEYS[1], "SHA256E-s9--other.edf"]);
    expect(recoveryCovers(r, two, { count: 3, digest: otherTree })).toBe(false);
    expect(recoveryCovers(r, two, { count: 4, digest: TREE.digest })).toBe(false);
    // Nothing missing is never "covered": a full check needs no report.
    const none = { ...r, unrecoverable: 0, unrecoverable_digest: keySetDigest([]) };
    expect(recoveryCovers(none, { count: 0, digest: keySetDigest([]) }, TREE)).toBe(false);
  });
});

describe("migration 0186's checks", () => {
  const insert = (over: Record<string, unknown>) => {
    const row = {
      dataset_id: "on000650",
      missing: 1,
      recovered: 0,
      unrecoverable: 1,
      failed: 0,
      unrecoverable_bytes: 100,
      unrecoverable_digest: keySetDigest([KEYS[0]]),
      tree_keys: 3,
      tree_digest: TREE.digest,
      ...over,
    };
    const cols = Object.keys(row);
    db.query(
      `INSERT INTO content_recovery_reports (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    ).run(...(Object.values(row) as Array<string | number>));
  };
  test("a negative count and a digest that is not 64 lower-case hex digits are refused", () => {
    for (const bad of [
      { missing: -1 },
      { recovered: -1 },
      { unrecoverable: -1 },
      { failed: -1 },
      { unrecoverable_bytes: -1 },
      { tree_keys: -1 },
      { unrecoverable_digest: "abc" },
      { unrecoverable_digest: TREE.digest.toUpperCase() },
      { unrecoverable_digest: `${TREE.digest.slice(0, 63)}g` },
      { tree_digest: "" },
      { tree_digest: `${TREE.digest}0` },
    ]) {
      expect(() => insert(bad), JSON.stringify(bad)).toThrow(/CHECK constraint failed/);
    }
    // The control: the row itself is accepted.
    insert({});
    expect(stored("on000650")?.unrecoverable).toBe(1);
  });
});

/**
 * The retry engine's reading of a gap (ADR 0164), through `reclassifyCompleteRows`, the sweep's
 * own entry, in production's environment. The bucket read is fenced to AWS in production, so the
 * sweep is given its integrity read as a dependency: the module's own comparison
 * (`computeVersionIntegrity`) over a manifest and a listing held here.
 */
describe("a published mirror with a gap and the reclassify sweep", () => {
  const prod = () => ({ DB: realD1(db), ENVIRONMENT: "production" }) as never;
  const manifestOf = (keys: readonly string[]) => ({
    version: "1.0.0",
    files: Object.fromEntries(
      keys.map((key, i) => [`sub-0${i}/eeg/rec.edf`, { key, size: 100 * (i + 1) }]),
    ),
  });
  /** The bucket holds `present` (at their declared sizes) of the three keys the manifest names. */
  const bucket =
    (present: readonly string[]) => async (): Promise<ReturnType<typeof computeVersionIntegrity>> =>
      computeVersionIntegrity(
        manifestOf(KEYS),
        new Map(
          present.map((key) => [key, 100 * (KEYS.indexOf(key as (typeof KEYS)[number]) + 1)]),
        ),
      );
  /** The job as a finished import leaves it: complete, never integrity-checked. */
  function completed(id: string): void {
    db.run(
      "UPDATE import_jobs SET status = 'complete', completed_at = datetime('now'), integrity_checked_at = NULL WHERE dataset_id = ?",
      [id],
    );
  }
  const state = (id: string) =>
    db
      .query(
        "SELECT status, integrity_checked_at IS NOT NULL AS checked FROM import_jobs WHERE dataset_id = ?",
      )
      .get(id) as { status: string; checked: number };

  test("a mirror whose missing keys are its recorded, covered gap is left complete", async () => {
    await record(outcome(MIRROR, [[KEYS[2], "unrecoverable"]]));
    expect((await postState(check(MIRROR, [KEYS[2]]))).status).toBe(200);
    completed(MIRROR);
    const result = await reclassifyCompleteRows(prod(), 10, { verify: bucket([KEYS[0], KEYS[1]]) });
    expect(result).toEqual({ checked: 1, reclassified: 0 });
    expect(state(MIRROR)).toEqual({ status: "complete", checked: 1 });
    // The catalog still says the data is not all there.
    const d = db.query("SELECT data_complete FROM datasets WHERE dataset_id = ?").get(MIRROR) as {
      data_complete: number | null;
    };
    expect(d.data_complete).toBe(0);
  });

  test("a mirror whose gap grew is reclassified: a key that was present is now missing", async () => {
    await record(outcome(MIRROR, [[KEYS[2], "unrecoverable"]]));
    await postState(check(MIRROR, [KEYS[2]]));
    completed(MIRROR);
    const result = await reclassifyCompleteRows(prod(), 10, { verify: bucket([KEYS[0]]) });
    expect(result).toEqual({ checked: 1, reclassified: 1 });
    expect(state(MIRROR).status).toBe("incomplete");
  });

  test("a mirror whose gap moved is reclassified: as many keys missing, and not the recorded ones", async () => {
    await record(outcome(MIRROR, [[KEYS[2], "unrecoverable"]]));
    await postState(check(MIRROR, [KEYS[2]]));
    completed(MIRROR);
    // The recorded key came back and another, which was present, is gone.
    const result = await reclassifyCompleteRows(prod(), 10, {
      verify: bucket([KEYS[0], KEYS[2]]),
    });
    expect(result).toEqual({ checked: 1, reclassified: 1 });
    expect(state(MIRROR).status).toBe("incomplete");
  });

  test("a mirror with a gap and no covering record is reclassified: no check, no report, a replaced report", async () => {
    // A full check on record, and a key gone since.
    await postState(check(MIRROR, []));
    completed(MIRROR);
    expect(
      (await reclassifyCompleteRows(prod(), 10, { verify: bucket([KEYS[0], KEYS[1]]) }))
        .reclassified,
    ).toBe(1);
    // A gap on record whose report a later run replaced with another set.
    seedDataset("on000603", "openneuro");
    await record(outcome("on000603", [[KEYS[2], "unrecoverable"]]));
    await postState(check("on000603", [KEYS[2]]));
    await record(outcome("on000603", [[KEYS[1], "unrecoverable"]]));
    completed("on000603");
    db.run("UPDATE import_jobs SET integrity_checked_at = datetime('now') WHERE dataset_id = ?", [
      MIRROR,
    ]);
    const second = await reclassifyCompleteRows(prod(), 10, { verify: bucket([KEYS[0], KEYS[1]]) });
    expect(second.reclassified).toBe(1);
    expect(state("on000603").status).toBe("incomplete");
  });

  test("a dataset that is not a mirror is reclassified with the same gap, the same record and the same report", async () => {
    seedDataset(DEPOSIT, null);
    for (const id of [DEPOSIT]) {
      db.run(
        `INSERT INTO content_recovery_reports (dataset_id, missing, recovered, unrecoverable, failed,
                                               unrecoverable_bytes, unrecoverable_digest,
                                               tree_keys, tree_digest)
         VALUES (?, 1, 0, 1, 0, 300, ?, 3, ?)`,
        [id, keySetDigest([KEYS[2]]), TREE.digest],
      );
      db.run(
        `UPDATE import_jobs SET data_verified_commit = ?, data_verified_keys = 2, data_keys_missing = 1,
                                data_missing_digest = ?, data_tree_digest = ? WHERE dataset_id = ?`,
        [COMMIT, keySetDigest([KEYS[2]]), TREE.digest, id],
      );
      completed(id);
    }
    db.run("UPDATE import_jobs SET integrity_checked_at = datetime('now') WHERE dataset_id = ?", [
      MIRROR,
    ]);
    const result = await reclassifyCompleteRows(prod(), 10, { verify: bucket([KEYS[0], KEYS[1]]) });
    expect(result).toEqual({ checked: 1, reclassified: 1 });
    expect(state(DEPOSIT).status).toBe("incomplete");
  });

  test("the retry lanes and the forced verify decide on the same judged reading", async () => {
    await record(outcome(MIRROR, [[KEYS[2], "unrecoverable"]]));
    await postState(check(MIRROR, [KEYS[2]]));
    const covered = await bucket([KEYS[0], KEYS[1]])();
    const grown = await bucket([KEYS[0]])();
    expect(await judgedIntegrity(realD1(db), MIRROR, covered)).toEqual({ complete: true });
    expect(await judgedIntegrity(realD1(db), MIRROR, grown)).toEqual({ complete: false });
    const decide = (verified: { complete: boolean }) =>
      decideRetryAction({
        now: Date.now(),
        verified,
        firstIncompleteAtMs: Date.now(),
        lastError: null,
        recoveryAttempts: 0,
        hasSourceId: true,
      }).action;
    expect(decide(await judgedIntegrity(realD1(db), MIRROR, covered))).toBe("recover");
    expect(decide(await judgedIntegrity(realD1(db), MIRROR, grown))).toBe("dispatch");
  });
});

describe("GET /admin/imports says whether a run of a job may be writing now", () => {
  const list = async (query: string) => {
    const res = await app.request(
      `/admin/imports${query}`,
      { headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
      env(),
      ctx,
    );
    return {
      status: res.status,
      imports: ((await res.json()) as { imports?: Array<Record<string, unknown>> }).imports ?? [],
    };
  };
  const flags = async () => {
    const { imports } = await list(`?dataset=${MIRROR}`);
    expect(imports).toHaveLength(1);
    return { leased: imports[0]?.dispatch_leased, open: imports[0]?.attempt_open };
  };
  const set = (sql: string) =>
    db.run(`UPDATE import_jobs SET ${sql} WHERE dataset_id = ?`, [MIRROR]);

  test("`dataset` keeps one job, and refuses what is not a dataset id", async () => {
    seedDataset("on000602", "openneuro");
    expect((await list("")).imports).toHaveLength(2);
    const one = await list(`?dataset=${MIRROR}`);
    expect(one.imports.map((j) => j.dataset_id)).toEqual([MIRROR]);
    expect((await list("?dataset=on000699")).imports).toEqual([]);
    expect((await list("?dataset=nope")).status).toBe(400);
  });

  test("`attempt_open` is the attempt's age against the stuck sweep's six hours, whatever the failure's time", async () => {
    // The seed's attempt started an hour ago.
    expect((await flags()).open).toBe(1);
    // A failure newer than the attempt (one shard failed) does not close it.
    set("status = 'quarantined', completed_at = datetime('now')");
    expect((await flags()).open).toBe(1);
    set("attempt_started_at = datetime('now', '-7 hours')");
    expect((await flags()).open).toBe(0);
    set("attempt_started_at = NULL");
    expect((await flags()).open).toBe(0);
  });

  test("`dispatch_leased` follows the dispatch lease: live until the run calls back or the lease ends", async () => {
    set("status = 'failed'");
    expect((await flags()).leased).toBe(0);
    const leased = await app.request(
      "/admin/imports/dispatch-lease",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ source_ids: [`ds${MIRROR.slice(2)}`] }),
      },
      env(),
      ctx,
    );
    expect(leased.status).toBe(200);
    expect((await flags()).leased).toBe(1);
    // The run's first callback carries its URL: the lease is over.
    set(
      "workflow_run_url = 'https://example.org/run/1', updated_at = datetime('now', '+1 minutes')",
    );
    expect((await flags()).leased).toBe(0);
    // A lease past its time is over too.
    set("workflow_run_url = NULL");
    expect((await flags()).leased).toBe(1);
    db.run(
      "UPDATE audit_log SET details = json_set(details, '$.dispatched_until', datetime('now', '-1 minutes')) WHERE action = 'manual_import_dispatch'",
    );
    expect((await flags()).leased).toBe(0);
  });
});
