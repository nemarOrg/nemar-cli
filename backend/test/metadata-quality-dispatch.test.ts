/**
 * The metadata completeness check's dispatch (ADR 0146, epic #2524 phase 1a.2): the owner's switch, the
 * eligibility, the run in flight, the backoff, the daily cap, the commit of the version's tag, the stamp,
 * the dispatch itself, the two hooks through their real callbacks, and the administrator's catalog run
 * through its real route behind the real auth middleware.
 *
 * Real engines throughout: bun:sqlite with every migration behind `realD1`, the real routers, real
 * WebCrypto tokens. The one external boundary, api.github.com, is a loopback stand-in that answers the
 * tag's commit and records each dispatch (helpers/metadata-quality-harness.ts); the S3 HEADs of the
 * manifest callback go to the same stand-in. No cron is involved anywhere.
 *
 * Ids: `nm0999xx` (the reserved fixture band of a local test database) where an administrator names the
 * dataset, and `on0999xx` (no OpenNeuro dataset has such a number, and the band is not reserved, so a
 * hook or the catalog may select it) where a generic selection must reach it.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { METADATA_CHECKER } from "../../shared/metadata-quality/version";
import { adminMiddleware, authMiddleware } from "../src/middleware/auth";
import { registerMetadataQualityAdminRoutes } from "../src/routes/admin/metadata-quality";
import {
  signManifestCallbackToken,
  verifyMetadataQualityCallbackToken,
} from "../src/services/github/callback-tokens";
import { VALIDATOR_VERSION } from "../src/services/github/shared";
import {
  METADATA_QUALITY_DAILY_CAP,
  METADATA_QUALITY_REPORT_DEADLINE_MINUTES,
  METADATA_QUALITY_STAMP_SQL,
  closeFailedAttempt,
  closeStoredStatement,
  dispatchMetadataQuality,
  pendingMetadataQualityAttempt,
  runMetadataQualitySweep,
  scheduleMetadataQualityReaderRun,
  scheduleMetadataQualityRun,
} from "../src/services/metadata-quality-dispatch";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { tagCommitOf } from "./helpers/github-tags";
import {
  CALLBACK_SECRET,
  DS,
  type GithubStandIn,
  collector,
  envFor,
  routeS3To,
  seedDataset,
  seedVersion,
  stampAttempt,
  stampsOf,
  startGithubStandIn,
  webhookApp,
} from "./helpers/metadata-quality-harness";

/** A dataset a hook or the catalog may select (outside the reserved fixture band). */
const ON = "on099991";
const ON2 = "on099992";
const V = "1.0.0";

let db: Database;
let gh: GithubStandIn;
const quiet = { log: console.log, warn: console.warn, error: console.error };

beforeAll(() => {
  gh = startGithubStandIn();
});
afterAll(() => gh.stop());
beforeEach(() => {
  gh.reset();
  db = freshDb();
});
afterEach(() => {
  console.log = quiet.log;
  console.warn = quiet.warn;
  console.error = quiet.error;
});

function seed(id: string, over: Parameters<typeof seedDataset>[2] = {}, versions = [V]): void {
  seedDataset(db, id, over);
  versions.forEach((v, i) => seedVersion(db, id, v, `2026-02-0${i + 1} 00:00:00`));
}

/** Record a quality row as the result route would, for the hooks and the catalog to read. */
function seedRecord(
  id: string,
  o: {
    version?: string;
    checker?: string;
    commit?: string;
    reader?: boolean;
    digest?: string;
  } = {},
): void {
  db.run(
    `INSERT INTO dataset_quality_records (dataset_id, dataset_version, namespace, checker_name,
       checker_version, source_commit, tool_commit, input_sha256, document, facts, computed_at)
     VALUES (?, ?, 'metadataQuality', 'nemar-metadata', ?, ?, ?, ?, '{"level":"dataset"}', ?, '2026-12-01T00:00:00Z')`,
    [
      id,
      o.version ?? V,
      o.checker ?? METADATA_CHECKER.version,
      o.commit ?? tagCommitOf(id, `v${o.version ?? V}`),
      "7".repeat(40),
      o.digest ?? "1".repeat(64),
      JSON.stringify({
        recordings: { total: 1, by_datatype: { eeg: 1 } },
        reader: o.reader
          ? {
              engine: "biosigio",
              version: "1.2.10",
              source_commit: o.commit ?? tagCommitOf(id, `v${o.version ?? V}`),
              index_sha256: "e".repeat(64),
            }
          : null,
        profiles: {},
      }),
    ],
  );
}

