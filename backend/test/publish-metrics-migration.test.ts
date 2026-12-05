/**
 * Migration 0183_publish_metrics.sql (epic #2713, #2717), on a real SQLite database.
 *
 * What is pinned: both tables exist with their columns and keys; a snapshot time may be unknown
 * (NULL `created_at`, NULL `first_seen_at`) and is never filled in by the schema; the availability
 * summary keeps `pct_bytes` NULL when it is unknown and refuses a `complete` that is not 0 or 1;
 * the migration replays harmlessly and changes no row that predates it.
 *
 * bun:sqlite's `exec()` swallows a constraint error behind leading whitespace, so every INSERT
 * here goes through `prepare().run()`.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { freshDb } from "./helpers/d1";

const MIGRATIONS_DIR = join(import.meta.dir, "../src/db/migrations");
const TARGET = "0183_publish_metrics.sql";

function dbBeforeTarget(): Database {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && f < TARGET)
    .sort()) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  return db;
}

function columns(db: Database, table: string) {
  return db
    .query(`SELECT name, type, "notnull" AS nn, pk FROM pragma_table_info('${table}') ORDER BY cid`)
    .all() as { name: string; type: string; nn: number; pk: number }[];
}

describe("migration 0183: the tables", () => {
  test("openneuro_snapshot_times: keyed by (source_id, tag), both times nullable", () => {
    expect(columns(freshDb(), "openneuro_snapshot_times")).toEqual([
      { name: "source_id", type: "TEXT", nn: 1, pk: 1 },
      { name: "tag", type: "TEXT", nn: 1, pk: 2 },
      { name: "created_at", type: "TEXT", nn: 0, pk: 0 },
      { name: "first_seen_at", type: "TEXT", nn: 0, pk: 0 },
    ]);
  });

  test("dataset_availability: keyed by dataset_id, pct_bytes and version nullable", () => {
    expect(columns(freshDb(), "dataset_availability")).toEqual([
      { name: "dataset_id", type: "TEXT", nn: 1, pk: 1 },
      { name: "version", type: "TEXT", nn: 0, pk: 0 },
      { name: "complete", type: "INTEGER", nn: 1, pk: 0 },
      { name: "pct_bytes", type: "REAL", nn: 0, pk: 0 },
      { name: "files_present", type: "INTEGER", nn: 1, pk: 0 },
      { name: "files_declared", type: "INTEGER", nn: 1, pk: 0 },
      { name: "generated_at", type: "TEXT", nn: 1, pk: 0 },
    ]);
  });

  test("openneuro_discovery_scans and openneuro_snapshot_backfill_attempts", () => {
    const db = freshDb();
    expect(columns(db, "openneuro_discovery_scans")).toEqual([
      { name: "scanned_at", type: "TEXT", nn: 1, pk: 1 },
      { name: "in_scope", type: "INTEGER", nn: 1, pk: 0 },
    ]);
    expect(columns(db, "openneuro_snapshot_backfill_attempts")).toEqual([
      { name: "source_id", type: "TEXT", nn: 1, pk: 1 },
      { name: "tag", type: "TEXT", nn: 1, pk: 2 },
      { name: "attempted_at", type: "TEXT", nn: 1, pk: 0 },
    ]);
  });

  test("a summary needs a dataset id: NULL is refused, not stored as a row nobody can join", () => {
    const db = freshDb();
    expect(() =>
      db
        .prepare(
          `INSERT INTO dataset_availability
             (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
           VALUES (NULL, NULL, 0, NULL, 0, 0, '2026-12-03T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow(/NOT NULL/);
  });

  test("none of the four tables exists before the migration", () => {
    const db = dbBeforeTarget();
    const tables = db
      .query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('openneuro_snapshot_times', 'dataset_availability', 'openneuro_discovery_scans', 'openneuro_snapshot_backfill_attempts')",
      )
      .all();
    expect(tables).toEqual([]);
  });
});

describe("migration 0183: what the rows can hold", () => {
  test("an unknown snapshot time stays NULL: the schema invents no default", () => {
    const db = freshDb();
    db.prepare("INSERT INTO openneuro_snapshot_times (source_id, tag) VALUES (?, ?)").run(
      "ds000001",
      "1.0.0",
    );
    expect(
      db.query("SELECT created_at, first_seen_at FROM openneuro_snapshot_times").get(),
    ).toEqual({ created_at: null, first_seen_at: null });
  });

  test("one row per (source_id, tag): a second tag of a dataset is its own row, a repeat is refused", () => {
    const db = freshDb();
    const insert = db.prepare(
      "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at) VALUES (?, ?, ?)",
    );
    insert.run("ds000001", "1.0.0", "2020-05-14T14:56:55.000Z");
    insert.run("ds000001", "1.0.1", "2021-05-14T14:56:55.000Z");
    expect(() => insert.run("ds000001", "1.0.0", "2022-01-01T00:00:00.000Z")).toThrow(/UNIQUE/);
  });

  test("an unknown pct_bytes stays NULL; complete must be 0 or 1", () => {
    const db = freshDb();
    const insert = db.prepare(
      `INSERT INTO dataset_availability
         (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run("on000001", null, 0, null, 0, 0, "2026-12-03T00:00:00.000Z");
    expect(db.query("SELECT pct_bytes FROM dataset_availability").get()).toEqual({
      pct_bytes: null,
    });
    expect(() => insert.run("on000002", "1.0.0", 2, 0.5, 1, 2, "2026-12-03T00:00:00.000Z")).toThrow(
      /CHECK/,
    );
  });

  test("replaying the migration is harmless and keeps the rows", () => {
    const db = freshDb();
    db.prepare("INSERT INTO openneuro_snapshot_times (source_id, tag) VALUES (?, ?)").run(
      "ds000001",
      "1.0.0",
    );
    db.exec(readFileSync(join(MIGRATIONS_DIR, TARGET), "utf-8"));
    expect(db.query("SELECT COUNT(*) AS n FROM openneuro_snapshot_times").get()).toEqual({ n: 1 });
  });

  test("a dataset that predates the migration is untouched by it", () => {
    const db = dbBeforeTarget();
    db.prepare("INSERT INTO datasets (dataset_id, name, owner_user_id) VALUES (?, ?, -1)").run(
      "on000001",
      "on000001",
    );
    const before = db.query("SELECT * FROM datasets").all();
    db.exec(readFileSync(join(MIGRATIONS_DIR, TARGET), "utf-8"));
    expect(db.query("SELECT * FROM datasets").all()).toEqual(before);
  });
});
