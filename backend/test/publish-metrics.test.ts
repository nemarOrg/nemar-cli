/**
 * Time to publish and availability (epic #2713, #2717), through the admin route
 * `GET /admin/imports/publish-metrics`, on a real SQLite database with the production schema.
 *
 * What is pinned: the buckets, the median and the 90th percentile from seeded rows; the clock starts
 * at the later of the snapshot's `created` and the first scan that saw it; the backlog and the
 * re-pulls are counted apart and never timed; NULLs are unknown, never zero; a snapshot still not
 * public 24 hours after its clock started is an open miss with its cause (a request held by the
 * identifier screen past 24 hours included); availability in counts, deciles and age; and the
 * backfill of older mirrors through a stand-in OpenNeuro answering from the real recording.
 *
 * The route reads the wall clock, so every time here is relative to now.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { HeldImportsResponse, OpenMiss } from "../../shared/contract/publish-metrics";
import { adminRoutes } from "../src/routes/admin";
import { IMPORTER_HOLD_PREFIX } from "../src/services/import-auto-ack";
import {
  MISS_CAUSES,
  PUBLISH_METRICS_MIRRORS_SQL,
  PUBLISH_METRICS_SOURCE_ROWS_SQL,
  type PublishMetrics,
  SNAPSHOT_BACKFILL_MAX,
  computePublishMetrics,
  missCause,
  quantile,
} from "../src/services/publish-metrics";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { startOpenNeuroStandin } from "./helpers/openneuro-standin";

const ADMIN_KEY = "publish-metrics-admin-key-0123456789abcdef0123456789";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let openneuro: ReturnType<typeof startOpenNeuroStandin>;
/** Whole seconds: `approved_at` is stored to the second, so a boundary test must not lose a fraction. */
const T0 = Math.floor(Date.now() / 1000) * 1000;

beforeAll(() => {
  openneuro = startOpenNeuroStandin();
});
afterAll(() => openneuro.stop());