describe("the switch", () => {
  test("off, a dispatch answers disabled before any I/O (there is no database to read)", async () => {
    const env = { ENVIRONMENT: "production" } as Bindings;
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("disabled");
    expect(
      await dispatchMetadataQuality(
        { ...env, METADATA_QUALITY_DISPATCH: "true" } as Bindings,
        ON,
        V,
        "catalog",
      ),
    ).toBe("disabled");
    expect(gh.calls).toEqual([]);
  });

  test("off, the hooks hand nothing to waitUntil and touch nothing", () => {
    const c = collector();
    const env = { ENVIRONMENT: "production" } as Bindings;
    scheduleMetadataQualityRun(env, c.ctx.waitUntil.bind(c.ctx), ON, V, "hook:version");
    scheduleMetadataQualityReaderRun(env, c.ctx.waitUntil.bind(c.ctx), ON, "a".repeat(40));
    expect(c.count()).toBe(0);
    expect(gh.calls).toEqual([]);
  });

  test("on, a hook whose work fails never throws: the failure is caught and logged", async () => {
    const logged: string[] = [];
    console.error = (...a: unknown[]) => void logged.push(a.join(" "));
    const c = collector();
    // No database binding: the deferred work throws on its first read.
    const env = { ENVIRONMENT: "production", METADATA_QUALITY_DISPATCH: "1" } as Bindings;
    expect(() =>
      scheduleMetadataQualityRun(env, c.ctx.waitUntil.bind(c.ctx), ON, V, "hook:version"),
    ).not.toThrow();
    expect(() =>
      scheduleMetadataQualityRun(
        env,
        () => {
          throw new Error("waitUntil is broken");
        },
        ON,
        V,
        "hook:version",
      ),
    ).not.toThrow();
    await c.settle();
    expect(logged.some((l) => l.includes("hook:version on099991@1.0.0 failed"))).toBe(true);
  });

  test("a hook never selects an id of the reserved fixture band", () => {
    const c = collector();
    scheduleMetadataQualityRun(envFor(db), c.ctx.waitUntil.bind(c.ctx), DS, V, "hook:version");
    expect(c.count()).toBe(0);
  });
});

