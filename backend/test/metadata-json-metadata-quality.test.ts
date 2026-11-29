/**
 * `extensions.metadataQuality` in `GET /:id/metadata.json` and `GET /:id/page-bundle.json` (ADR 0146
 * decisions 11 and 12, ADR 0137 decision 7; epic #2524 phase 1a.2), through the real `dataRoutes` router
 * over a real bun:sqlite D1 carrying every production migration. The stored documents are the real
 * checker's over synthetic fixture trees (helpers/metadata-quality-harness.ts), written with the result
 * route's own insert. The bucket's host is sent to a loopback stand-in, so no request leaves the machine.
 *
 * What is pinned, each case by the mutation it names:
 *  - a public dataset's selected record is served as stored, on both documents, and the extensions
 *    validate against the vendored neuroschema;
 *  - the record of the latest version wins, else the newest earlier version's; a newer checker's wins;
 *  - private (404), anonymous, withdrawn, tombstoned and never-published datasets show none;
 *  - a selected document that fails the schema or the item checks is left out, the rest stands, the
 *    bundle is `quality_degraded`, and no earlier version's record stands in for it;
 *  - a failed read leaves the namespace out of `metadata.json` and sets `quality_degraded`, so the
 *    bundle is not `complete` and is not cached;
 *  - no `stale` member is ever added;
 *  - (phase 1a.3) `extensions.conformance` is projected beside it, selected on its own: after a validator
 *    pin bump the newer record wins, and until then the record served names its own validator version
 *    (a reader derives stale from it against the pin; nothing is added); an invalid one is left out and
 *    degrades the bundle while `metadataQuality` stands.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  compileNeuroschemaValidator,
  formatAjvErrors,
} from "../../test/contract/neuroschema-validator";
import { dataRoutes } from "../src/routes/data";
import { storeQualityRecord } from "../src/services/quality-records";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import {
  type GithubStandIn,
  goodReport,
  routeS3To,
  seedDataset,
  seedVersion,
  startGithubStandIn,
  withConformance,
} from "./helpers/metadata-quality-harness";

const validateExtensions = compileNeuroschemaValidator(
  "nsc:/extensions/extensionsContainer.schema.json",
);

// biome-ignore lint/suspicious/noExplicitAny: documents are read field by field
type Loose = Record<string, any>;

/** Ids of a local test database only: outside the fixture band, no OpenNeuro dataset has them. */
const ID = "on099981";

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let gh: GithubStandIn;
let restore: () => void;
const quiet = { warn: console.warn, error: console.error };

const env = (): Bindings =>
  ({
    DB: realD1(db),
    ENVIRONMENT: "test",
    S3_BUCKET: "nemar",
    AWS_REGION: "us-east-2",
    AWS_ACCESS_KEY_ID: "AKIATESTONLY0000",
    AWS_SECRET_ACCESS_KEY: "test-only-secret",
  }) as Bindings;

beforeAll(() => {
  gh = startGithubStandIn();
});
afterAll(() => gh.stop());
beforeEach(() => {
  gh.reset();
  db = freshDb();
  app = new Hono();
  app.route("/", dataRoutes);
  restore = routeS3To(gh);
});
afterEach(() => {
  restore();
  console.warn = quiet.warn;
  console.error = quiet.error;
});

/** Store the real checker's record of `fixture` for a version, as the result route writes it. */
async function store(
  id: string,
  version: string,
  o: { fixture?: string; checker?: string; change?: (doc: Loose) => void } = {},
): Promise<Loose> {
  const commit = "c".repeat(40);
  const report = (await goodReport(id, version, commit, o.fixture)) as Loose;
  const doc = report.documents.metadataQuality as Loose;
  if (o.checker) doc.provenance.checker.version = o.checker;
  const { checker, input_sha256, computed_at } = doc.provenance;
  o.change?.(doc);
  await storeQualityRecord(realD1(db), {
    datasetId: id,
    datasetVersion: version,
    namespace: "metadataQuality",
    checkerName: "nemar-metadata",
    checkerVersion: checker.version,
    sourceCommit: commit,
    toolCommit: "7".repeat(40),
    inputSha256: input_sha256,
    document: JSON.stringify(doc),
    facts: JSON.stringify(report.facts.metadataQuality),
    computedAt: computed_at,
  });
  return doc;
}

async function metadata(id: string) {
  const res = await app.request(`/${id}/metadata.json`, {}, env());
  return {
    status: res.status,
    body: (res.status === 200 ? await res.json() : null) as Loose | null,
  };
}

