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
const INSERT_AVAILABILITY = `INSERT INTO dataset_availability_published
  (dataset_id, keys_present, keys_total, measured_at, source, version, updated_at)
  VALUES (?, ?, ?, ?, 'import_check', 'v1.0.0', ?)`;
const availability = (share: number, missing: number, total: number) => ({
  keys_present_share: share,
  keys_missing: missing,
  keys_total: total,
  measured_at: "2026-12-01T12:34:56Z",
  source: "import_check",
});

const fixtures = [
  { name: "partial mirror", id: "on090001", expected: availability(0.5375, 222, 480) },
  { name: "mirror with no data present", id: "on090002", expected: availability(0, 4, 4) },
  { name: "complete mirror", id: "on090003", expected: availability(1, 0, 11) },
  { name: "complete non-mirror", id: "nm090004", expected: availability(1, 0, 11) },
  { name: "unmeasured mirror", id: "on090005", expected: undefined },
  { name: "measured empty key set", id: "on090006", expected: availability(1, 0, 0) },
  { name: "partial non-mirror", id: "nm090008", expected: availability(0.9, 1, 10) },
  { name: "repeating share", id: "on090009", expected: availability(1 / 3, 2, 3) },
];
const hidden = [
  { name: "private mirror", id: "on090010", withdrawnAt: null },
  { name: "withdrawn dataset", id: "on090011", withdrawnAt: MEASURED },
];

const db = miniflareD1ForFile({
  seed: async (d1) => {
    for (const { id, expected, visibility, withdrawnAt } of [
      ...fixtures.map((fixture) => ({ ...fixture, withdrawnAt: null, visibility: "public" })),
      ...hidden.map((fixture) => ({
        ...fixture,
        visibility: "private",
        expected: availability(0.9, 1, 10),
      })),
    ]) {
      await d1
        .prepare(
          `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, source, withdrawn_at)
           VALUES (?, ?, -1, 'active', ?, ?, ?)`,
        )
        .bind(id, id, visibility, id.startsWith("on") ? "openneuro" : "nemar", withdrawnAt)
        .run();
      if (expected) {
        await d1
          .prepare(INSERT_AVAILABILITY)
          .bind(
            id,
            expected.keys_total - expected.keys_missing,
            expected.keys_total,
            MEASURED,
            MEASURED,
          )
          .run();
      }
    }

    // Neither a fleet summary nor an attempt's check is a published key measurement.
    await d1.batch([
      d1
        .prepare(
          `INSERT INTO dataset_availability
           (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
           VALUES ('on090005', '1.0.0', 0, 0.25, 3, 4, ?)`,
        )
        .bind(MEASURED),
      d1
        .prepare(
          `INSERT INTO import_jobs
             (dataset_id, source, source_id, status, data_verified_commit, data_verified_at,
              data_verified_keys, data_keys_missing)
           VALUES ('on090005', 'openneuro', 'ds090005', 'finalizing', ?, ?, 1, 3)`,
        )
        .bind("a".repeat(40), MEASURED),
    ]);

    // Only public fixtures count toward the maximum page size. Keep all fixtures
    // ahead of the filler so an accidentally exposed private row appears on page one.
    await d1
      .prepare(
        `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < ?)
         INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, source, created_at)
         SELECT printf('nm091%03d', n), 'Catalog filler', -1, 'active', 'public', 'nemar', '2020-01-01'
         FROM ids`,
      )
      .bind(200 - fixtures.length)
      .run();
  },
});

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
app.use("*", guardD1Requests);
app.route("/datasets", datasetRoutes);

const request = (path: string) =>
  countD1(() =>
    app.request(path, {}, { DB: db.d1 as unknown as D1Database, ENVIRONMENT: "test" } as Bindings),
  );

test.each(fixtures)("GET /datasets/:id availability for $name", async ({ id, expected }) => {
  const { value } = await request(`/datasets/${id}`);
  expect(value.status).toBe(200);
  const { dataset } = datasetDetailEnvelopeSchema.parse(await value.json());
  expect(dataset.dataset_id).toBe(id);
  if (!expected) {
    expect(dataset).not.toHaveProperty("availability");
  } else {
    expect(dataset.availability).toMatchObject({
      keys_total: expected.keys_total,
      keys_missing: expected.keys_missing,
      measured_at: expected.measured_at,
      source: expected.source,
    });
    expect(dataset.availability?.keys_present_share).toBeCloseTo(expected.keys_present_share, 15);
  }
});

test.each(hidden)("$name stays out of detail and the public list", async ({ id }) => {
  expect((await request(`/datasets/${id}`)).value.status).toBe(404);
  const { value } = await request("/datasets?limit=200");
  expect(value.status).toBe(200);
  const { datasets } = datasetListEnvelopeSchema.parse(await value.json());
  expect(datasets).toHaveLength(200);
  expect(datasets.some((dataset) => dataset.dataset_id === id)).toBe(false);
});

test("GET /datasets adds one D1 statement for availability on both one-row and full pages", async () => {
  const small = await request("/datasets?limit=1");
  const full = await request("/datasets?limit=200");
  expect(small.value.status).toBe(200);
  expect(full.value.status).toBe(200);
  const { datasets } = datasetListEnvelopeSchema.parse(await full.value.json());
  expect(datasetListEnvelopeSchema.parse(await small.value.json()).datasets).toHaveLength(1);
  expect(datasets).toHaveLength(200);
  console.log(
    `[catalog D1] limit=1: ${small.calls} calls, ${small.statements} statements; limit=200: ${full.calls} calls, ${full.statements} statements`,
  );
  expect([small.statements, full.statements]).toEqual([3, 3]);
  for (const { id, expected } of fixtures) {
    const row = datasets.find((dataset) => dataset.dataset_id === id);
    expect(row).toBeDefined();
    expect(row?.availability).toEqual(expected);
  }
});

test("D1 rejects invalid published availability counts", async () => {
  const insert = db.d1.prepare(INSERT_AVAILABILITY);
  for (const [present, total] of [
    [0, -1],
    [-1, 1],
    [2, 1],
  ] as const) {
    await expect(insert.bind("on090005", present, total, MEASURED, MEASURED).run()).rejects.toThrow(
      /CHECK constraint failed/,
    );
  }
});

test("a D1 availability lookup failure fails both record routes", async () => {
  await db.d1
    .prepare("ALTER TABLE dataset_availability_published RENAME COLUMN measured_at TO broken")
    .run();
  try {
    expect((await request("/datasets/on090001")).value.status).toBe(500);
    expect((await request("/datasets?limit=200")).value.status).toBe(500);
  } finally {
    await db.d1
      .prepare("ALTER TABLE dataset_availability_published RENAME COLUMN broken TO measured_at")
      .run();
  }
});