describe("the dispatch", () => {
  test("dispatched: the payload has the five fields, the token verifies over the stamp", async () => {
    seed(ON, { sweepStamps: '{"metadata_quality_claimed_at":"x","metadata_quality_error":"y"}' });
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "catalog")).toBe("dispatched");
    const [d] = gh.dispatches();
    expect(d?.event_type).toBe("run-metadata-quality");
    const p = d?.client_payload as Record<string, string>;
    expect(Object.keys(p).sort()).toEqual(
      ["callback_token", "commit", "dataset_id", "environment", "version"].sort(),
    );
    const commit = tagCommitOf(ON, "v1.0.0");
    expect(p).toMatchObject({ dataset_id: ON, version: V, commit, environment: "production" });
    const s = stampsOf(db, ON);
    expect(s.metadata_quality_nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(s).toMatchObject({
      metadata_quality_attempt_version: V,
      metadata_quality_attempt_commit: commit,
      metadata_quality_failures: 0,
    });
    expect(s.metadata_quality_day).toBe(new Date().toISOString().slice(0, 10));
    expect(s.metadata_quality_claimed_at).toBeUndefined();
    expect(s.metadata_quality_error).toBeUndefined();
    expect(
      await verifyMetadataQualityCallbackToken(
        p.callback_token as string,
        { datasetId: ON, version: V, commit, nonce: s.metadata_quality_nonce as string },
        CALLBACK_SECRET,
      ),
    ).toBe(true);
  });

  test("a non-production Worker names the dev environment", async () => {
    seed(ON);
    expect(
      await dispatchMetadataQuality(envFor(db, { ENVIRONMENT: "development" }), ON, V, "catalog"),
    ).toBe("dispatched");
    expect(gh.dispatches()[0]?.client_payload.environment).toBe("dev");
  });

  test("not_eligible: no row, not active, no such version, tombstoned, a malformed version", async () => {
    seed(ON, { status: "archived" });
    seed(ON2, { ezidStatus: "unavailable" });
    const env = envFor(db);
    expect(await dispatchMetadataQuality(env, "on099999", V, "catalog")).toBe("not_eligible");
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("not_eligible");
    expect(await dispatchMetadataQuality(env, ON2, V, "catalog")).toBe("not_eligible");
    seed("on099993");
    expect(await dispatchMetadataQuality(env, "on099993", "2.0.0", "catalog")).toBe("not_eligible");
    expect(await dispatchMetadataQuality(env, "on099993", "v1.0.0", "catalog")).toBe(
      "not_eligible",
    );
    expect(gh.calls).toEqual([]);
  });

  test("fixture_band unless named; a private dataset is checked (the projection is what is gated)", async () => {
    seed(DS, { visibility: "private", firstPublishedAt: null });
    const env = envFor(db);
    expect(await dispatchMetadataQuality(env, DS, V, "catalog")).toBe("fixture_band");
    expect(await dispatchMetadataQuality(env, DS, V, "admin", { named: true })).toBe("dispatched");
  });

  test("in_flight while a nonce is younger than the deadline; an older one is replaced and counted", async () => {
    seed(ON);
    const env = envFor(db);
    stampAttempt(db, ON, V, "a".repeat(40), {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES - 1,
    });
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("in_flight");
    expect(gh.dispatches()).toEqual([]);
    stampAttempt(db, ON, V, "a".repeat(40), {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1,
      failures: 1,
    });
    // Named, so the backoff its one failure set does not stand in the way of what is tested here.
    expect(await dispatchMetadataQuality(env, ON, V, "admin", { named: true })).toBe("dispatched");
    expect(stampsOf(db, ON).metadata_quality_failures).toBe(2);
  });

  /** Stamps of a finished attempt: its version, its failures, and how long ago it was made. */
  const failedAttempt = (version: string, failures: number, hoursAgo: number) =>
    db.run(
      `UPDATE datasets SET sweep_stamps = json_object('metadata_quality_failures', ?,
         'metadata_quality_attempt_version', ?,
         'metadata_quality_attempted_at', datetime('now', ?)) WHERE dataset_id = ?`,
      [failures, version, `-${hoursAgo} hours`, ON],
    );

  test("backoff after a failure of the same version, unless named; it ends after its window", async () => {
    seed(ON);
    const env = envFor(db);
    failedAttempt(V, 1, 5);
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("backoff");
    expect(await dispatchMetadataQuality(env, ON, V, "hook:version")).toBe("backoff");
    // Two failures wait 12 hours.
    failedAttempt(V, 2, 7);
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("backoff");
    failedAttempt(V, 1, 7);
    expect(await dispatchMetadataQuality(env, ON, V, "catalog")).toBe("dispatched");
  });

  test("a new version is never held back by an older version's backoff, and starts the count again", async () => {
    seed(ON, {}, ["1.0.0", "1.1.0"]);
    failedAttempt("1.0.0", 4, 1);
    const env = envFor(db);
    expect(await dispatchMetadataQuality(env, ON, "1.0.0", "catalog")).toBe("backoff");
    expect(await dispatchMetadataQuality(env, ON, "1.1.0", "hook:version")).toBe("dispatched");
    expect(stampsOf(db, ON)).toMatchObject({
      metadata_quality_attempt_version: "1.1.0",
      metadata_quality_failures: 0,
    });
  });

  test("the catalog run does not hold back a dataset whose latest version is newer than its failed one", async () => {
    seed(ON, {}, ["1.0.0", "1.1.0"]);
    failedAttempt("1.0.0", 4, 1);
    seed(ON2);
    db.run(
      `UPDATE datasets SET sweep_stamps = json_object('metadata_quality_failures', 4,
         'metadata_quality_attempt_version', '1.0.0',
         'metadata_quality_attempted_at', datetime('now', '-1 hours')) WHERE dataset_id = ?`,
      [ON2],
    );
    const r = await runMetadataQualitySweep(envFor(db), {});
    // ON's latest version (1.1.0) is not the failed one; ON2's is, and it waits.
    expect(r.candidates).toEqual([{ dataset_id: ON, version: "1.1.0" }]);
  });

  test("a new version meeting an older version's run in flight is queued, and the catalog run takes it first", async () => {
    seed(ON, {}, ["1.0.0", "1.1.0"]);
    seed(ON2);
    stampAttempt(db, ON, "1.0.0", "a".repeat(40), { minutesAgo: 10 });
    const env = envFor(db);
    expect(await dispatchMetadataQuality(env, ON, "1.1.0", "hook:version")).toBe("in_flight");
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBe("1.1.0");
    // The same version's hook again is a duplicate: nothing more is queued.
    expect(await dispatchMetadataQuality(env, ON, "1.0.0", "hook:version")).toBe("in_flight");
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBe("1.1.0");
    // The older run ends unreported; the catalog run now takes the queued dataset before ON2, which was
    // never attempted, and its attempt clears the queue.
    stampAttempt(db, ON, "1.0.0", "a".repeat(40), {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1,
    });
    const dry = await runMetadataQualitySweep(env, {});
    expect(dry.candidates.map((c) => c.dataset_id)).toEqual([ON, ON2]);
    const applied = await runMetadataQualitySweep(env, { apply: true, limit: 1 });
    expect(applied.results).toEqual([{ dataset_id: ON, version: "1.1.0", outcome: "dispatched" }]);
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBeUndefined();
  });

  test("a queued version is cleared by a stamp at or above it, so the dataset no longer heads the catalog run", async () => {
    seed(ON, {}, ["1.0.0", "1.1.0", "1.2.0"]);
    seed(ON2);
    db.run(
      `UPDATE datasets SET sweep_stamps = json_object('metadata_quality_queued_version', '1.1.0')
        WHERE dataset_id = ?`,
      [ON],
    );
    const env = envFor(db);
    // A stamp below the queued version leaves it queued.
    expect(await dispatchMetadataQuality(env, ON, "1.0.0", "admin", { named: true })).toBe(
      "dispatched",
    );
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBe("1.1.0");
    // A later version's stamp (what the catalog run dispatches: the latest) clears it.
    stampAttempt(db, ON, "1.0.0", "a".repeat(40), {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1,
    });
    expect(await dispatchMetadataQuality(env, ON, "1.2.0", "catalog")).toBe("dispatched");
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBeUndefined();
    // Its run ends unreported: ON is a candidate again, but no longer ahead of ON2, never attempted.
    stampAttempt(db, ON, "1.2.0", "a".repeat(40), {
      minutesAgo: METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1,
    });
    const dry = await runMetadataQualitySweep(env, {});
    expect(dry.candidates.map((c) => c.dataset_id)).toEqual([ON2, ON]);
  });

  test("a version hook whose stamp loses a race to another version's run or to the cap is queued all the same", async () => {
    seed(ON, {}, ["1.0.0", "1.1.0"]);
    expect(
      await dispatchMetadataQuality(
        racing(() => stampAttempt(db, ON, "1.0.0", "a".repeat(40))),
        ON,
        "1.1.0",
        "hook:version",
      ),
    ).toBe("in_flight");
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBe("1.1.0");
    seed(ON2);
    expect(
      await dispatchMetadataQuality(
        racing(() => {
          for (let i = 0; i < METADATA_QUALITY_DAILY_CAP; i++) {
            db.run(
              `INSERT OR IGNORE INTO datasets (dataset_id, name, owner_user_id, sweep_stamps)
               VALUES (?, 'x', -1, json_object('metadata_quality_day', date('now')))`,
              [`xx0${String(10000 + i).padStart(5, "0")}`],
            );
          }
        }),
        ON2,
        V,
        "hook:version",
      ),
    ).toBe("cap_reached");
    expect(stampsOf(db, ON2).metadata_quality_queued_version).toBe(V);
    expect(gh.dispatches()).toEqual([]);
  });

  test("a new version that meets the daily cap is queued too; the catalog run picks it up later", async () => {
    seed(ON);
    for (let i = 0; i < METADATA_QUALITY_DAILY_CAP; i++) {
      db.run(
        `INSERT INTO datasets (dataset_id, name, owner_user_id, sweep_stamps)
         VALUES (?, 'x', -1, json_object('metadata_quality_day', date('now')))`,
        [`xx0${String(10000 + i).padStart(5, "0")}`],
      );
    }
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "hook:version")).toBe("cap_reached");
    expect(stampsOf(db, ON).metadata_quality_queued_version).toBe(V);
    // A catalog dispatch over the cap queues nothing: the catalog is the queue.
    seed(ON2);
    expect(await dispatchMetadataQuality(envFor(db), ON2, V, "catalog")).toBe("cap_reached");
    expect(stampsOf(db, ON2)).toEqual({});
  });

  test("the daily cap counts every trigger's dispatches today, the dataset itself not twice", async () => {
    seed(ON);
    seed(ON2);
    for (let i = 0; i < METADATA_QUALITY_DAILY_CAP - 1; i++) {
      db.run(
        `INSERT INTO datasets (dataset_id, name, owner_user_id, sweep_stamps)
         VALUES (?, 'x', -1, json_object('metadata_quality_day', date('now')))`,
        [`xx0${String(10000 + i).padStart(5, "0")}`],
      );
    }
    const env = envFor(db);
    expect(await dispatchMetadataQuality(env, ON, V, "hook:version")).toBe("dispatched");
    expect(await dispatchMetadataQuality(env, ON2, V, "catalog")).toBe("cap_reached");
    // ON is already counted today; a later attempt of it is not a second one.
    db.run(
      "UPDATE datasets SET sweep_stamps = json_remove(sweep_stamps, '$.metadata_quality_nonce') WHERE dataset_id = ?",
      [ON],
    );
    expect(await dispatchMetadataQuality(env, ON, V, "admin", { named: true })).toBe("dispatched");
  });

  test("version_tag_absent stamps the attempt (no nonce, no failure) and dispatches nothing", async () => {
    seed(ON);
    gh.answerTag(ON, "v1.0.0", "absent");
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "catalog")).toBe("version_tag_absent");
    const s = stampsOf(db, ON);
    expect(typeof s.metadata_quality_attempted_at).toBe("string");
    expect(s.metadata_quality_error).toBe("version_tag_absent");
    expect(s.metadata_quality_nonce).toBeUndefined();
    expect(s.metadata_quality_failures).toBeUndefined();
    expect(gh.dispatches()).toEqual([]);
  });

  test("a second catalog run moves past a dataset whose tag is absent", async () => {
    seed(ON);
    seed(ON2);
    gh.answerTag(ON, "v1.0.0", "absent");
    const env = envFor(db);
    const first = await runMetadataQualitySweep(env, { apply: true, limit: 1 });
    expect(first.results).toEqual([{ dataset_id: ON, version: V, outcome: "version_tag_absent" }]);
    const second = await runMetadataQualitySweep(env, { apply: true, limit: 1 });
    expect(second.results).toEqual([{ dataset_id: ON2, version: V, outcome: "dispatched" }]);
  });

  /**
   * The database as the Worker binds it, with `before` run for real just before the dispatch's stamp:
   * a concurrent writer between the dispatch's read and its write.
   */
  function racing(before: () => void): Bindings {
    const real = realD1(db);
    const d1 = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql === METADATA_QUALITY_STAMP_SQL) before();
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return envFor(db, { DB: d1 as unknown as D1Database });
  }

  test("a stamp that matches no row says why: in flight, the cap, the dataset changed", async () => {
    seed(ON);
    expect(
      await dispatchMetadataQuality(
        racing(() => stampAttempt(db, ON, V, "a".repeat(40))),
        ON,
        V,
        "catalog",
      ),
    ).toBe("in_flight");
    seed(ON2);
    expect(
      await dispatchMetadataQuality(
        racing(() => {
          for (let i = 0; i < METADATA_QUALITY_DAILY_CAP; i++) {
            db.run(
              `INSERT OR IGNORE INTO datasets (dataset_id, name, owner_user_id, sweep_stamps)
               VALUES (?, 'x', -1, json_object('metadata_quality_day', date('now')))`,
              [`xx0${String(10000 + i).padStart(5, "0")}`],
            );
          }
        }),
        ON2,
        V,
        "catalog",
      ),
    ).toBe("cap_reached");
    db.run("DELETE FROM datasets WHERE dataset_id GLOB 'xx01*'");
    seed("on099993");
    expect(
      await dispatchMetadataQuality(
        racing(() =>
          db.run("UPDATE datasets SET status = 'archived' WHERE dataset_id = 'on099993'"),
        ),
        "on099993",
        V,
        "catalog",
      ),
    ).toBe("not_eligible");
    expect(gh.dispatches()).toEqual([]);
  });

  test("source_commit_deferred stamps the attempt (no nonce, no failure) and dispatches nothing", async () => {
    seed(ON);
    gh.answerTag(ON, "v1.0.0", { http: 502 });
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "catalog")).toBe(
      "source_commit_deferred",
    );
    const s = stampsOf(db, ON);
    expect(typeof s.metadata_quality_attempted_at).toBe("string");
    expect(s.metadata_quality_error).toBe("source_commit_deferred");
    expect(s.metadata_quality_nonce).toBeUndefined();
    expect(s.metadata_quality_failures).toBeUndefined();
    expect(gh.dispatches()).toEqual([]);
  });

  test("dispatch_failed drops the nonce and counts a failure; a refused credential counts none", async () => {
    seed(ON);
    seed(ON2);
    gh.dispatchStatus = 422;
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "catalog")).toBe("dispatch_failed");
    let s = stampsOf(db, ON);
    expect([
      s.metadata_quality_nonce,
      s.metadata_quality_error,
      s.metadata_quality_failures,
    ]).toEqual([undefined, "dispatch_failed", 1]);
    gh.dispatchStatus = 404;
    expect(await dispatchMetadataQuality(envFor(db), ON2, V, "catalog")).toBe("dispatch_failed");
    s = stampsOf(db, ON2);
    expect(s.metadata_quality_failures).toBe(0);
  });

  test("dispatch_unconfirmed (a 5xx) keeps the attempt pending, its nonce good", async () => {
    seed(ON);
    gh.dispatchStatus = 502;
    expect(await dispatchMetadataQuality(envFor(db), ON, V, "catalog")).toBe(
      "dispatch_unconfirmed",
    );
    expect(stampsOf(db, ON).metadata_quality_nonce).toMatch(/^[0-9a-f]{64}$/);
  });

  test("dispatch_unconfigured without the callback secret writes nothing", async () => {
    seed(ON);
    expect(
      await dispatchMetadataQuality(
        envFor(db, { PRESCREEN_CALLBACK_SECRET: undefined }),
        ON,
        V,
        "catalog",
      ),
    ).toBe("dispatch_unconfigured");
    expect(stampsOf(db, ON)).toEqual({});
  });
});