async function bundle(id: string) {
  const res = await app.request(`/${id}/page-bundle.json`, {}, env());
  const body = (res.status === 200 ? await res.json() : null) as Loose | null;
  return {
    status: res.status,
    data: body?.metadata?.data as Loose | undefined,
    complete: body?.complete,
    qualityDegraded: body?.quality_degraded,
    cacheControl: res.headers.get("Cache-Control"),
  };
}

const quality = async (id: string) => (await metadata(id)).body?.extensions.metadataQuality;

describe("a public dataset", () => {
  test("its record is served as stored on both documents, and the extensions validate", async () => {
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    const doc = await store(ID, "1.0.0");
    const { status, body } = await metadata(ID);
    expect(status).toBe(200);
    expect(body?.extensions.metadataQuality).toEqual(doc);
    expect(body?.extensions.metadataQuality.stale).toBeUndefined();
    const valid = validateExtensions(body?.extensions);
    expect(valid, formatAjvErrors(validateExtensions)).toBe(true);
    const b = await bundle(ID);
    expect(b.status).toBe(200);
    expect(b.data?.extensions.metadataQuality).toEqual(doc);
    expect(b.qualityDegraded).toBe(false);
  });

  test("the latest version's record wins; else the newest earlier version's", async () => {
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0", "2026-02-01 00:00:00");
    seedVersion(db, ID, "1.1.0", "2026-03-01 00:00:00");
    seedVersion(db, ID, "1.2.0", "2026-04-01 00:00:00");
    await store(ID, "1.0.0");
    const older = await store(ID, "1.1.0", { fixture: "eeg-placeholders" });
    // No record of 1.2.0: the newest earlier version's is shown, as stored, with nothing added.
    expect(await quality(ID)).toEqual(older);
    const latest = await store(ID, "1.2.0", { fixture: "eeg-inheritance" });
    expect(await quality(ID)).toEqual(latest);
  });

  test("a newer checker's record of the same version wins", async () => {
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    const newer = await store(ID, "1.0.0", { checker: "1.10.0" });
    await store(ID, "1.0.0", { checker: "1.9.0", fixture: "eeg-placeholders" });
    expect(await quality(ID)).toEqual(newer);
  });
});

/** Store the real reduction's conformance record of a version, as the result route writes it. */
async function storeConformance(
  id: string,
  version: string,
  o: { fixture?: string; validator?: string; change?: (doc: Loose) => void } = {},
): Promise<Loose> {
  const commit = "c".repeat(40);
  const report = (await withConformance(
    { version, source_commit: commit, documents: {}, facts: {} },
    o.fixture,
    o.validator,
  )) as Loose;
  const doc = report.documents.conformance as Loose;
  const { checker, input_sha256, computed_at } = doc.provenance;
  o.change?.(doc);
  await storeQualityRecord(realD1(db), {
    datasetId: id,
    datasetVersion: version,
    namespace: "conformance",
    checkerName: "nemar-conformance",
    checkerVersion: checker.version,
    sourceCommit: commit,
    toolCommit: "7".repeat(40),
    inputSha256: input_sha256,
    document: JSON.stringify(doc),
    facts: JSON.stringify(report.facts.conformance),
    computedAt: computed_at,
  });
  return doc;
}

describe("the conformance record (phase 1a.3)", () => {
  test("it is projected beside metadataQuality on both documents, and the extensions validate", async () => {
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    const mq = await store(ID, "1.0.0");
    const doc = await storeConformance(ID, "1.0.0", { fixture: "annex-mixed" });
    const { body } = await metadata(ID);
    expect(body?.extensions.metadataQuality).toEqual(mq);
    expect(body?.extensions.conformance).toEqual(doc);
    expect(body?.extensions.conformance.stale).toBeUndefined();
    const valid = validateExtensions(body?.extensions);
    expect(valid, formatAjvErrors(validateExtensions)).toBe(true);
    const b = await bundle(ID);
    expect(b.data?.extensions.conformance).toEqual(doc);
    expect(b.qualityDegraded).toBe(false);
  });

  test("before a pin bump's re-run the record names its own validator version; after it the newer record wins", async () => {
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    await storeConformance(ID, "1.0.0", { validator: "3.0.1" });
    let served = (await metadata(ID)).body?.extensions.conformance;
    expect(served.provenance.validator.version).toBe("3.0.1");
    expect(served.stale).toBeUndefined();
    const newer = await storeConformance(ID, "1.0.0", { validator: "3.0.2" });
    served = (await metadata(ID)).body?.extensions.conformance;
    expect(served).toEqual(newer);
  });

  test("an invalid record is left out and degrades the bundle; metadataQuality stands", async () => {
    console.warn = () => {};
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    const mq = await store(ID, "1.0.0");
    await storeConformance(ID, "1.0.0", {
      change: (d) => {
        d.counts.warning += 1;
      },
    });
    const { body } = await metadata(ID);
    expect(body?.extensions.conformance).toBeUndefined();
    expect(body?.extensions.metadataQuality).toEqual(mq);
    const b = await bundle(ID);
    expect(b.qualityDegraded).toBe(true);
    expect(b.complete).toBe(false);
  });

  test("an anonymous deposit shows no conformance record", async () => {
    seedDataset(db, ID, { anonymous: 1 });
    seedVersion(db, ID, "1.0.0");
    await storeConformance(ID, "1.0.0");
    expect((await metadata(ID)).body?.extensions?.conformance).toBeUndefined();
  });
});

