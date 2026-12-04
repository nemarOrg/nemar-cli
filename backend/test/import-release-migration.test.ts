/**
 * Migration 0177 (ADR 0156, #2714): finalize's data check and the import attempt's start, on
 * `import_jobs`.
 *
 * Runs against a real in-memory SQLite database via bun:sqlite (no mocks), applying every
 * migration in order so the schema matches production, then asserting:
 *
 *   1. the four columns exist, nullable, with no default;
 *   2. a row written before them (no attempt stamp) reads them back NULL, which is what keeps an
 *      older job's manual approval (`importDataUnverified` answers false for it);
 *   3. the approval's data gate reads them: a stamped attempt without a check is unverified, one
 *      with a check is not, and a non-mirror id is never asked.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { importDataUnverified } from "../src/services/import-release";
import { realD1 } from "./helpers/d1";

const MIGRATIONS_DIR = join(import.meta.dir, "../src/db/migrations");

function migrations(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

function freshDb(upTo?: string): Database {
  const db = new Database(":memory:");
  for (const file of migrations()) {
    if (upTo !== undefined && file >= upTo) break;
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  return db;
}

interface Column {
  name: string;
  notnull: number;
  dflt_value: string | null;
}

const NEW = [
  "data_verified_at",
  "data_verified_commit",
  "data_verified_keys",
  "attempt_started_at",
];

describe("migration 0177: import_jobs data check and attempt start", () => {
  test("adds four nullable columns with no default", () => {
    const db = freshDb();
    const cols = db.prepare("PRAGMA table_info(import_jobs)").all() as Column[];
    for (const name of NEW) {
      const col = cols.find((c) => c.name === name);
      expect(col, name).toBeDefined();
      expect(col?.notnull).toBe(0);
      expect(col?.dflt_value).toBeNull();
    }
    db.close();
  });

  test("adds the release tick's rotation marker to publication_requests, nullable", () => {
    const db = freshDb();
    const col = (db.prepare("PRAGMA table_info(publication_requests)").all() as Column[]).find(
      (c) => c.name === "auto_release_tried_at",
    );
    expect(col).toBeDefined();
    expect(col?.notnull).toBe(0);
    expect(col?.dflt_value).toBeNull();
    db.close();
  });

  test("the columns do not exist before it, and a row from then reads them back NULL", () => {
    const file = migrations().find((f) => f.startsWith("0177_"));
    expect(file).toBe("0177_import_jobs_data_verified.sql");
    const db = freshDb(file);
    const before = (db.prepare("PRAGMA table_info(import_jobs)").all() as Column[]).map(
      (c) => c.name,
    );
    for (const name of NEW) expect(before).not.toContain(name);
    db.run(
      "INSERT INTO import_jobs (dataset_id, source, source_id, stage, status) VALUES ('on000001', 'openneuro', 'ds000001', 'finalize', 'complete')",
    );
    db.exec(readFileSync(join(MIGRATIONS_DIR, file as string), "utf-8"));
    const row = db
      .prepare(`SELECT ${NEW.join(", ")} FROM import_jobs WHERE dataset_id = 'on000001'`)
      .get() as Record<string, unknown>;
    for (const name of NEW) expect(row[name]).toBeNull();
    db.close();
  });

  test("the approval's data gate reads them", async () => {
    const db = freshDb();
    const d1 = realD1(db);
    const job = (id: string, attempt: string | null, commit: string | null) =>
      db.run(
        `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, attempt_started_at,
                                  data_verified_commit)
         VALUES (?, 'openneuro', ?, 'finalize', 'complete', ?, ?)`,
        [id, `ds${id.slice(2)}`, attempt, commit],
      );
    job("on000010", null, null); // an attempt from before the migration
    job("on000011", "2026-12-04 00:00:00", null); // after it, never checked
    job("on000012", "2026-12-04 00:00:00", "a".repeat(40)); // after it, checked
    expect(await importDataUnverified(d1, "on000010")).toBe(false);
    expect(await importDataUnverified(d1, "on000011")).toBe(true);
    expect(await importDataUnverified(d1, "on000012")).toBe(false);
    // No import job: not an import. A non-mirror id: never asked.
    expect(await importDataUnverified(d1, "on000013")).toBe(false);
    expect(await importDataUnverified(d1, "nm000011")).toBe(false);
    db.close();
  });
});