describe("the version hook, through the real manifest-ready callback", () => {
  const MANIFEST_SECRET = "metadata-quality-manifest-secret";
  let restore: () => void;
  beforeEach(() => {
    restore = routeS3To(gh);
  });
  afterEach(() => restore());

  async function manifestReady(id: string, env: Bindings) {
    db.run(
      `INSERT INTO manifest_jobs (dataset_id, version, nonce, doi, concept_doi, doi_provider, status, request_source)
       VALUES (?, ?, 'nonce-mq', ?, ?, 'ezid', 'dispatched', 'webhook')`,
      [id, V, `10.82901/nemar.${id}.v${V}`, `10.82901/nemar.${id}`],
    );
    const token = await signManifestCallbackToken(
      { datasetId: id, version: V, nonce: "nonce-mq" },
      MANIFEST_SECRET,
    );
    const c = collector();
    const res = await webhookApp().request(
      "/webhooks/manifest-ready",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Token": token },
        body: JSON.stringify({
          dataset_id: id,
          version: V,
          manifest_url: "https://example.invalid/m.json",
          summary_url: "https://example.invalid/s.json",
          totals: { files: 1, bytes: 1, annex: 0, git: 1 },
          workflow_run_id: "1",
        }),
      },
      env,
      c.ctx,
    );
    return { res, c };
  }

  const envWithS3 = (over: Partial<Bindings> = {}) =>
    envFor(db, {
      MANIFEST_CALLBACK_SECRET: MANIFEST_SECRET,
      S3_BUCKET: "nemar",
      AWS_REGION: "us-east-2",
      AWS_ACCESS_KEY_ID: "AKIATESTONLY0000",
      AWS_SECRET_ACCESS_KEY: "test-only-secret",
      GITHUB_RAW_BASE: gh.url,
      ...over,
    });

  test("the dispatch follows the version row the callback inserted", async () => {
    seedDataset(db, ON);
    const { res, c } = await manifestReady(ON, envWithS3());
    expect(res.status).toBe(200);
    await c.settle();
    const dispatches = gh.dispatches().filter((d) => d.event_type === "run-metadata-quality");
    expect(dispatches.map((d) => [d.client_payload.dataset_id, d.client_payload.version])).toEqual([
      [ON, V],
    ]);
  });

  test("with the switch off the callback answers the same and dispatches nothing", async () => {
    seedDataset(db, ON);
    const { res, c } = await manifestReady(ON, envWithS3({ METADATA_QUALITY_DISPATCH: undefined }));
    expect(res.status).toBe(200);
    await c.settle();
    expect(gh.dispatches().filter((d) => d.event_type === "run-metadata-quality")).toEqual([]);
  });
});

