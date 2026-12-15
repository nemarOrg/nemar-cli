// CI TIER: unit-pure
// Compare persisted copies with an independent migration run in local workerd.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  type MiniflareD1,
  applyMigrations,
  d1DatabaseFileName,
  d1PoolForFile,
  d1TemplateBuildCount,
  migrationFiles,
} from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne, startMiniflare } from "./helpers/miniflare-lifecycle";

let buildsBeforePools: number;
beforeAll(() => {
  buildsBeforePools = d1TemplateBuildCount();
});
const pool = d1PoolForFile(2);
const secondPool = d1PoolForFile(1);

const referenceDirs: string[] = [];
const reference = keepMiniflareForFile({
  start: () => {
    const d1Persist = mkdtempSync(join(tmpdir(), "nemar-d1-reference-"));
    referenceDirs.push(d1Persist);
    return startMiniflare(
      () =>
        new Miniflare({
          modules: true,
          script: "export default { fetch() { return new Response(null, { status: 204 }); } };",
          compatibilityDate: "2024-12-01",
          d1Databases: ["DB"],
          d1Persist,
        }),
      async (mf) => {
        const d1 = await mf.getD1Database("DB");
        await applyMigrations(d1, migrationFiles());
        return { d1, d1Persist };
      },
    );
  },
  probe: ({ d1 }) => selectOne(d1),
});
afterAll(() => {
  for (const dir of referenceDirs) rmSync(dir, { recursive: true, force: true });
});

async function tableNames(d1: MiniflareD1): Promise<string[]> {
  const { results } = await d1
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all<{ name: string }>();
  return results.map(({ name }) => name);
}

async function seededRows(d1: MiniflareD1): Promise<unknown[][]> {
  const queries = [
    "SELECT id, username FROM users ORDER BY id",
    "SELECT prefix, next_number FROM id_sequence ORDER BY prefix",
    "SELECT holder_kind, holder_ref, pool FROM compute_pools ORDER BY id",
    "SELECT tag, restricted, strategy FROM mail_queues ORDER BY tag",
    "SELECT id FROM upstream_repull_scheduler",
    "SELECT id FROM mesh_sync_state",
  ];
  return (await d1.batch(queries.map((query) => d1.prepare(query)))).map(({ results }) => results);
}

test("pool databases have the migrated schema and rows, and writes stay in their copy", async () => {
  const first = await pool.next();
  const second = await pool.next();
  const other = await secondPool.next();
  const tables = await tableNames(reference.current.d1);
  const rows = await seededRows(reference.current.d1);
  for (const copy of [first, second, other]) {
    expect(await tableNames(copy)).toEqual(tables);
    expect(await seededRows(copy)).toEqual(rows);
  }

  await first.prepare("INSERT INTO id_sequence (prefix, next_number) VALUES ('test', 1)").run();
  const inserted = (db: MiniflareD1) =>
    db.prepare("SELECT next_number FROM id_sequence WHERE prefix = 'test'").first("next_number");
  expect(await inserted(first)).toBe(1);
  expect(await inserted(second)).toBeNull();
  expect(await inserted(other)).toBeNull();
});

test("two pool starts share one migrated template and derive Miniflare's actual file name", () => {
  const entries = readdirSync(join(reference.current.d1Persist, "miniflare-D1DatabaseObject"));
  expect(entries).toContain(d1DatabaseFileName("DB"));
  expect(d1TemplateBuildCount()).toBe(1);
  expect(d1TemplateBuildCount() - buildsBeforePools).toBe(buildsBeforePools === 0 ? 1 : 0);
});
