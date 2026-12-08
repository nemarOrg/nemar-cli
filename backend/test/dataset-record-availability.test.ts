/** CI TIER: unit-pure. Real catalog routes and D1 guard over loopback Miniflare D1. */
import { expect, test } from "bun:test";
import { Hono } from "hono";
import {
  datasetDetailEnvelopeSchema,
  datasetListEnvelopeSchema,
} from "../../shared/contract/dataset";
import { countD1, guardD1Requests } from "../src/lib/d1-guard";
import { datasetRoutes } from "../src/routes/datasets";
import type { Bindings, Variables } from "../src/types/bindings";
import { miniflareD1ForFile } from "./helpers/miniflare-d1";

const MEASURED = "2026-12-01 12:34:56";
const availability = (share: number, missing: number) => ({
  keys_present_share: share,
  keys_missing: missing,
  measured_at: "2026-12-01T12:34:56Z",
  source: "import_finalize",
});

const fixtures = [
  {
    name: "partial mirror",
    id: "on090001",
    present: 258,
    missing: 222,
    expected: availability(0.5375, 222),
  },
  {
    name: "mirror with no data present",
    id: "on090002",
    present: 0,
    missing: 4,
    expected: availability(0, 4),
  },
  {
    name: "complete mirror",
    id: "on090003",
    present: 11,
    missing: null,
    expected: availability(1, 0),
  },
  { name: "complete non-mirror", id: "nm090004", present: 11, missing: null, expected: undefined },
  { name: "unmeasured mirror", id: "on090005", present: null, missing: null, expected: undefined },
  {
    name: "mirror with an empty key set",
    id: "on090006",
    present: 0,
    missing: null,
    expected: undefined,
  },
  {
    name: "mirror with a rolled-back check",
    id: "on090007",
    present: 3,
    missing: 2,
    rolledBack: true,
    expected: undefined,
  },
];

const db = miniflareD1ForFile({
  seed: async (d1) => {
    for (const { id, present, missing, rolledBack } of fixtures) {
      const mirror = id.startsWith("on");
      const source = mirror ? "openneuro" : "nemar";
      const sourceId = mirror ? `ds${id.slice(2)}` : id;
      await d1.batch([
        d1
          .prepare(
            `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, source, source_id)
           VALUES (?, ?, -1, 'active', 'public', ?, ?)`,
          )
          .bind(id, id, source, sourceId),
        d1
          .prepare(
            `INSERT INTO import_jobs
            (dataset_id, source, source_id, status, data_verified_commit, data_verified_at,
             data_verified_keys, data_keys_missing, data_missing_digest, data_tree_digest)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            source,
            sourceId,
            rolledBack ? "rolled_back" : "complete",
            present === null ? null : "a".repeat(40),
            present === null ? null : MEASURED,
            present,
            missing,
            missing === null ? null : "b".repeat(64),
            missing === null ? null : "c".repeat(64),
          ),
      ]);
    }
    // The fleet summary knows paths and bytes. Neither is a distinct-key measurement.
    await d1
      .prepare(
        `INSERT INTO dataset_availability
        (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
       VALUES ('on090005', '1.0.0', 0, 0.25, 3, 4, ?)`,
      )
      .bind(MEASURED)
      .run();

    // Fill a maximum-size page to exercise D1's bound parameter limit as well as statement count.
    await d1
      .prepare(
        `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < ?)
       INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, source)
       SELECT printf('nm091%03d', n), 'Catalog filler', -1, 'active', 'public', 'nemar' FROM ids`,
      )
      .bind(200 - fixtures.length)
      .run();
  },
});

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
app.use("*", guardD1Requests);
app.route("/datasets", datasetRoutes);

async function request(path: string) {
  const result = await countD1(() =>
    app.request(path, {}, { DB: db.d1 as unknown as D1Database, ENVIRONMENT: "test" } as Bindings),
  );
  expect(result.value.status).toBe(200);
  return { body: await result.value.json(), statements: result.statements, calls: result.calls };
}

test.each(fixtures)("GET /datasets/:id availability for $name", async ({ id, expected }) => {
  const { body } = await request(`/datasets/${id}`);
  const { dataset } = datasetDetailEnvelopeSchema.parse(body);
  expect(dataset.dataset_id).toBe(id);
  if (expected === undefined) expect(dataset).not.toHaveProperty("availability");
  else expect(dataset.availability).toEqual(expected);
});

test("GET /datasets adds one D1 statement for availability on both one-row and full pages", async () => {
  const small = await request("/datasets?limit=1");
  const full = await request("/datasets?limit=200");
  const { datasets } = datasetListEnvelopeSchema.parse(full.body);
  expect(datasetListEnvelopeSchema.parse(small.body).datasets).toHaveLength(1);
  expect(datasets).toHaveLength(200);
  console.log(
    `[catalog D1] limit=1: ${small.calls} calls, ${small.statements} statements; limit=200: ${full.calls} calls, ${full.statements} statements`,
  );
  expect([small.statements, full.statements]).toEqual([3, 3]);
  for (const { id, expected } of fixtures) {
    const row = datasets.find((dataset) => dataset.dataset_id === id);
    expect(row).toBeDefined();
    if (expected === undefined) expect(row).not.toHaveProperty("availability");
    else expect(row?.availability).toEqual(expected);
  }
});
