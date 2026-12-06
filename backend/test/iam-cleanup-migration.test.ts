/**
 * The `iam_cleanup_pending` migration (#1267), on two engines: bun:sqlite, which every other suite
 * uses, and Miniflare's D1, the implementation `wrangler --local` runs. bun:sqlite is more
 * permissive than the SQLite D1 ships, so a CHECK or an index proven only on the first is not proven.
 *
 * What is pinned: the table's columns and its two CHECKs, that `user_id` is a plain integer with no
 * foreign key (a record outlives whatever happens to the account), the index the listing reads, that
 * the CHECK on `users.status` still allows `revoked` as the only revoked status, that the table the
 * old code wrote to was never created, and that a batch reports the record's id at the record's own
 * position, which is how the revoke route learns it.
 *
 * The file is found by name, not by number: the number is assigned when the epic merges.
 *
 * CI TIER: unit-pure. Offline: both engines are in-process.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { IAM_CLEANUP_REASONS, IAM_CLEANUP_SOURCES } from "../../shared/contract/iam-cleanup.js";
import { MIGRATIONS_DIR, applyMigrations, migrationFiles } from "./helpers/miniflare-d1";

const INSERT =
  "INSERT INTO iam_cleanup_pending (user_id, iam_username, source, reason, detail) VALUES (?, ?, ?, ?, ?)";

interface Engine {
  name: string;
  /** Run one statement; the error text when the engine refused it, else null. */
  run(sql: string, ...binds: unknown[]): Promise<string | null>;
  all<T>(sql: string, ...binds: unknown[]): Promise<T[]>;
}

const engines: Engine[] = [];
let mf: Miniflare;
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
  const db = new Database(":memory:");
  for (const file of migrationFiles()) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  engines.push({
    name: "bun:sqlite",
    async run(sql, ...binds) {
      try {
        db.prepare(sql).run(...(binds as never[]));
        return null;
      } catch (err) {
        return String(err);
      }
    },
    async all<T>(sql: string, ...binds: unknown[]) {
      return db.prepare(sql).all(...(binds as never[])) as T[];
    },
  });

  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response(null, { status: 204 }); } };",
    compatibilityDate: "2024-12-01",
    d1Databases: ["DB"],
  });
  d1 = await mf.getD1Database("DB");
  await applyMigrations(d1, migrationFiles());
  engines.push({
    name: "Miniflare D1",
    async run(sql, ...binds) {
      try {
        await d1
          .prepare(sql)
          .bind(...binds)
          .run();
        return null;
      } catch (err) {
        return String(err);
      }
    },
    async all<T>(sql: string, ...binds: unknown[]) {
      const res = await d1
        .prepare(sql)
        .bind(...binds)
        .all<T>();
      return res.results;
    },
  });
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

test("exactly one migration creates the table", () => {
  const files = migrationFiles().filter((f) => f.endsWith("_iam_cleanup_pending.sql"));
  expect(files).toHaveLength(1);
});

for (const index of [0, 1]) {
  const engine = (): Engine => {
    const e = engines[index];
    if (!e) throw new Error("engine not set up");
    return e;
  };
  describe(index === 0 ? "bun:sqlite" : "Miniflare D1", () => {
    test("the columns are the declared ones", async () => {
      const columns = await engine().all<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>("PRAGMA table_info(iam_cleanup_pending)");
      expect(columns.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
        ["id", "INTEGER", 0, 1],
        ["user_id", "INTEGER", 1, 0],
        ["iam_username", "TEXT", 1, 0],
        ["source", "TEXT", 1, 0],
        ["reason", "TEXT", 1, 0],
        ["detail", "TEXT", 0, 0],
        ["created_at", "TEXT", 1, 0],
        ["resolved_at", "TEXT", 0, 0],
        ["resolved_by", "INTEGER", 0, 0],
      ]);
    });

    test("no foreign key: a record needs no account row, and survives one", async () => {
      expect(await engine().all("PRAGMA foreign_key_list(iam_cleanup_pending)")).toEqual([]);
      // An id no account has.
      expect(
        await engine().run(INSERT, 987654321, "nemar-user-gone", "delete", "failed", null),
      ).toBeNull();
    });

    test("the listing's index is on (resolved_at, created_at)", async () => {
      const cols = await engine().all<{ name: string }>(
        "PRAGMA index_info(idx_iam_cleanup_pending_open)",
      );
      expect(cols.map((c) => c.name)).toEqual(["resolved_at", "created_at"]);
    });

    test("a new record is open, stamped in SQLite's own time format", async () => {
      expect(
        await engine().run(INSERT, 11, "nemar-user-open", "revoke", "partial", "x"),
      ).toBeNull();
      const rows = await engine().all<{
        created_at: string;
        resolved_at: string | null;
        resolved_by: number | null;
      }>("SELECT created_at, resolved_at, resolved_by FROM iam_cleanup_pending WHERE user_id = 11");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(rows[0]?.resolved_at).toBeNull();
      expect(rows[0]?.resolved_by).toBeNull();
    });

    test("every declared source and reason is accepted, and nothing else", async () => {
      for (const source of IAM_CLEANUP_SOURCES) {
        for (const reason of IAM_CLEANUP_REASONS) {
          expect(
            await engine().run(INSERT, 12, "nemar-user-vocab", source, reason, null),
          ).toBeNull();
        }
      }
      expect(await engine().run(INSERT, 12, "nemar-user-vocab", "sweep", "failed", null)).toContain(
        "CHECK",
      );
      expect(
        await engine().run(INSERT, 12, "nemar-user-vocab", "revoke", "pending", null),
      ).toContain("CHECK");
      expect(await engine().run(INSERT, 12, null, "revoke", "failed", null)).toContain("NOT NULL");
    });

    test("users.status still allows one revoked status only", async () => {
      const seed = (status: string, email: string) =>
        engine().run(
          "INSERT INTO users (email, status, signup_source, email_verified) VALUES (?, ?, 'web', 1)",
          email,
          status,
        );
      expect(await seed("revoked", "status-ok@nemar.test")).toBeNull();
      expect(
        await seed(["revoked", "iam", "pending"].join("_"), "status-bad@nemar.test"),
      ).toContain("CHECK");
    });

    test("the table the old code wrote its failures to was never created", async () => {
      const name = ["iam", "revocation", "failures"].join("_");
      expect(
        await engine().all(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
          name,
        ),
      ).toEqual([]);
    });
  });
}

test("on D1, a batch reports the record's id at the record's own position", async () => {
  const results = await d1.batch([
    d1.prepare("UPDATE users SET updated_at = updated_at WHERE id = -424242"),
    d1.prepare(INSERT).bind(13, "nemar-user-batch", "revoke", "failed", null),
    d1.prepare("UPDATE users SET updated_at = updated_at WHERE id = -424242"),
  ]);
  const row = await d1
    .prepare("SELECT id FROM iam_cleanup_pending WHERE iam_username = 'nemar-user-batch'")
    .first<{ id: number }>();
  expect(row?.id).toBeGreaterThan(0);
  expect(results[1]?.meta.last_row_id).toBe(row?.id as number);
});
