/**
 * Migration 0196_compute_product_location.sql (derivative-store-direct, card D1), on two engines: bun:sqlite and
 * Miniflare's D1, the implementation `wrangler --local` runs.
 *
 * What is pinned: every derivative row that exists when the migration lands gets `location = 'd/' || key || '/'`,
 * whatever its state and class (a published row included: the column is not one its trigger guards), and keeps
 * every other column; every stamp gets `product_signed_until` and `product_swept_at` NULL and keeps the rest;
 * `compute_jobs` has exactly the columns it had; and the file adds three columns and one UPDATE, with no CHECK, no
 * index, no table and no trigger.
 */

import { Database } from "bun:sqlite";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  MIGRATIONS_DIR,
  applyMigrations,
  migrationCall,
  migrationFiles,
} from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne, startMiniflare } from "./helpers/miniflare-lifecycle";

const FILE = "0196_compute_product_location.sql";
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), "utf-8");

type Row = Record<string, unknown>;

interface Engine {
  name: string;
  /** Run a statement; the error text when the engine refused it, else null. */
  run(sql: string, ...binds: unknown[]): Promise<string | null>;
  all<T>(sql: string, ...binds: unknown[]): Promise<T[]>;
  /** Apply 0196; the error text when the engine refused it, else null. */
  migrate(): Promise<string | null>;
}

/** The Miniflare D1 binding of the live instance, refreshed before each test. */
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;

/** Both engines, migrated up to (not including) 0196. */
function engines(): Engine[] {
  const db = new Database(":memory:");
  for (const f of migrationFiles().filter((f) => f < FILE)) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf-8"));
  }
  const guarded = async (body: () => unknown): Promise<string | null> => {
    try {
      await body();
      return null;
    } catch (err) {
      return String(err);
    }
  };
  return [
    {
      name: "bun:sqlite",
      run: (sql, ...binds) => guarded(() => db.prepare(sql).run(...(binds as never[]))),
      all: async <T>(sql: string, ...binds: unknown[]) =>
        db.prepare(sql).all(...(binds as never[])) as T[],
      migrate: () => guarded(() => db.exec(SQL)),
    },
    {
      name: "Miniflare D1",
      run: (sql, ...binds) =>
        guarded(() =>
          d1
            .prepare(sql)
            .bind(...binds)
            .run(),
        ),
      all: async <T>(sql: string, ...binds: unknown[]) =>
        (
          await d1
            .prepare(sql)
            .bind(...binds)
            .all<T>()
        ).results,
      migrate: () => guarded(() => d1.prepare(migrationCall(SQL)).run()),
    },
  ];
}

const HEX = "0123456789abcdef".repeat(4);

const insert = (e: Engine, table: string, row: Row) => {
  const cols = Object.keys(row);
  return e.run(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    ...cols.map((c) => row[c]),
  );
};

const stamp = (n: number, over: Row = {}): Row => ({
  dataset_id: `nm${String(400 + n).padStart(6, "0")}`,
  version: "v1.0.0",
  recipe: "nemar-floor",
  recipe_version: "1.0.0-b5",
  engine: "eegprep@0.5.0",
  attempt: 1,
  state: "succeeded",
  job_id: `job_${(0xa00 + n).toString(16).padStart(24, "0")}`,
  ...over,
});

const derivative = (n: number, over: Row = {}): Row => ({
  key: n.toString(16).padStart(64, "0"),
  dataset_id: `nm${String(400 + n).padStart(6, "0")}`,
  version: "v1.0.0",
  recipe: "nemar-floor",
  recipe_version: "1.0.0-b5",
  engine: "eegprep@0.5.0",
  input: "zarr",
  profile: "serving",
  input_digest: `sha256:${HEX}`,
  image_digest: `sha256:${HEX}`,
  job_id: `job_${(0xa00 + n).toString(16).padStart(24, "0")}`,
  stamp_id: n,
  object_count: 5,
  bytes: 100,
  ...over,
});

const kept = keepMiniflareForFile({
  start: () =>
    startMiniflare(
      () =>
        new Miniflare({
          modules: true,
          script: "export default { fetch() { return new Response(null, { status: 204 }); } };",
          compatibilityDate: "2024-12-01",
          d1Databases: ["DB"],
        }),
      async (mf) => {
        const d1 = await mf.getD1Database("DB");
        await applyMigrations(
          d1,
          migrationFiles().filter((f) => f < FILE),
        );
        return { d1 };
      },
    ),
  probe: ({ d1 }) => selectOne(d1),
});

let both: Engine[];
beforeAll(() => {
  both = engines();
});

