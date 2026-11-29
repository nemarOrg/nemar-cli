/**
 * Migration 0169_dataset_quality_records.sql (ADR 0146 decisions 11 and 12, epic #2524 phase 1a.2), on two
 * engines: bun:sqlite and Miniflare's D1. bun:sqlite is more permissive than the SQLite D1 ships, so a CHECK
 * proven only on the first is not proven.
 *
 * What is pinned: every CHECK refuses its violating row by name and accepts its valid one; the record key
 * is (dataset, version, namespace, checker version, input digest), so the same input adds no second row
 * and a new digest (the reader's facts arriving later) or a new checker version adds one; the insert the
 * result route runs is a no-op on a duplicate; the read index is there; no column is named for a person;
 * no foreign key; every GLOB is within D1's 50 characters.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INSERT_QUALITY_RECORD_SQL } from "../src/services/quality-records";
import { type Engine, startEngines } from "./helpers/compute-engines";
import { MIGRATIONS_DIR } from "./helpers/miniflare-d1";

const FILE = "0169_dataset_quality_records.sql";
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), "utf-8");

type Row = Record<string, unknown>;

let seq = 3000;
const next = () => ++seq;

const ENGINES: Engine[] = [];
let dispose: () => Promise<void>;

beforeAll(async () => {
  const started = await startEngines();
  ENGINES.push(...started.engines);
  dispose = started.dispose;
}, 60_000);

afterAll(async () => {
  await dispose?.();
}, 30_000);

function onEveryEngine(name: string, body: (e: Engine) => Promise<void>) {
  test(name, async () => {
    expect(ENGINES).toHaveLength(2);
    for (const e of ENGINES) {
      try {
        await body(e);
      } catch (err) {
        throw new Error(`${e.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });
}

async function insert(e: Engine, row: Row): Promise<string | null> {
  const cols = Object.keys(row);
  return e.run(
    `INSERT INTO dataset_quality_records (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    ...cols.map((c) => row[c]),
  );
}

const NAMED = (name: string) => new RegExp(`CHECK constraint failed: ${name}\\b`);
const UNIQUE = /UNIQUE constraint failed/;

/** A valid row, in the reserved fixture band (a local test database only). */
const record = (over: Row = {}): Row => ({
  dataset_id: `nm0999${String(next() % 90).padStart(2, "0")}`,
  dataset_version: "1.0.0",
  namespace: "metadataQuality",
  checker_name: "nemar-metadata",
  checker_version: "1.0.0",
  source_commit: "a".repeat(40),
  tool_commit: "b".repeat(40),
  input_sha256: next().toString(16).padStart(64, "0"),
  document: '{"level":"dataset"}',
  facts: '{"recordings":{"total":0,"by_datatype":{}}}',
  computed_at: "2026-12-01T00:00:00Z",
  ...over,
});

