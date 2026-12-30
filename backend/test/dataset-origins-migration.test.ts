/**
 * Migration 0216 fills the source of the public datasets that had none (#3339, ADR 0199).
 *
 * Real records: `fixtures/dataset-origins/public-catalog-2026-12-30.tsv` is the public catalog as
 * `GET /datasets` answered it on 2026-12-30, with the origin each depositor declared at upload (public
 * on `GET /datasets/:id`). Real engine: bun:sqlite with every earlier migration applied, then the
 * target file itself.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { migrationRows, plan } from "../../scripts/dataset-origins-check";
import { datasetSourceSchema } from "../../shared/contract/dataset.js";
import { originOfDeposit, originOfText } from "../../shared/dataset-origin.js";

const MIGRATIONS_DIR = join(import.meta.dir, "../src/db/migrations");
const TARGET = "0216_dataset_origins.sql";

type Recorded = {
  dataset_id: string;
  source: string | null;
  source_id: string | null;
  deposit_type: string | null;
  declared: string | null;
};
const catalog: Recorded[] = readFileSync(
  join(import.meta.dir, "fixtures/dataset-origins/public-catalog-2026-12-30.tsv"),
  "utf-8",
)
  .trimEnd()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [dataset_id, source, source_id, deposit_type, declared] = line
      .split("\t")
      .map((cell) => cell || null);
    return { dataset_id, source, source_id, deposit_type, declared } as Recorded;
  });
const rows = migrationRows();
const byId = new Map(rows.map((r) => [r[0], r]));

function dbBeforeTarget(): Database {
  const d = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && f < TARGET)
    .sort()) {
    d.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  const insert = d.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility,
                           first_published_at, updated_at)
     VALUES (?, ?, 1, ?, ?, 'public', '2026-12-01 00:00:00', '2026-12-01 00:00:00')`,
  );
  d.transaction(() => {
    for (const r of catalog) insert.run(r.dataset_id, r.dataset_id, r.source, r.source_id);
  })();
  return d;
}
const applyTarget = (d: Database) => d.exec(readFileSync(join(MIGRATIONS_DIR, TARGET), "utf-8"));
type Row = Record<string, unknown> & {
  dataset_id: string;
  source: string | null;
  source_id: string | null;
};
const stored = (d: Database) =>
  d.query<Row, []>("SELECT * FROM datasets ORDER BY dataset_id").all();

/** Declared at upload as a copy, or as a project page: filled with the archive that held the data first. */
const DECLARED_A_COPY: Record<string, string> = {
  nm000377: "dryad",
  nm000438: "pennsieve",
  nm001230: "other",
  nm001286: "synapse",
  nm001360: "dryad",
  nm001361: "other",
  nm001449: "synapse",
  nm001608: "other",
  nm001748: "dryad",
  nm001964: "other",
};

describe("the rows", () => {
  test("name each public dataset without a source, once, and no other", () => {
    const empty = catalog.filter((r) => r.source === null).map((r) => r.dataset_id);
    expect(empty).toHaveLength(977);
    expect(rows.map((r) => r[0]).sort()).toEqual(empty.sort());
  });

  test("hold declared sources only, and never the one that means a mirror", () => {
    for (const [id, source] of rows) {
      expect(datasetSourceSchema.safeParse(source).success, id).toBe(true);
      expect(source, id).not.toBe("openneuro");
      expect(source, id).not.toBe("unknown");
    }
  });

  test("say what the rule of new uploads says of the same address", () => {
    const differ = rows
      .filter(([, , address]) => address !== null)
      .map(([id, source, address]) => ({ id, source, rule: originOfText(address as string) }))
      .filter(({ source, rule }) => rule?.source !== source);
    expect(differ).toEqual([]);
  });

  test("have an address, except NEMAR's own and the one whose folder was not found", () => {
    const without = rows.filter(([, , address]) => address === null);
    expect(without.map((r) => r[0]).sort()).toEqual(
      ["nm000128", ...rows.filter((r) => r[1] === "nemar").map((r) => r[0])].sort(),
    );
  });

  test("keep the archive a depositor declared, except where that was a copy", () => {
    const declared = catalog.filter((r) => r.source === null && r.declared !== null);
    const read = declared
      .map((r) => ({
        id: r.dataset_id,
        written: byId.get(r.dataset_id)?.[1],
        rule: originOfDeposit(
          JSON.stringify({ deposit_type: r.deposit_type, upstream_source: r.declared }),
        ).source,
      }))
      .filter((r) => r.rule !== "unknown" && r.rule !== "nemar");
    expect(read.length).toBeGreaterThan(500);
    const differ = read.filter((r) => r.written !== r.rule).map((r) => [r.id, r.written]);
    expect(Object.fromEntries(differ)).toEqual(DECLARED_A_COPY);
  });
});

describe("applied to the recorded catalog", () => {
  test("every dataset gets a source, only the two columns change, and mirrors stay", () => {
    const d = dbBeforeTarget();
    const before = stored(d);
    applyTarget(d);
    const after = stored(d);
    expect(after.filter((r) => r.source === null)).toEqual([]);
    expect(after).toEqual(
      before.map((r) => {
        const row = byId.get(r.dataset_id);
        return row ? { ...r, source: row[1], source_id: row[2] } : r;
      }),
    );
    expect(after.filter((r) => r.source === "openneuro")).toHaveLength(623);
    d.close();
  });

  test("a second run changes nothing", () => {
    const d = dbBeforeTarget();
    applyTarget(d);
    const once = stored(d);
    applyTarget(d);
    expect(stored(d)).toEqual(once);
    d.close();
  });

  test("a source already set stays, and an id this database does not hold is not created", () => {
    const d = dbBeforeTarget();
    d.run("UPDATE datasets SET source = 'gin', source_id = NULL WHERE dataset_id = 'nm000108'");
    d.run("DELETE FROM datasets WHERE dataset_id = 'nm000109'");
    applyTarget(d);
    const after = stored(d);
    expect(after).toHaveLength(catalog.length - 1);
    expect(after.find((r) => r.dataset_id === "nm000108")).toMatchObject({
      source: "gin",
      source_id: null,
    });
    d.close();
  });
});

test("the dry run sorts the catalog by what the migration does", () => {
  const changed = catalog
    .filter((r) => r.dataset_id !== "nm000109")
    .map((r) => (r.dataset_id === "nm000108" ? { ...r, source: "gin" } : r));
  const later = { dataset_id: "nm009999", source: null, source_id: null };
  const { write, kept, left, absent } = plan([...changed, later], rows);
  expect(write).toHaveLength(975);
  expect(kept.map((r) => r.dataset_id)).toEqual(["nm000108"]);
  expect(left).toEqual([later]);
  expect(absent.map((r) => r[0])).toEqual(["nm000109"]);
});
