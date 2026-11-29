/**
 * `GET /datasets/quality/metadata` (ADR 0146, epic #2524 phase 1a.3; design gap G12), through the real
 * datasets router over a real bun:sqlite D1 carrying every production migration. The stored documents
 * are the real metadata checker's over synthetic fixture trees and the real conformance reduction over
 * test/fixtures/conformance/ (helpers/metadata-quality-harness.ts), written with the result route's own
 * insert.
 *
 * Every id is of a LOCAL test database only: `on0999xx` ids are counted (outside the fixture band, no
 * OpenNeuro dataset has them), and fixture-band (`nm0999xx`) and `xx` ids, public and with records, are
 * seeded only to be excluded. Never a live dataset.
 *
 * What is pinned: the buckets of every item add up to `datasets_public`; stale records are counted and
 * visible in the version spreads; private, anonymous, withdrawn, tombstoned, never-published and fixture
 * datasets are neither counted nor public; the legacy profile and conformance tallies; the headers; a
 * query parameter is 400; a database fault is a no-store 503; past the document bound is a 503 too.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  METADATA_ARCHIVE_BUCKETS,
  METADATA_ARCHIVE_FORMAT,
  MetadataArchiveAnswerSchema,
} from "../../shared/contract/quality-archive";
import { datasetRoutes } from "../src/routes/datasets";
import { metadataItemIds } from "../src/services/metadata-quality-dispatch";
import { ARCHIVE_MAX_DOCUMENTS, archiveTally, bucketOf } from "../src/services/quality-archive";
import { storeQualityRecord } from "../src/services/quality-records";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import {
  type GithubStandIn,
  goodReport,
  seedDataset,
  seedVersion,
  startGithubStandIn,
  withConformance,
} from "./helpers/metadata-quality-harness";

// biome-ignore lint/suspicious/noExplicitAny: documents are read field by field
type Loose = Record<string, any>;

const COMMIT = "c".repeat(40);
let db: Database;
let gh: GithubStandIn;
const quiet = { warn: console.warn, error: console.error };

beforeAll(() => {
  gh = startGithubStandIn();
});
afterAll(() => gh.stop());
beforeEach(() => {
  gh.reset();
  db = freshDb();
});
afterEach(() => {
  console.warn = quiet.warn;
  console.error = quiet.error;
});

function app() {
  const a = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  a.route("/datasets", datasetRoutes);
  return a;
}

async function get(path = "/datasets/quality/metadata") {
  const res = await app().request(path, {}, { DB: realD1(db), ENVIRONMENT: "test" } as Bindings);
  return {
    status: res.status,
    body: (await res.json()) as Loose,
    cacheControl: res.headers.get("Cache-Control"),
    cacheTag: res.headers.get("Cache-Tag"),
    retryAfter: res.headers.get("Retry-After"),
  };
}

/** Store a metadata record (and, when asked, a conformance record) of a version, as the route does. */
async function store(
  id: string,
  version: string,
  o: {
    fixture?: string;
    checker?: string;
    conformance?: string;
    conformanceFailure?: string;
  } = {},
): Promise<void> {
  let report = (await goodReport(id, version, COMMIT, o.fixture)) as Loose;
  if (o.conformance) report = (await withConformance(report, o.conformance)) as Loose;
  if (o.conformanceFailure) report.facts.metadataQuality.conformance_failure = o.conformanceFailure;
  const mq = report.documents.metadataQuality;
  if (o.checker) mq.provenance.checker.version = o.checker;
  const row = (namespace: "metadataQuality" | "conformance", doc: Loose, facts: unknown) =>
    storeQualityRecord(realD1(db), {
      datasetId: id,
      datasetVersion: version,
      namespace,
      checkerName: namespace === "metadataQuality" ? "nemar-metadata" : "nemar-conformance",
      checkerVersion: doc.provenance.checker.version,
      sourceCommit: COMMIT,
      toolCommit: "7".repeat(40),
      inputSha256: doc.provenance.input_sha256,
      document: JSON.stringify(doc),
      facts: JSON.stringify(facts),
      computedAt: doc.provenance.computed_at,
    });
  await row("metadataQuality", mq, report.facts.metadataQuality);
  if (o.conformance)
    await row("conformance", report.documents.conformance, report.facts.conformance);
}