describe("the reader hook, through the real zarr-ready callback", () => {
  const TOKEN = "metadata-quality-zarr-token";

  async function zarrReady(
    id: string,
    commit: string,
    env = envFor(db, { NEMAR_WEBHOOK_TOKEN: TOKEN }),
  ) {
    const c = collector();
    const res = await webhookApp().request(
      "/webhooks/zarr-ready",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Token": TOKEN },
        body: JSON.stringify({ dataset_id: id, status: "ready", store_count: 1, commit }),
      },
      env,
      c.ctx,
    );
    await c.settle();
    return res;
  }

  test("a record of the converted commit made without the reader's facts is checked again", async () => {
    seed(ON);
    const commit = tagCommitOf(ON, "v1.0.0");
    seedRecord(ON, { reader: false, commit });
    expect((await zarrReady(ON, commit)).status).toBe(200);
    expect(gh.dispatches().map((d) => d.client_payload.dataset_id)).toEqual([ON]);
  });

  test("not when the record already used a reader, or is of another commit, or is of an older checker", async () => {
    const commit = tagCommitOf(ON, "v1.0.0");
    seed(ON);
    seedRecord(ON, { reader: true, commit });
    await zarrReady(ON, commit);
    seed(ON2);
    seedRecord(ON2, { reader: false, commit: "d".repeat(40) });
    await zarrReady(ON2, tagCommitOf(ON2, "v1.0.0"));
    seed("on099993");
    seedRecord("on099993", {
      reader: false,
      checker: "0.9.0",
      commit: tagCommitOf("on099993", "v1.0.0"),
    });
    await zarrReady("on099993", tagCommitOf("on099993", "v1.0.0"));
    expect(gh.dispatches()).toEqual([]);
  });
});