describe("the gate and the anonymous rule", () => {
  test.each([
    ["anonymous", { anonymous: 1 }],
    ["withdrawn", { withdrawnAt: "2026-05-01 00:00:00" }],
    ["tombstoned", { ezidStatus: "unavailable" }],
    ["never published", { firstPublishedAt: null }],
  ] as const)("a %s dataset shows none", async (_name, over) => {
    seedDataset(db, ID, over);
    seedVersion(db, ID, "1.0.0");
    await store(ID, "1.0.0");
    const { status, body } = await metadata(ID);
    if (status === 200) expect(body?.extensions.metadataQuality).toBeUndefined();
    else expect(status).toBe(404);
    const b = await bundle(ID);
    if (b.status === 200) expect(b.data?.extensions.metadataQuality).toBeUndefined();
  });

  test("a private dataset is a 404 on both documents", async () => {
    seedDataset(db, ID, { visibility: "private" });
    seedVersion(db, ID, "1.0.0");
    await store(ID, "1.0.0");
    expect((await metadata(ID)).status).toBe(404);
    expect((await bundle(ID)).status).toBe(404);
  });
});

describe("what fails on read", () => {
  test("a stored document that fails the schema or the item checks is left out, with a log line", async () => {
    const warned: string[] = [];
    console.warn = (...a: unknown[]) => void warned.push(a.join(" "));
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    await store(ID, "1.0.0", {
      change: (doc) => {
        doc.provenance.input_sha256 = undefined;
      },
    });
    const { status, body } = await metadata(ID);
    expect(status).toBe(200);
    expect(body?.extensions.metadataQuality).toBeUndefined();
    expect(body?.name).toBe(ID);
    expect(
      warned.some((l) =>
        /quality_record_invalid dataset=on099981 namespace=metadataQuality id=\d+/.test(l),
      ),
    ).toBe(true);

    seedDataset(db, "on099982");
    seedVersion(db, "on099982", "1.0.0");
    await store("on099982", "1.0.0", {
      change: (doc) => {
        const row = doc.items.find((i: Loose) => i.of !== null);
        row.with = row.of + 1;
      },
    });
    expect(await quality("on099982")).toBeUndefined();
  });

  test("a selected record that fails its check marks the bundle degraded, so the gap is not cached", async () => {
    console.warn = () => {};
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    await store(ID, "1.0.0", {
      change: (doc) => {
        doc.provenance.input_sha256 = undefined;
      },
    });
    const b = await bundle(ID);
    expect(b.status).toBe(200);
    expect(b.data?.extensions.metadataQuality).toBeUndefined();
    expect(b.qualityDegraded).toBe(true);
    expect(b.complete).toBe(false);
    expect(b.cacheControl).toContain("no-store");
  });

  test("an invalid record of the latest version is never replaced by an earlier version's valid one", async () => {
    console.warn = () => {};
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0", "2026-02-01 00:00:00");
    seedVersion(db, ID, "1.1.0", "2026-03-01 00:00:00");
    await store(ID, "1.0.0");
    await store(ID, "1.1.0", {
      change: (doc) => {
        doc.provenance.computed_at = "yesterday";
      },
    });
    expect(await quality(ID)).toBeUndefined();
    const b = await bundle(ID);
    expect(b.data?.extensions.metadataQuality).toBeUndefined();
    expect(b.qualityDegraded).toBe(true);
  });

  test("a failed read leaves it out of metadata.json and sets quality_degraded on the bundle", async () => {
    console.error = () => {};
    console.warn = () => {};
    seedDataset(db, ID);
    seedVersion(db, ID, "1.0.0");
    await store(ID, "1.0.0");
    db.run("DROP TABLE dataset_quality_records");
    const { status, body } = await metadata(ID);
    expect(status).toBe(200);
    expect(body?.extensions.metadataQuality).toBeUndefined();
    expect(body?.name).toBe(ID);
    const b = await bundle(ID);
    expect(b.status).toBe(200);
    expect(b.qualityDegraded).toBe(true);
    expect(b.complete).toBe(false);
    expect(b.cacheControl).toContain("no-store");
  });
});
