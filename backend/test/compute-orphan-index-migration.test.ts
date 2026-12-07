/**
 * Migration 0176_compute_jobs_orphan_index.sql (#2131), on two engines: bun:sqlite and Miniflare's D1, the
 * implementation `wrangler --local` runs, each migrated from empty through every file.
 *
 * What is pinned: the planner reads the orphan sweep (`ORPHAN_ROWS_SQL`) and the orphan leg of the tenant
 * guard (`TENANT_COUNTS_SQL`, and the hold guard built on it) through `compute_jobs_orphan`, with no scan of
 * the table and no sort for the sweep's rotation; and the index changes neither statement's answer, which is
 * checked by reading both with the index and again after dropping it.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { TENANT_POLICY_DEFAULT } from "../../shared/contract/compute";
import { ORPHAN_ROWS_SQL } from "../src/services/compute-advance";
import { TENANT_COUNTS_SQL, tenantGuard } from "../src/services/compute-tenant";
import { insertJob } from "./helpers/compute-user-seed";
import { MIGRATIONS_DIR, applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne } from "./helpers/miniflare-lifecycle";

const FILE = "0176_compute_jobs_orphan_index.sql";
const INDEX = "compute_jobs_orphan";

const STATEMENTS: ReadonlyArray<readonly [string, string]> = [
  ["the orphan sweep", ORPHAN_ROWS_SQL],
  ["the tenant counts", TENANT_COUNTS_SQL],
  ["the hold guard", `SELECT ${tenantGuard("pipelines", TENANT_POLICY_DEFAULT).sql}`],
];

/** EXPLAIN QUERY PLAN with every placeholder bound to 1 (the plan does not depend on the values). */
const explainOf = (sql: string) => `EXPLAIN QUERY PLAN ${sql.replace(/\?\d*/g, "1")}`;

let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let db: Database;

const kept = keepMiniflareForFile({
  start: async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null, { status: 204 }); } };",
      compatibilityDate: "2024-12-01",
      d1Databases: ["DB"],
    });
    try {
      await applyMigrations(await mf.getD1Database("DB"), migrationFiles());
      return { mf };
    } catch (err) {
      await mf.dispose().catch(() => {});
      throw err;
    }
  },
  probe: async ({ mf }) => selectOne(await mf.getD1Database("DB")),
});

beforeAll(async () => {
  expect(migrationFiles()).toContain(FILE);
  db = new Database(":memory:");
  for (const f of migrationFiles()) db.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf-8"));
}, 60_000);

beforeEach(async () => {
  d1 = await kept.current.mf.getD1Database("DB");
});

afterAll(async () => {
  db?.close();
});

const plans = async (engine: 0 | 1, sql: string): Promise<string[]> =>
  engine === 0
    ? (db.query(explainOf(sql)).all() as Array<{ detail: string }>).map((r) => r.detail)
    : (await d1.prepare(explainOf(sql)).all<{ detail: string }>()).results.map((r) => r.detail);

describe("the orphan reads use the partial index", () => {
  for (const engine of [0, 1] as const) {
    const label = engine === 0 ? "bun:sqlite" : "Miniflare D1";
    for (const [name, sql] of STATEMENTS) {
      test(`${name} names ${INDEX} and scans no table [${label}]`, async () => {
        const detail = await plans(engine, sql);
        expect([name, detail.some((d) => d.includes(`INDEX ${INDEX}`))]).toEqual([name, true]);
        const tableScans = detail.filter(
          (d) => /\bSCAN compute_jobs\b/.test(d) && !/\bINDEX\b/.test(d),
        );
        expect([name, tableScans]).toEqual([name, []]);
      });
    }

    test(`the sweep reads its rotation in index order, with no sort [${label}]`, async () => {
      const detail = await plans(engine, ORPHAN_ROWS_SQL);
      expect(detail.filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
    });
  }
});

describe("the index changes no answer", () => {
  test("the sweep's rows and order and the counts are the same with the index and without it", () => {
    const scratch = new Database(":memory:");
    for (const f of migrationFiles()) scratch.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf-8"));
    const orphan = (examined: string | null, created: string, uuid: string) => {
      const id = insertJob(scratch, { state: "failed" });
      scratch
        .query(
          "UPDATE compute_jobs SET orphan_tapis_uuid = ?, examined_at = ?, created_at = ? WHERE id = ?",
        )
        .run(uuid, examined, created, id);
      return id;
    };
    const late = orphan("2026-11-02 00:00:00", "2026-10-01 00:00:00", "orphan-late");
    const never = orphan(null, "2026-10-03 00:00:00", "orphan-never");
    const tieB = orphan("2026-11-01 00:00:00", "2026-10-02 00:00:00", "orphan-tie-b");
    const tieA = orphan("2026-11-01 00:00:00", "2026-10-01 00:00:00", "orphan-tie-a");
    insertJob(scratch, { state: "finished" });

    const read = () => ({
      sweep: (scratch.query(ORPHAN_ROWS_SQL).all(10) as Array<{ id: string }>).map((r) => r.id),
      counts: scratch.query(TENANT_COUNTS_SQL).get(),
    });
    const withIndex = read();
    expect(withIndex.sweep).toEqual([never, tieA, tieB, late]);
    // No row is live, so every slot is an orphan's, one each.
    expect(withIndex.counts).toEqual({
      people: 0,
      pipelines: 0,
      partner: 0,
      other: 4,
      occupied: 4,
    });
    scratch.exec(`DROP INDEX ${INDEX}`);
    expect(read()).toEqual(withIndex);
    scratch.close();
  });
});