describe("the administrator's catalog run, through the real route", () => {
  const ADMIN_KEY = "mq-admin-key-0123456789abcdef0123456789abcdef0123";
  const MEMBER_KEY = "mq-member-key-0123456789abcdef0123456789abcdef012";
  type App = Hono<{ Bindings: Bindings; Variables: Variables }>;

  function app(): App {
    const a: App = new Hono();
    a.use("*", authMiddleware);
    a.use("*", adminMiddleware);
    registerMetadataQualityAdminRoutes(a);
    return a;
  }

  async function seedUsers(): Promise<void> {
    for (const [name, role, key] of [
      ["mqadmin", "admin", ADMIN_KEY],
      ["mqmember", "member", MEMBER_KEY],
    ] as const) {
      db.run(
        `INSERT INTO users (username, email, password_hash, status, role, email_verified)
         VALUES (?, ?, 'x', 'approved', ?, 1)`,
        [name, `${name}@example.org`, role],
      );
      const id = (db.query("SELECT id FROM users WHERE username = ?").get(name) as { id: number })
        .id;
      db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
        id,
        await hashApiKey(key),
        key.slice(0, 8),
      );
    }
  }

  async function sweep(body: unknown, key = ADMIN_KEY, env = envFor(db)) {
    const res = await app().request(
      "/datasets/metadata-quality-sweep",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      },
      { ...env, DB: realD1(db) } as Bindings,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  beforeEach(async () => {
    await seedUsers();
  });

  test("a dry run lists the gated candidates in order, writes nothing, and says the cap left", async () => {
    seed("on099994", {
      sweepStamps: JSON.stringify({ metadata_quality_attempted_at: "2026-11-01 00:00:00" }),
    });
    seed("on099995"); // never attempted: first
    seed("on099996"); // has a record at the current checker: not a candidate
    seedRecord("on099996");
    seed("on099997"); // a record at an older checker only: a candidate
    seedRecord("on099997", { checker: "0.9.0" });
    seed("on099998", { visibility: "private" }); // outside the gate
    seed("on099999", { anonymous: 1 }); // outside the gate
    seed(DS); // the reserved fixture band: never a generic candidate
    const r = await sweep({});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      apply: false,
      dispatch_enabled: true,
      checker_version: METADATA_CHECKER.version,
      cap: METADATA_QUALITY_DAILY_CAP,
      cap_left: METADATA_QUALITY_DAILY_CAP,
      results: [],
    });
    expect((r.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual([
      "on099995",
      "on099997",
      "on099994",
    ]);
    expect(gh.calls).toEqual([]);
    expect(stampsOf(db, "on099995")).toEqual({});
  });

  test("a validator pin bump makes the latest version a candidate again (phase 1a.3)", async () => {
    const conformance = (id: string, validator: string, digest: string) =>
      db.run(
        `INSERT INTO dataset_quality_records (dataset_id, dataset_version, namespace, checker_name,
           checker_version, source_commit, tool_commit, input_sha256, document, facts, computed_at)
         VALUES (?, ?, 'conformance', 'nemar-conformance', '1.0.0', ?, ?, ?, ?, NULL,
                 '2026-12-01T00:00:00Z')`,
        [
          id,
          V,
          tagCommitOf(id, `v${V}`),
          "7".repeat(40),
          digest,
          JSON.stringify({
            provenance: { validator: { name: "@bids/validator", version: validator } },
          }),
        ],
      );
    seed("on099994"); // newest conformance at the pin: not a candidate
    seedRecord("on099994");
    conformance("on099994", VALIDATOR_VERSION, "2".repeat(64));
    seed("on099995"); // newest conformance at another validator: a candidate
    seedRecord("on099995");
    conformance("on099995", "0.0.1", "2".repeat(64));
    seed("on099996"); // an older row at another validator, the newest at the pin: not a candidate
    seedRecord("on099996");
    conformance("on099996", "0.0.1", "2".repeat(64));
    conformance("on099996", VALIDATOR_VERSION, "3".repeat(64));
    seed("on099997"); // a metadata record and no conformance row: not a candidate for this rule
    seedRecord("on099997");
    const r = await sweep({});
    expect((r.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual([
      "on099995",
    ]);
    // The dispatch stamps this Worker's pin; the run then comes back at an older validator (the
    // workflow's main behind this pin) or with no conformance record (the validator failed): either way
    // the dataset is not dispatched again for this pin, so a pin mismatch cannot churn the catalog.
    const applied = await sweep({ apply: true, limit: 1 });
    expect(applied.body.results).toEqual([
      { dataset_id: "on099995", version: V, outcome: "dispatched" },
    ]);
    // Dispatched, not yet stored: the pin is the attempt's only.
    expect(stampsOf(db, "on099995").metadata_quality_attempt_validator_pin).toBe(VALIDATOR_VERSION);
    expect(stampsOf(db, "on099995").metadata_quality_validator_pin).toBeUndefined();
    // Its result is stored (the result route's own close): the pin becomes the stored pin.
    const attempt = await pendingMetadataQualityAttempt(realD1(db), "on099995");
    if (attempt === null) throw new Error("no attempt");
    await closeStoredStatement(realD1(db), "on099995", attempt).run();
    expect(stampsOf(db, "on099995").metadata_quality_validator_pin).toBe(VALIDATOR_VERSION);
    expect(stampsOf(db, "on099995").metadata_quality_attempt_validator_pin).toBeUndefined();
    const again = await sweep({});
    expect((again.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual(
      [],
    );
    // A later pin (here: the stamp naming an older one) makes it a candidate once more.
    db.run(
      `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_validator_pin', '0.0.1')
        WHERE dataset_id = 'on099995'`,
    );
    const next = await sweep({});
    expect((next.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual([
      "on099995",
    ]);
  });

  describe("a failed run does not use up the pin's re-check (phase 1a.3, review round 2)", () => {
    /** A dataset whose newest conformance record is at an older validator: a candidate for this pin. */
    function pinCandidate(id: string): void {
      seed(id);
      seedRecord(id);
      db.run(
        `INSERT INTO dataset_quality_records (dataset_id, dataset_version, namespace, checker_name,
           checker_version, source_commit, tool_commit, input_sha256, document, facts, computed_at)
         VALUES (?, ?, 'conformance', 'nemar-conformance', '1.0.0', ?, ?, ?, ?, NULL,
                 '2026-12-01T00:00:00Z')`,
        [
          id,
          V,
          tagCommitOf(id, `v${V}`),
          "7".repeat(40),
          "2".repeat(64),
          JSON.stringify({
            provenance: { validator: { name: "@bids/validator", version: "0.0.1" } },
          }),
        ],
      );
    }
    const candidates = async () =>
      ((await sweep({})).body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id);
    const age = (id: string, hours: number) =>
      db.run(
        `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_attempted_at',
           datetime('now', '-${hours} hours')) WHERE dataset_id = ?`,
        [id],
      );

    test("a 401 dispatch failure keeps no pin; the dataset stays eligible", async () => {
      pinCandidate("on099995");
      gh.dispatchStatus = 401;
      const r = await sweep({ apply: true, limit: 1 });
      expect(r.body.results).toEqual([
        { dataset_id: "on099995", version: V, outcome: "dispatch_failed" },
      ]);
      const s = stampsOf(db, "on099995");
      expect(s.metadata_quality_validator_pin).toBeUndefined();
      expect(s.metadata_quality_attempt_validator_pin).toBeUndefined();
      expect(await candidates()).toEqual(["on099995"]);
    });

    test("a fetch_failed close keeps no pin; once its backoff ends the dataset is eligible", async () => {
      pinCandidate("on099995");
      expect((await sweep({ apply: true, limit: 1 })).body.results).toEqual([
        { dataset_id: "on099995", version: V, outcome: "dispatched" },
      ]);
      const attempt = await pendingMetadataQualityAttempt(realD1(db), "on099995");
      if (attempt === null) throw new Error("no attempt");
      await closeFailedAttempt(realD1(db), "on099995", attempt.nonce, "fetch_failed");
      const s = stampsOf(db, "on099995");
      expect(s.metadata_quality_validator_pin).toBeUndefined();
      expect(s.metadata_quality_attempt_validator_pin).toBeUndefined();
      // The per-version backoff governs the retry, not the pin.
      expect(await candidates()).toEqual([]);
      age("on099995", 7);
      expect(await candidates()).toEqual(["on099995"]);
    });

    test("an attempt that never reports keeps no stored pin; past the deadline the dataset is eligible", async () => {
      pinCandidate("on099995");
      // A stored run at this pin earlier, then a new attempt that never reports.
      db.run(
        `UPDATE datasets SET sweep_stamps = json_set(COALESCE(sweep_stamps, '{}'),
           '$.metadata_quality_validator_pin', ?) WHERE dataset_id = 'on099995'`,
        [VALIDATOR_VERSION],
      );
      expect((await sweep({ apply: true, dataset_id: "on099995" })).body.results).toEqual([
        { dataset_id: "on099995", version: V, outcome: "dispatched" },
      ]);
      expect(stampsOf(db, "on099995").metadata_quality_validator_pin).toBeUndefined();
      // In flight: not a candidate. Past the report deadline with no result: eligible again.
      expect(await candidates()).toEqual([]);
      db.run(
        `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_attempted_at',
           datetime('now', '-${METADATA_QUALITY_REPORT_DEADLINE_MINUTES + 1} minutes'))
         WHERE dataset_id = 'on099995'`,
      );
      expect(await candidates()).toEqual(["on099995"]);
    });
  });

  test("a pin-bump re-check whose validator keeps failing waits out the per-version backoff (phase 1a.3)", async () => {
    seed("on099995", {
      sweepStamps: JSON.stringify({
        metadata_quality_validator_pin: "0.0.1",
        metadata_quality_attempt_version: V,
        metadata_quality_failures: 1,
      }),
    });
    db.run(
      `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_attempted_at', datetime('now', '-1 hours'))
        WHERE dataset_id = 'on099995'`,
    );
    seedRecord("on099995");
    db.run(
      `INSERT INTO dataset_quality_records (dataset_id, dataset_version, namespace, checker_name,
         checker_version, source_commit, tool_commit, input_sha256, document, facts, computed_at)
       VALUES ('on099995', ?, 'conformance', 'nemar-conformance', '1.0.0', ?, ?, ?, ?, NULL,
               '2026-12-01T00:00:00Z')`,
      [
        V,
        tagCommitOf("on099995", `v${V}`),
        "7".repeat(40),
        "2".repeat(64),
        JSON.stringify({
          provenance: { validator: { name: "@bids/validator", version: "0.0.1" } },
        }),
      ],
    );
    const held = await sweep({});
    expect((held.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual([]);
    db.run(
      `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_attempted_at', datetime('now', '-7 hours'))
        WHERE dataset_id = 'on099995'`,
    );
    const after = await sweep({});
    expect((after.body.candidates as { dataset_id: string }[]).map((c) => c.dataset_id)).toEqual([
      "on099995",
    ]);
  });

  test("apply dispatches each candidate up to the limit and answers each outcome", async () => {
    seed("on099994");
    seed("on099995");
    const r = await sweep({ apply: true, limit: 1 });
    expect(r.body.results).toEqual([{ dataset_id: "on099994", version: V, outcome: "dispatched" }]);
    expect(gh.dispatches()).toHaveLength(1);
  });

  test("a named dataset of the fixture band is run at its latest version; the switch off dispatches nothing", async () => {
    seed(DS, {}, ["1.0.0", "1.1.0"]);
    const off = await sweep(
      { apply: true, dataset_id: DS },
      ADMIN_KEY,
      envFor(db, { METADATA_QUALITY_DISPATCH: undefined }),
    );
    expect(off.body).toMatchObject({
      dispatch_enabled: false,
      results: [{ dataset_id: DS, version: "1.1.0", outcome: "disabled" }],
    });
    expect(gh.calls).toEqual([]);
    const on = await sweep({ apply: true, dataset_id: DS });
    expect(on.body.results).toEqual([{ dataset_id: DS, version: "1.1.0", outcome: "dispatched" }]);
  });

  test("the body is checked: limit, dataset id, apply, unknown fields; a member is refused", async () => {
    for (const body of [
      { limit: 0 },
      { limit: 26 },
      { limit: 2.5 },
      { dataset_id: "nm00001" },
      { apply: "yes" },
      { force: true },
    ]) {
      expect((await sweep(body)).status).toBe(400);
    }
    expect((await sweep({}, MEMBER_KEY)).status).toBe(403);
  });
});