/** A dataset, its version and (optionally) its records. */
async function seed(
  id: string,
  over: Parameters<typeof seedDataset>[2] = {},
  records: Parameters<typeof store>[2] | null = {},
): Promise<void> {
  seedDataset(db, id, over);
  seedVersion(db, id, "1.0.0");
  if (records !== null) await store(id, "1.0.0", records);
}

const ITEMS = metadataItemIds();

function expectSums(body: Loose) {
  expect(Object.keys(body.items).sort()).toEqual([...ITEMS].sort());
  for (const id of ITEMS) {
    const item = body.items[id];
    expect(Object.keys(item).sort(), id).toEqual([...METADATA_ARCHIVE_BUCKETS].sort());
    const sum = METADATA_ARCHIVE_BUCKETS.reduce((n, b) => n + item[b], 0);
    expect([id, sum]).toEqual([id, body.datasets_public]);
  }
}

describe("the tally", () => {
  test("public datasets only; buckets add up; stale counted; profile and conformance tallied", async () => {
    // Counted: four public datasets.
    await seed("on099981", {}, { conformance: "warnings-only" });
    await seed(
      "on099982",
      {},
      { fixture: "eeg-placeholders", checker: "0.9.0", conformance: "annex-mixed" },
    );
    await seed("on099983", {}, null);
    await seed("on099984", {}, { conformanceFailure: "validator_failed" });
    // Excluded, each with records that would change the counts.
    await seed("on099985", { visibility: "private" }, { conformance: "warnings-only" });
    await seed("on099986", { anonymous: 1 }, { conformance: "warnings-only" });
    await seed(
      "on099987",
      { withdrawnAt: "2026-05-01 00:00:00" },
      { conformance: "warnings-only" },
    );
    await seed("on099988", { ezidStatus: "unavailable" }, { conformance: "warnings-only" });
    await seed("on099989", { firstPublishedAt: null }, { conformance: "warnings-only" });
    await seed("on099990", { status: "archived" }, { conformance: "warnings-only" });
    await seed("nm099981", {}, { conformance: "warnings-only" });
    await seed("xx099981", {}, { conformance: "warnings-only" });

    const r = await get();
    expect(r.status).toBe(200);
    expect(MetadataArchiveAnswerSchema.safeParse(r.body).success).toBe(true);
    const b = r.body;
    expect(b.format).toBe(METADATA_ARCHIVE_FORMAT);
    expect(b.datasets_public).toBe(4);
    expect(b.datasets_counted).toBe(3);
    expectSums(b);
    // The stale record is counted, and visible by its version.
    expect(b.checker_versions).toEqual({ "1.0.0": 2, "0.9.0": 1 });
    expect(b.item_set_versions).toEqual({ "1.0.0": 3 });
    // The dataset without a record is not processed for every item.
    for (const id of ITEMS) expect(b.items[id].not_processed).toBeGreaterThanOrEqual(1);
    expect(b.items["metadata.readme"].all).toBeGreaterThanOrEqual(1);
    const profile = b.profiles["eeg-bids-metadata-stats-2024"];
    expect(profile.datasets).toBe(3);
    expect(profile.true_counts.README).toBeGreaterThanOrEqual(1);
    for (const n of Object.values(profile.true_counts) as number[])
      expect(n).toBeLessThanOrEqual(3);
    expect(b.conformance).toEqual({
      datasets_counted: 2,
      passing: 1,
      failing: 1,
      failed: 1,
      validator_versions: { "3.0.2": 2 },
    });
    // Counts only: no share, rank or score anywhere.
    expect(JSON.stringify(b)).not.toMatch(/percent|share|rank|score|ratio/);
  });

  test("the newest version's record is the one counted, as the projection selects it", async () => {
    seedDataset(db, "on099981");
    seedVersion(db, "on099981", "1.0.0", "2026-02-01 00:00:00");
    seedVersion(db, "on099981", "1.1.0", "2026-03-01 00:00:00");
    await store("on099981", "1.0.0", { checker: "0.9.0" });
    await store("on099981", "1.1.0", { fixture: "eeg-placeholders" });
    const b = (await get()).body;
    expect(b.datasets_counted).toBe(1);
    expect(b.checker_versions).toEqual({ "1.0.0": 1 });
    expectSums(b);
  });

  test("an empty archive answers zeros, every item present", async () => {
    const b = (await get()).body;
    expect(b.datasets_public).toBe(0);
    expect(b.datasets_counted).toBe(0);
    expectSums(b);
  });

  test("a selected record that fails its check is not counted, and its dataset is not processed", async () => {
    console.warn = () => {};
    await seed("on099981");
    db.run(
      "UPDATE dataset_quality_records SET document = json_set(document, '$.stale', 1) WHERE dataset_id = 'on099981'",
    );
    const b = (await get()).body;
    expect(b.datasets_public).toBe(1);
    expect(b.datasets_counted).toBe(0);
    for (const id of ITEMS) expect(b.items[id].not_processed).toBe(1);
  });
});