beforeEach(() => {
  d1 = kept.current.d1;
});

/** The code of the file: what is left once its comment lines are dropped. */
const code = SQL.split("\n")
  .filter((l) => !/^\s*--/.test(l))
  .join("\n");

describe("the file", () => {
  test("three columns, nullable, and one UPDATE of the new column: no CHECK, index, table, trigger or compute_jobs", () => {
    expect(
      [...code.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+) TEXT;/g)].map((m) => [m[1], m[2]]),
    ).toEqual([
      ["compute_pipeline_stamps", "product_signed_until"],
      ["compute_pipeline_stamps", "product_swept_at"],
      ["compute_derivatives", "location"],
    ]);
    expect([...code.matchAll(/\bUPDATE\b[^;]*;/gi)].map((m) => m[0])).toEqual([
      "UPDATE compute_derivatives SET location = 'd/' || key || '/';",
    ]);
    expect(code).not.toMatch(/\b(CHECK|CREATE|DROP|DELETE|INSERT|RENAME|DEFAULT|NOT NULL)\b/i);
    expect(code).not.toMatch(/compute_jobs/);
  });
});

describe("migration 0196 over rows that exist", () => {
  test("every derivative row gets its d/<key>/ location and every stamp two NULL columns; nothing else moves (MUTATION: drop the UPDATE)", async () => {
    expect(both).toHaveLength(2);
    for (const e of both) {
      // What the Worker wrote before 0196: a stored row, a failed one, an expired catalog one, a published one.
      for (const n of [1, 2, 3, 4])
        expect([e.name, await insert(e, "compute_pipeline_stamps", stamp(n))]).toEqual([
          e.name,
          null,
        ]);
      expect(
        await insert(e, "compute_derivatives", derivative(1, { state: "copying" })),
      ).toBeNull();
      expect(
        await insert(
          e,
          "compute_derivatives",
          derivative(2, { state: "failed", failure: "copy_mismatch" }),
        ),
      ).toBeNull();
      expect(
        await insert(
          e,
          "compute_derivatives",
          derivative(3, {
            state: "expired",
            retention: "catalog",
            copied: 0,
            ended_at: "2026-12-01 00:00:00",
          }),
        ),
      ).toBeNull();
      expect(
        await insert(
          e,
          "compute_derivatives",
          derivative(4, {
            state: "stored",
            retention: "published",
            copied: 5,
            stored_at: "2026-12-01 00:00:00",
          }),
        ),
      ).toBeNull();
      const jobsWere = await e.all<Row>(
        "SELECT * FROM pragma_table_info('compute_jobs') ORDER BY cid",
      );
      const stampsWere = await e.all<Row>("SELECT * FROM compute_pipeline_stamps ORDER BY id");
      const rowsWere = await e.all<Row>("SELECT * FROM compute_derivatives ORDER BY key");
      expect(rowsWere.every((r) => !("location" in r))).toBe(true);
      expect(
        stampsWere.every((r) => !("product_signed_until" in r) && !("product_swept_at" in r)),
      ).toBe(true);

      expect([e.name, await e.migrate()]).toEqual([e.name, null]);

      const rowsNow = await e.all<Row>("SELECT * FROM compute_derivatives ORDER BY key");
      expect(rowsNow.map((r) => r.location)).toEqual(rowsWere.map((r) => `d/${r.key}/`));
      expect(rowsNow.map(({ location: _, ...rest }) => rest)).toEqual(rowsWere);
      const stampsNow = await e.all<Row>("SELECT * FROM compute_pipeline_stamps ORDER BY id");
      expect(stampsNow.map((r) => [r.product_signed_until, r.product_swept_at])).toEqual(
        stampsWere.map(() => [null, null]),
      );
      expect(
        stampsNow.map(({ product_signed_until: _, product_swept_at: __, ...rest }) => rest),
      ).toEqual(stampsWere);
      // compute_jobs is frozen: the same columns, in the same order, with the same types.
      expect(
        await e.all<Row>("SELECT * FROM pragma_table_info('compute_jobs') ORDER BY cid"),
      ).toEqual(jobsWere);

      // A row made after it has no location until a statement writes one: null is the direct layout.
      expect(await insert(e, "compute_derivatives", derivative(5))).toBeNull();
      expect(
        await e.all<Row>("SELECT location FROM compute_derivatives WHERE stamp_id = 5"),
      ).toEqual([{ location: null }]);
      // A published row takes a location change: no trigger guards the column.
      expect(
        await e.run("UPDATE compute_derivatives SET location = NULL WHERE stamp_id = 4"),
      ).toBeNull();
    }
  });
});