describe("the file", () => {
  test("no GLOB pattern is longer than D1 takes (50 characters)", () => {
    const patterns = [...SQL.matchAll(/GLOB\s+'([^']*)'/g)].map((m) => m[1] as string);
    expect(patterns.length).toBeGreaterThan(5);
    for (const p of patterns) expect([p, p.length <= 50]).toEqual([p, true]);
  });

  test("no foreign key, nothing cascades, no person column", () => {
    expect(SQL).not.toMatch(/REFERENCES/i);
    expect(SQL).not.toMatch(/ON DELETE/i);
    expect(SQL).not.toMatch(/\b(user_id|username|email|owner)\b\s+(TEXT|INTEGER)/i);
  });

  test("it creates one table and its index, and alters nothing else", () => {
    const statements = SQL.replace(/--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    expect(statements.map((s) => s.split("(")[0]?.replace(/\s+/g, " ").trim())).toEqual([
      "CREATE TABLE dataset_quality_records",
      "CREATE INDEX dataset_quality_records_read ON dataset_quality_records",
    ]);
  });
});

describe("dataset_quality_records", () => {
  onEveryEngine("a valid row has a store time, and facts may be null", async (e) => {
    const row = record();
    expect(await insert(e, row)).toBeNull();
    const [got] = await e.all<Row>(
      "SELECT * FROM dataset_quality_records WHERE input_sha256 = ?",
      row.input_sha256,
    );
    expect(typeof got?.stored_at).toBe("string");
    expect(got).toMatchObject({ dataset_id: row.dataset_id, namespace: "metadataQuality" });
    expect(await insert(e, record({ facts: null }))).toBeNull();
  });

  onEveryEngine("each CHECK refuses its bad value by name", async (e) => {
    const cases: [string, Row][] = [
      ["dataset_quality_records_dataset", { dataset_id: "NM000001" }],
      ["dataset_quality_records_dataset", { dataset_id: "nm00001" }],
      ["dataset_quality_records_dataset", { dataset_id: "nm00000a" }],
      ["dataset_quality_records_version", { dataset_version: "v1.0.0" }],
      ["dataset_quality_records_version", { dataset_version: "1.0" }],
      ["dataset_quality_records_namespace", { namespace: "dataQuality" }],
      ["dataset_quality_records_checker", { checker_name: "Nemar_Metadata" }],
      ["dataset_quality_records_checker", { checker_name: "" }],
      ["dataset_quality_records_checker_version", { checker_version: "1.0.0-b1" }],
      ["dataset_quality_records_commit", { source_commit: "A".repeat(40) }],
      ["dataset_quality_records_commit", { source_commit: "a".repeat(39) }],
      ["dataset_quality_records_tool", { tool_commit: "g".repeat(40) }],
      ["dataset_quality_records_input", { input_sha256: "a".repeat(63) }],
      ["dataset_quality_records_input", { input_sha256: "A".repeat(64) }],
      ["dataset_quality_records_document", { document: "[]" }],
      ["dataset_quality_records_document", { document: "{" }],
      ["dataset_quality_records_document", { document: `{${"x".repeat(65535)}}` }],
      ["dataset_quality_records_facts", { facts: "[]" }],
      ["dataset_quality_records_facts", { facts: `{${"x".repeat(16383)}}` }],
      ["dataset_quality_records_computed", { computed_at: "2026-12-01 00:00:00" }],
      ["dataset_quality_records_computed", { computed_at: "yesterday" }],
    ];
    for (const [name, over] of cases) {
      expect(await insert(e, record(over)), name).toMatch(NAMED(name));
    }
    // The longest document and facts the columns take, and a fractional computed time.
    expect(await insert(e, record({ document: `{${"x".repeat(65534)}}` }))).toBeNull();
    expect(await insert(e, record({ facts: `{${"x".repeat(16382)}}` }))).toBeNull();
    expect(await insert(e, record({ computed_at: "2026-12-01T00:00:00.123456789Z" }))).toBeNull();
  });

  onEveryEngine(
    "the key is dataset, version, namespace, checker version and input digest",
    async (e) => {
      const row = record();
      expect(await insert(e, row)).toBeNull();
      // The same input again: refused by the key.
      expect(await insert(e, { ...row, tool_commit: "c".repeat(40) })).toMatch(UNIQUE);
      // A new input (the reader's facts arrived), a new checker version, another version or namespace: kept.
      expect(await insert(e, { ...row, input_sha256: "f".repeat(64) })).toBeNull();
      expect(await insert(e, { ...row, checker_version: "1.1.0" })).toBeNull();
      expect(await insert(e, { ...row, dataset_version: "1.0.1" })).toBeNull();
      expect(await insert(e, { ...row, namespace: "conformance" })).toBeNull();
    },
  );

  onEveryEngine("the route's insert is a no-op on a duplicate", async (e) => {
    const row = record();
    const binds = [
      row.dataset_id,
      row.dataset_version,
      row.namespace,
      row.checker_name,
      row.checker_version,
      row.source_commit,
      row.tool_commit,
      row.input_sha256,
      row.document,
      row.facts,
      row.computed_at,
    ];
    const first = await e.d1
      .prepare(INSERT_QUALITY_RECORD_SQL)
      .bind(...binds)
      .run();
    const second = await e.d1
      .prepare(INSERT_QUALITY_RECORD_SQL)
      .bind(...binds)
      .run();
    expect([first.meta.changes, second.meta.changes]).toEqual([1, 0]);
  });

  onEveryEngine("the read index is there", async (e) => {
    const rows = await e.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'dataset_quality_records'",
    );
    expect(rows.map((r) => r.name)).toContain("dataset_quality_records_read");
  });
});