beforeEach(async () => {
  db = freshDb();
  openneuro.reset();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('pmadmin', 'pmadmin@example.org', 'x', 'approved', 'admin', 1)`,
  );
  const u = db.query<{ id: number }, []>("SELECT id FROM users WHERE username='pmadmin'").get();
  if (!u) throw new Error("seed: admin insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
});

function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "development",
    OPENNEURO_GRAPHQL_URL: openneuro.url,
  } as Bindings;
}

type Response_ = PublishMetrics & {
  backfill: { examined: number; recorded: number; unknown: number; errors: number } | null;
  backfill_error: string | null;
};

async function metrics(query = ""): Promise<Response_> {
  const res = await app.request(
    `/admin/imports/publish-metrics${query}`,
    { headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
    env(),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Response_;
}

/** ISO 8601, as discovery and OpenNeuro write it. */
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString();
/** SQLite's datetime() shape, as `approved_at` and `dataset_versions.created_at` are written. */
const sqlite = (msAgo: number) => iso(msAgo).slice(0, 19).replace("T", " ");

function seedMirror(
  num: number,
  opts: {
    visibility?: "public" | "private";
    tag?: string | null;
    versions?: number[];
    withdrawn?: boolean;
  } = {},
): string {
  const id = `on${String(num).padStart(6, "0")}`;
  const source = `ds${String(num).padStart(6, "0")}`;
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility, is_sandbox, withdrawn_at)
     VALUES (?, ?, 1, 'openneuro', ?, ?, 0, ?)`,
  ).run(id, id, source, opts.visibility ?? "public", opts.withdrawn ? sqlite(DAY) : null);
  const tag = opts.tag === undefined ? "1.0.0" : opts.tag;
  // The first version records the tag; a later one is a re-pull.
  (opts.versions ?? [40 * DAY]).forEach((ago, i) => {
    db.prepare(
      `INSERT INTO dataset_versions (dataset_id, version, doi, created_at, source_version, source_version_basis)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      `1.${i}.0`,
      `10.82901/nemar.${id}.v1.${i}.0`,
      sqlite(ago),
      i === 0 ? tag : "9.9.9",
      i === 0 ? (tag === null ? null : "doi") : "doi",
    );
  });
  return id;
}

function seedSnapshot(
  num: number,
  tag: string,
  createdAgo: number | null,
  firstSeenAgo: number | null,
): void {
  db.prepare(
    "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES (?, ?, ?, ?)",
  ).run(
    `ds${String(num).padStart(6, "0")}`,
    tag,
    createdAgo === null ? null : iso(createdAgo),
    firstSeenAgo === null ? null : iso(firstSeenAgo),
  );
}

function seedRequest(
  datasetId: string,
  status: string,
  approvedAgo: number | null,
  screen: string | null = null,
): void {
  db.prepare(
    `INSERT INTO publication_requests (dataset_id, status, requested_by, approved_at, identifier_screen_status)
     VALUES (?, ?, 1, ?, ?)`,
  ).run(datasetId, status, approvedAgo === null ? null : sqlite(approvedAgo), screen);
}

function seedJob(num: number, status: string, lastError: string | null = null): void {
  db.prepare(
    "INSERT INTO import_jobs (dataset_id, source, source_id, status, last_error) VALUES (?, 'openneuro', ?, ?, ?)",
  ).run(
    `on${String(num).padStart(6, "0")}`,
    `ds${String(num).padStart(6, "0")}`,
    status,
    lastError,
  );
}

/** A published first import whose clock started `startAgo` ago and that was approved `hours` later. */
function published(num: number, startAgo: number, hours: number): string {
  const id = seedMirror(num);
  seedSnapshot(num, "1.0.0", startAgo, startAgo);
  seedRequest(id, "published", startAgo - hours * HOUR);
  return id;
}

/** A discovery scan that recorded its snapshot times `ago` ago. */
function seedScan(ago: number): void {
  db.prepare("INSERT INTO openneuro_discovery_scans (scanned_at, in_scope) VALUES (?, 1)").run(
    iso(ago),
  );
}

/**
 * The first scan that recorded times, 20 days ago: the start of the measurement. Its dataset was
 * published 35 days ago, outside the window, so it appears in no bucket and is not open.
 */
function seedEpoch(): void {
  const id = seedMirror(999);
  seedSnapshot(999, "1.0.0", 25 * DAY, 20 * DAY);
  seedRequest(id, "published", 35 * DAY);
}

describe("time to publish: buckets, median and p90", () => {
  test("first imports in the window fall into their buckets; the median and p90 are over the known ones", async () => {
    seedEpoch();
    published(101, 10 * DAY, 2); // under 6 h
    published(102, 9 * DAY, 10); // 6 to 24 h
    published(103, 8 * DAY, 30); // over 24 h
    published(104, 7 * DAY, 5.5); // under 6 h

    const m = await metrics();

    expect(m.first_imports.buckets).toEqual({
      under_6h: 2,
      "6h_to_24h": 1,
      over_24h: 1,
      unknown: 0,
    });
    // [2, 5.5, 10, 30]: the median interpolates 5.5 and 10; p90 sits at 2.7 of 3 -> 10 + 0.7 * 20.
    expect(m.first_imports.median_hours).toBe(7.75);
    expect(m.first_imports.p90_hours).toBe(24);
    expect(m.window_days).toBe(30);
    expect(m.target_hours).toBe(24);
    expect(m.measured_since).toBe(iso(20 * DAY));
  });

  test("exactly 6 hours is 6 to 24, exactly 24 hours is within the target", async () => {
    seedEpoch();
    published(101, 10 * DAY, 6);
    published(102, 9 * DAY, 24);
    const m = await metrics();
    expect(m.first_imports.buckets).toEqual({
      under_6h: 0,
      "6h_to_24h": 2,
      over_24h: 0,
      unknown: 0,
    });
  });

  test("the clock starts when NEMAR first saw the snapshot, if a recorded scan before that did not return it", async () => {
    seedEpoch();
    const id = seedMirror(104);
    // Created 7 days ago; a complete scan 6 days ago did not return it (out of scope then); a scan
    // saw it 5 days ago, and it was published an hour later.
    seedScan(6 * DAY);
    seedScan(5 * DAY);
    seedSnapshot(104, "1.0.0", 7 * DAY, 5 * DAY);
    seedRequest(id, "published", 5 * DAY - HOUR);
    const m = await metrics();
    expect(m.first_imports.buckets.under_6h).toBe(1);
    expect(m.first_imports.median_hours).toBe(1);
  });

  test("with no recorded scan between created and first seen, the clock starts at created", async () => {
    seedEpoch();
    const id = seedMirror(104);
    // The scans failed for two days: the first that recorded anything saw it 5 days ago. Starting
    // the clock then would hide the two days; the clock starts at created, 49 hours before approval.
    seedScan(5 * DAY);
    seedSnapshot(104, "1.0.0", 7 * DAY, 5 * DAY);
    seedRequest(id, "published", 5 * DAY - HOUR);
    const m = await metrics();
    expect(m.first_imports.buckets.over_24h).toBe(1);
    expect(m.first_imports.median_hours).toBe(49);
  });

  test("the snapshot timed is the one the first version records, not a later re-pull's", async () => {
    seedEpoch();
    const id = seedMirror(105, { tag: "1.0.0", versions: [6 * DAY, DAY] });
    seedSnapshot(105, "1.0.0", 6 * DAY, 6 * DAY);
    seedSnapshot(105, "9.9.9", 2 * DAY, 2 * DAY);
    seedRequest(id, "published", 6 * DAY - 3 * HOUR);
    const m = await metrics();
    expect(m.first_imports.median_hours).toBe(3);
    // The second version is a re-pull: counted, not timed.
    expect(m.repull_versions).toBe(1);
  });

  test("a publication outside the window, or not published, is not in the buckets", async () => {
    seedEpoch();
    published(106, 45 * DAY, 2); // approved 45 days ago
    const id = seedMirror(107, { visibility: "private" });
    seedSnapshot(107, "1.0.0", 5 * HOUR, 5 * HOUR);
    seedRequest(id, "requested", null);
    const m = await metrics();
    expect(m.first_imports.buckets).toEqual({
      under_6h: 0,
      "6h_to_24h": 0,
      over_24h: 0,
      unknown: 0,
    });
    expect(m.first_imports.median_hours).toBeNull();
    expect(m.first_imports.p90_hours).toBeNull();
  });
});

describe("unknown is never zero", () => {
  test("no tag, no snapshot row, no created, or approval before the clock: unknown, and out of the median", async () => {
    seedEpoch();
    published(101, 10 * DAY, 3); // the one known time

    const noTag = seedMirror(110, { tag: null });
    seedRequest(noTag, "published", 2 * DAY);

    const noRow = seedMirror(111);
    seedRequest(noRow, "published", 2 * DAY);

    const noCreated = seedMirror(112);
    seedSnapshot(112, "1.0.0", null, 3 * DAY);
    seedRequest(noCreated, "published", 2 * DAY);

    const before = seedMirror(113);
    seedSnapshot(113, "1.0.0", 2 * DAY, 2 * DAY);
    seedRequest(before, "published", 3 * DAY); // approved a day before the snapshot existed

    const m = await metrics();
    expect(m.first_imports.buckets).toEqual({
      under_6h: 1,
      "6h_to_24h": 0,
      over_24h: 0,
      unknown: 4,
    });
    // If any unknown were read as zero hours, the median would fall below 3.
    expect(m.first_imports.median_hours).toBe(3);
    expect(m.first_imports.p90_hours).toBe(3);
  });

  test("with nothing measured, the median and p90 are null, not 0", async () => {
    const m = await metrics();
    expect(m.first_imports.median_hours).toBeNull();
    expect(m.first_imports.p90_hours).toBeNull();
    expect(m.measured_since).toBeNull();
    expect(m.availability.generated_at_age_hours).toEqual({ median: null, oldest: null });
  });
});

describe("the backlog is its own bucket", () => {
  test("a snapshot older than the first recorded scan is counted as backlog, never timed", async () => {
    seedEpoch(); // the measurement starts 20 days ago
    published(101, 10 * DAY, 2);
    const old = seedMirror(120);
    // Created 400 days ago; the first scan saw it 20 days ago; published 19 days ago.
    seedSnapshot(120, "1.0.0", 400 * DAY, 20 * DAY);
    seedRequest(old, "published", 19 * DAY);

    const m = await metrics();
    expect(m.first_imports.backlog_published).toBe(1);
    expect(m.first_imports.buckets.over_24h).toBe(0);
    expect(m.first_imports.median_hours).toBe(2);
  });

  test("before any scan recorded a time, every first import is backlog", async () => {
    const id = seedMirror(121);
    seedSnapshot(121, "1.0.0", 3 * DAY, null); // a backfilled row: no scan saw it
    seedRequest(id, "published", 2 * DAY);
    const m = await metrics();
    expect(m.measured_since).toBeNull();
    expect(m.first_imports.backlog_published).toBe(1);
    expect(m.first_imports.median_hours).toBeNull();
  });
});

describe("open misses and their causes", () => {
  function miss(m: PublishMetrics, sourceId: string): OpenMiss | undefined {
    return m.open?.misses.find((x) => x.source_id === sourceId);
  }

  test("a request held by the identifier screen past 24 hours is a miss with its cause", async () => {
    seedEpoch();
    const id = seedMirror(130, { visibility: "private" });
    seedSnapshot(130, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(130, "complete");
    seedRequest(id, "requested", null, "pending");

    const m = await metrics();
    const x = miss(m, "ds000130");
    expect(x).toMatchObject({
      dataset_id: id,
      tag: "1.0.0",
      cause: "held-for-screen",
      backlog: false,
    });
    expect(x?.hours_waiting).toBeGreaterThanOrEqual(72);
    expect(x?.hours_waiting).toBeLessThan(72.1);
    expect(m.open?.misses_by_cause["held-for-screen"]).toBe(1);
  });

  test("each cause, in the order a person would look", async () => {
    seedEpoch();
    // Seen two days ago, nothing dispatched.
    seedSnapshot(131, "1.0.0", 2 * DAY, 2 * DAY);
    // Quarantined because OpenNeuro's objects could not be read.
    seedMirror(132, { visibility: "private" });
    seedSnapshot(132, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(132, "quarantined", "[openneuro-upstream-inaccessible] objects not readable");
    // Quarantined for another reason.
    seedSnapshot(133, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(133, "quarantined", "not_found_dataset");
    // The tag is not on OpenNeuro's GitHub mirror yet.
    seedSnapshot(134, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(134, "failed", "[openneuro-mirror-lag] tag 1.0.0 not on the mirror");
    // An import running for two days: nothing says why.
    seedSnapshot(135, "1.0.0", 2 * DAY, 2 * DAY);
    seedJob(135, "copying");

    const m = await metrics();
    expect(miss(m, "ds000131")?.cause).toBe("not-yet-dispatched");
    expect(miss(m, "ds000131")?.dataset_id).toBeNull();
    expect(miss(m, "ds000132")?.cause).toBe("upstream-inaccessible");
    expect(miss(m, "ds000133")?.cause).toBe("quarantined");
    expect(miss(m, "ds000134")?.cause).toBe("mirror-lag");
    expect(miss(m, "ds000135")?.cause).toBe("unknown");
    expect(m.open?.misses_by_cause).toEqual({
      "held-for-screen": 0,
      "upstream-inaccessible": 1,
      "mirror-lag": 1,
      quarantined: 1,
      "not-yet-dispatched": 1,
      unknown: 1,
    });
    // Longest wait first.
    expect(m.open?.misses.map((x) => x.hours_waiting)).toEqual(
      [...(m.open?.misses ?? [])].map((x) => x.hours_waiting).sort((a, b) => b - a),
    );
  });

  test("a request whose screen came back clean is not held-for-screen, however long it waits", async () => {
    seedEpoch();
    for (const [num, state] of [
      [136, "clean"],
      [137, "dates-only"],
      [138, "no-recordings"],
      [139, "review"],
    ] as const) {
      const id = seedMirror(num, { visibility: "private" });
      seedSnapshot(num, "1.0.0", 3 * DAY, 3 * DAY);
      seedJob(num, "complete");
      seedRequest(id, "requested", null, state);
    }
    const m = await metrics();
    expect(miss(m, "ds000136")?.cause).toBe("unknown");
    expect(miss(m, "ds000137")?.cause).toBe("unknown");
    expect(miss(m, "ds000138")?.cause).toBe("unknown");
    // A verdict a person must acknowledge is a hold.
    expect(miss(m, "ds000139")?.cause).toBe("held-for-screen");
  });

  test("each miss names its request's held cause (ADR 0157), and a screen cause is a screen hold", async () => {
    seedEpoch();
    // The release stamped why: a photograph a person must look at.
    const photo = seedMirror(140, { visibility: "private" });
    seedSnapshot(140, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(140, "complete");
    seedRequest(photo, "requested", null, "review");
    // A clean verdict about a commit `main` has moved past: re-screened, no verdict yet.
    const stale = seedMirror(141, { visibility: "private" });
    seedSnapshot(141, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(141, "complete");
    seedRequest(stale, "requested", null, "clean");
    db.run("UPDATE publication_requests SET held_cause = 'photo-or-face' WHERE dataset_id = ?", [
      photo,
    ]);
    db.run("UPDATE publication_requests SET held_cause = 'screen-missing' WHERE dataset_id = ?", [
      stale,
    ]);
    // Blocked while BIDS validation runs: named by its block reason, and not the screen's hold.
    const bids = seedMirror(142, { visibility: "private" });
    seedSnapshot(142, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(142, "complete");
    seedRequest(bids, "blocked", null);
    db.run(
      "UPDATE publication_requests SET block_reason = 'bids_validation_pending' WHERE dataset_id = ?",
      [bids],
    );
    // Each import recorded its data check (ADR 0156); without one the release gate names it.
    db.run(
      "UPDATE import_jobs SET data_verified_commit = ? WHERE dataset_id IN ('on000140', 'on000141', 'on000142')",
      ["c".repeat(40)],
    );

    const m = await metrics();
    expect(miss(m, "ds000140")).toMatchObject({
      cause: "held-for-screen",
      held_cause: "photo-or-face",
    });
    expect(miss(m, "ds000141")).toMatchObject({
      cause: "held-for-screen",
      held_cause: "screen-missing",
    });
    expect(miss(m, "ds000142")).toMatchObject({ cause: "unknown", held_cause: "bids-pending" });
    // A miss with no open request names none.
    seedSnapshot(143, "1.0.0", 2 * DAY, 2 * DAY);
    expect(miss(await metrics(), "ds000143")?.held_cause).toBeNull();
  });

  test("a legacy job (no attempt stamp) blocked for failed BIDS validation shows the BIDS cause in both", async () => {
    seedEpoch();
    const id = seedMirror(151, { visibility: "private" });
    seedSnapshot(151, "1.0.0", 3 * DAY, 3 * DAY);
    // Imported before migration 0181: no attempt stamp and no data check.
    seedJob(151, "complete");
    seedRequest(id, "blocked", null);
    db.run(
      "UPDATE publication_requests SET block_reason = 'bids_validation_failed' WHERE dataset_id = ?",
      [id],
    );
    const res = await app.request(
      "/admin/imports/held",
      { headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
      env(),
    );
    const listed = ((await res.json()) as HeldImportsResponse).held;
    expect(listed.map((h) => [h.dataset_id, h.cause, h.held_detail])).toEqual([
      [id, "bids-failed", null],
    ]);
    expect(miss(await metrics(), "ds000151")?.held_cause).toBe("bids-failed");
  });

  test("an importer-held mirror carries the cause the held list gives it", async () => {
    seedEpoch();
    const id = seedMirror(150, { visibility: "private" });
    seedSnapshot(150, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(150, "complete");
    db.run(
      "UPDATE import_jobs SET attempt_started_at = ?, data_verified_commit = ? WHERE dataset_id = ?",
      [sqlite(2 * DAY), "c".repeat(40), id],
    );
    // Finalize held this attempt's request (ADR 0089): denied with the importer's reason.
    db.run(
      `INSERT INTO publication_requests (dataset_id, status, requested_by, requested_at, denied_reason)
       VALUES (?, 'denied', 1, ?, ?)`,
      [id, sqlite(DAY), `${IMPORTER_HOLD_PREFIX} the history holds originals`],
    );

    const res = await app.request(
      "/admin/imports/held",
      { headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
      env(),
    );
    expect(res.status).toBe(200);
    const listed = ((await res.json()) as HeldImportsResponse).held;
    expect(listed.map((h) => [h.dataset_id, h.cause])).toEqual([[id, "scrub-needed"]]);
    expect(miss(await metrics(), "ds000150")).toMatchObject({
      dataset_id: id,
      held_cause: listed[0]?.cause,
    });
  });

  test("the newest job of a source decides, and the mirror's own job wins over another", async () => {
    seedEpoch();
    // No mirror: two jobs under different dataset ids, the newer one says mirror lag.
    seedSnapshot(170, "1.0.0", 3 * DAY, 3 * DAY);
    db.prepare(
      "INSERT INTO import_jobs (dataset_id, source, source_id, status, last_error) VALUES ('on000170-old', 'openneuro', 'ds000170', 'quarantined', 'not_found_dataset')",
    ).run();
    seedJob(170, "failed", "[openneuro-mirror-lag] tag 1.0.0 not on the mirror");
    // A live mirror whose own job is older than a rolled-back job under another dataset id.
    seedMirror(171, { visibility: "private" });
    seedSnapshot(171, "1.0.0", 3 * DAY, 3 * DAY);
    seedJob(171, "quarantined", "[openneuro-upstream-inaccessible] objects not readable");
    db.prepare(
      "INSERT INTO import_jobs (dataset_id, source, source_id, status) VALUES ('on000171-old', 'openneuro', 'ds000171', 'rolled_back')",
    ).run();
    const m = await metrics();
    expect(miss(m, "ds000170")?.cause).toBe("mirror-lag");
    expect(miss(m, "ds000171")?.cause).toBe("upstream-inaccessible");
    expect(miss(m, "ds000171")?.dataset_id).toBe("on000171");
  });

  test("a withdrawn old mirror does not hide a re-import that is stuck", async () => {
    seedEpoch();
    const id = seedMirror(180, { visibility: "private", withdrawn: true });
    seedSnapshot(180, "1.0.0", 3 * DAY, 3 * DAY);
    // Withdrawn a day ago (seedMirror); the import job was updated after that and is failing.
    db.prepare(
      "INSERT INTO import_jobs (dataset_id, source, source_id, status, last_error, updated_at) VALUES (?, 'openneuro', 'ds000180', 'failed', '[openneuro-mirror-lag] not yet', ?)",
    ).run(id, sqlite(HOUR));
    // The same, but the job predates the withdrawal: the withdrawal is the decision.
    const old = seedMirror(181, { visibility: "private", withdrawn: true });
    seedSnapshot(181, "1.0.0", 3 * DAY, 3 * DAY);
    db.prepare(
      "INSERT INTO import_jobs (dataset_id, source, source_id, status, updated_at) VALUES (?, 'openneuro', 'ds000181', 'failed', ?)",
    ).run(old, sqlite(2 * DAY));
    const m = await metrics();
    expect(miss(m, "ds000180")?.cause).toBe("mirror-lag");
    expect(miss(m, "ds000181")).toBeUndefined();
  });

  test("inside the 24 hours is not a miss; an unknown start is counted, not timed", async () => {
    seedEpoch();
    seedSnapshot(140, "1.0.0", 2 * HOUR, 2 * HOUR);
    seedSnapshot(141, "1.0.0", null, 3 * DAY);
    const m = await metrics();
    expect(miss(m, "ds000140")).toBeUndefined();
    expect(miss(m, "ds000141")).toBeUndefined();
    expect(m.open?.within_target).toBe(1);
    expect(m.open?.unknown_start).toBe(1);
  });

  test("published, public without a request, withdrawn: none is open", async () => {
    seedEpoch();
    published(150, 3 * DAY, 2);
    seedMirror(151); // public, no request on record (an older publication)
    seedSnapshot(151, "1.0.0", 3 * DAY, 3 * DAY);
    seedMirror(152, { visibility: "private", withdrawn: true });
    seedSnapshot(152, "1.0.0", 3 * DAY, 3 * DAY);
    const m = await metrics();
    expect(m.open?.misses).toEqual([]);
  });

  test("an unpublished backlog snapshot is a miss marked backlog", async () => {
    seedEpoch();
    seedSnapshot(160, "1.0.0", 300 * DAY, 20 * DAY);
    const m = await metrics();
    expect(miss(m, "ds000160")).toMatchObject({ backlog: true, cause: "not-yet-dispatched" });
  });

  test("missCause: a held request wins over the import's last error", () => {
    expect(
      missCause({
        hasMirror: true,
        importStatus: "quarantined",
        lastError: "[openneuro-mirror-lag]",
        openRequest: { identifierScreenStatus: "error" },
      }),
    ).toBe("held-for-screen");
    expect(
      missCause({
        hasMirror: true,
        importStatus: "complete",
        lastError: null,
        openRequest: { identifierScreenStatus: null },
      }),
    ).toBe("unknown");
    expect(MISS_CAUSES).toHaveLength(6);
  });
});

describe("availability", () => {
  function seedAvailability(
    datasetId: string,
    complete: 0 | 1,
    pct: number | null,
    generatedAgo: number,
  ): void {
    db.prepare(
      `INSERT INTO dataset_availability (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
       VALUES (?, '1.0.0', ?, ?, 1, 1, ?)`,
    ).run(datasetId, complete, pct, iso(generatedAgo));
  }

  test("complete, under 90 percent, 90 or more, and unknown; deciles; how old the figures are", async () => {
    seedAvailability(seedMirror(201), 1, 1, 10 * HOUR);
    seedAvailability(seedMirror(202), 1, 1, 20 * HOUR);
    seedAvailability(seedMirror(203), 0, 0.42, 30 * HOUR);
    seedAvailability(seedMirror(204), 0, 0.95, 40 * HOUR);
    seedAvailability(seedMirror(205), 0, null, 50 * HOUR); // nothing measurable
    seedMirror(206); // no report written yet

    const a = (await metrics()).availability;
    expect(a).toMatchObject({
      mirrors: 6,
      complete: 2,
      under_90_pct: 1,
      incomplete_90_pct_or_more: 1,
      unknown: 2,
    });
    expect(a.pct_bytes_deciles).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 3]);
    expect(a.generated_at_age_hours.median).toBeCloseTo(30, 1);
    expect(a.generated_at_age_hours.oldest).toBeCloseTo(50, 1);
  });

  test("a summary of a dataset that is not a mirror is not counted", async () => {
    db.prepare(
      "INSERT INTO datasets (dataset_id, name, owner_user_id) VALUES ('nm000001', 'n', 1)",
    ).run();
    seedAvailability("nm000001", 1, 1, HOUR);
    expect((await metrics()).availability.mirrors).toBe(0);
  });
});

describe("the backfill of older mirrors, against OpenNeuro's recorded answer", () => {
  test("a found tag records created with no first_seen_at; a deleted or absent dataset is recorded unknown", async () => {
    seedMirror(3645, { tag: "2.0.0" });
    seedMirror(6903); // deleted upstream (DELETED_DATASET)
    seedMirror(999999); // does not exist upstream
    seedMirror(4362, { tag: "3.0.0" }); // a tag OpenNeuro does not list

    const m = await metrics("?backfill=1");
    expect(m.backfill).toEqual({ examined: 4, recorded: 1, unknown: 3, errors: 0 });
    expect(m.backfill_error).toBeNull();
    expect(openneuro.log).toHaveLength(1);
    const rows = db
      .query(
        "SELECT source_id, tag, created_at, first_seen_at FROM openneuro_snapshot_times ORDER BY source_id",
      )
      .all();
    expect(rows).toEqual([
      {
        source_id: "ds003645",
        tag: "2.0.0",
        created_at: "2022-01-11T04:53:57.000Z",
        first_seen_at: null,
      },
      { source_id: "ds004362", tag: "3.0.0", created_at: null, first_seen_at: null },
      { source_id: "ds006903", tag: "1.0.0", created_at: null, first_seen_at: null },
      { source_id: "ds999999", tag: "1.0.0", created_at: null, first_seen_at: null },
    ]);

    // A second run has nothing left to ask.
    const again = await metrics("?backfill=1");
    expect(again.backfill).toEqual({ examined: 0, recorded: 0, unknown: 0, errors: 0 });
    expect(openneuro.log).toHaveLength(1);
  });

  test("OpenNeuro failing writes nothing, so the mirror is asked again next run", async () => {
    seedMirror(3645, { tag: "2.0.0" });
    openneuro.status(503);
    const m = await metrics("?backfill=1");
    expect(m.backfill).toEqual({ examined: 1, recorded: 0, unknown: 0, errors: 1 });
    expect(db.query("SELECT COUNT(*) AS n FROM openneuro_snapshot_times").get()).toEqual({ n: 0 });
  });

  test("at most 50 mirrors per run, and a plain GET asks OpenNeuro nothing and writes nothing", async () => {
    openneuro.synthetic(true);
    for (let i = 1; i <= SNAPSHOT_BACKFILL_MAX + 5; i++) seedMirror(500000 + i);
    const plain = await metrics();
    expect(plain.backfill).toBeNull();
    expect(openneuro.log).toHaveLength(0);
    expect(db.query("SELECT COUNT(*) AS n FROM openneuro_snapshot_times").get()).toEqual({ n: 0 });
    const m = await metrics("?backfill=1");
    expect(m.backfill?.examined).toBe(SNAPSHOT_BACKFILL_MAX);
    expect(openneuro.log[0]?.ids).toHaveLength(SNAPSHOT_BACKFILL_MAX);
  });

  test("a mirror whose first version names no tag is never asked about", async () => {
    seedMirror(3645, { tag: null });
    const m = await metrics("?backfill=1");
    expect(m.backfill?.examined).toBe(0);
    expect(openneuro.log).toHaveLength(0);
  });

  test("ids with no answer go to the back of the line, so the next run reaches the rest", async () => {
    for (let i = 1; i <= SNAPSHOT_BACKFILL_MAX + 5; i++) seedMirror(500000 + i);
    openneuro.status(503);
    const first = await metrics("?backfill=1");
    expect(first.backfill).toEqual({
      examined: SNAPSHOT_BACKFILL_MAX,
      recorded: 0,
      unknown: 0,
      errors: SNAPSHOT_BACKFILL_MAX,
    });
    // No verdict was recorded for a failed read.
    expect(db.query("SELECT COUNT(*) AS n FROM openneuro_snapshot_times").get()).toEqual({ n: 0 });
    openneuro.reset();
    openneuro.synthetic(true);
    const second = await metrics("?backfill=1");
    // The five never tried come first, then the failed ones from the oldest attempt.
    const asked = openneuro.log[0]?.ids ?? [];
    expect(asked.slice(0, 5)).toEqual(
      [51, 52, 53, 54, 55].map((i) => `ds${String(500000 + i).padStart(6, "0")}`),
    );
    expect(second.backfill?.recorded).toBe(SNAPSHOT_BACKFILL_MAX);
  });

  test("one write that fails mid-run is an error for that mirror; the others stay recorded", async () => {
    openneuro.synthetic(true);
    seedMirror(500001);
    seedMirror(500002);
    seedMirror(500003);
    // A real constraint, not a stand-in: the database refuses this one row.
    db.run(`CREATE TRIGGER refuse_one BEFORE INSERT ON openneuro_snapshot_times
            WHEN NEW.source_id = 'ds500002' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    const m = await metrics("?backfill=1");
    expect(m.backfill).toEqual({ examined: 3, recorded: 2, unknown: 0, errors: 1 });
    expect(
      db.query("SELECT source_id FROM openneuro_snapshot_times ORDER BY source_id").all(),
    ).toEqual([{ source_id: "ds500001" }, { source_id: "ds500003" }]);
    expect(db.query("SELECT source_id FROM openneuro_snapshot_backfill_attempts").all()).toEqual([
      { source_id: "ds500002" },
    ]);
  });
});

describe("publication subqueries read the dataset index", () => {
  // The planner must answer each `publication_requests` subquery through idx_pub_req_dataset, not
  // the status index, which walks every published request once per mirror (about 900,000 rows a run).
  function planDetails(sql: string): string[] {
    const rows = db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
    return rows.map((r) => r.detail);
  }

  test("publish metrics subqueries read the dataset index", () => {
    for (const sql of [PUBLISH_METRICS_MIRRORS_SQL, PUBLISH_METRICS_SOURCE_ROWS_SQL]) {
      const details = planDetails(sql);
      expect(details.some((d) => d.includes("idx_pub_req_status"))).toBe(false);
      expect(details.some((d) => d.includes("idx_pub_req_dataset"))).toBe(true);
    }
  });
});

describe("quantile", () => {
  test("linear interpolation between closest ranks; empty is null", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([4], 0.9)).toBe(4);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1, 10);
  });
});

describe("the service directly", () => {
  test("the public view leaves out the open misses and every private mirror", async () => {
    seedEpoch();
    published(101, 10 * DAY, 2);
    const priv = seedMirror(102, { visibility: "private" });
    seedSnapshot(102, "1.0.0", 15 * DAY, 15 * DAY);
    seedRequest(priv, "published", 15 * DAY - 300 * HOUR); // published, since made private
    const view = await computePublishMetrics(realD1(db), { publicOnly: true });
    expect(view.open).toBeNull();
    expect(view.first_imports.buckets.over_24h).toBe(0);
    expect(view.availability.mirrors).toBe(2); // 101 and the epoch's 999, both public
    const admin = await computePublishMetrics(realD1(db));
    expect(admin.first_imports.buckets.over_24h).toBe(1);
  });
});