describe("the buckets (pure)", () => {
  test("each state and value goes to its bucket", () => {
    expect(bucketOf({ state: "measured", value: "present", with: 3, of: 3 })).toBe("all");
    expect(bucketOf({ state: "measured", value: "present", with: 2, of: 3 })).toBe("some");
    expect(bucketOf({ state: "measured", value: "present", with: null, of: null })).toBe("all");
    expect(bucketOf({ state: "measured", value: "placeholder", with: 3, of: 3 })).toBe(
      "placeholder_only",
    );
    expect(bucketOf({ state: "measured", value: "absent", with: 0, of: 3 })).toBe("none");
    for (const s of [
      "not_applicable",
      "not_supported",
      "not_computable",
      "unknown",
      "withheld",
      "not_processed",
      "failed",
    ]) {
      expect(bucketOf({ state: s, value: null })).toBe(s as never);
    }
  });

  test("the tally of no records over n public datasets is n not processed per item", () => {
    const t = archiveTally([], 7);
    for (const id of ITEMS) expect(t.items[id]?.not_processed).toBe(7);
  });
});

describe("the route", () => {
  test("headers: public for five minutes, with the archive's cache tag", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.cacheControl).toBe("public, max-age=300, s-maxage=300");
    expect(r.cacheTag).toBe("nemar-quality-archive");
  });

  test("a query parameter is refused 400, uncached", async () => {
    for (const path of ["/datasets/quality/metadata?x=1", "/datasets/quality/metadata?"]) {
      const r = await get(path);
      expect(r.status).toBe(400);
      expect(r.cacheControl).toBe("no-store");
    }
  });

  test("a database fault is a 503 with Retry-After, never cached", async () => {
    console.error = () => {};
    db.run("DROP TABLE dataset_quality_records");
    const r = await get();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: "quality_archive_unavailable" });
    expect(r.retryAfter).toBe("30");
    expect(r.cacheControl).toBe("no-store");
    expect(r.cacheTag).toBeNull();
  });

  test("past the document bound the answer is a 503, logged, never a silent timeout", async () => {
    const logged: string[] = [];
    console.error = (...a: unknown[]) => void logged.push(a.join(" "));
    db.run("BEGIN");
    for (let i = 0; i <= ARCHIVE_MAX_DOCUMENTS; i++) {
      const id = `on${String(i).padStart(6, "0")}`;
      seedDataset(db, id);
      seedVersion(db, id, "1.0.0");
      db.run(
        `INSERT INTO dataset_quality_records (dataset_id, dataset_version, namespace, checker_name,
           checker_version, source_commit, tool_commit, input_sha256, document, facts, computed_at)
         VALUES (?, '1.0.0', 'metadataQuality', 'nemar-metadata', '1.0.0', ?, ?, ?, '{}', NULL,
                 '2026-12-01T00:00:00Z')`,
        [id, COMMIT, "7".repeat(40), "1".repeat(64)],
      );
    }
    db.run("COMMIT");
    const r = await get();
    expect(r.status).toBe(503);
    expect(r.cacheControl).toBe("no-store");
    expect(logged.some((l) => l.includes("too_many_documents"))).toBe(true);
  });

  test("registered before GET /:id, so the literal path is never taken for an id", () => {
    const paths = datasetRoutes.routes.filter((r) => r.method === "GET").map((r) => r.path);
    expect(paths.indexOf("/quality/metadata")).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf("/quality/metadata")).toBeLessThan(paths.indexOf("/:id"));
  });
});
