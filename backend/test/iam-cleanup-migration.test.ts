/**
 * The `iam_cleanup_pending` migration (#1267), on two engines: bun:sqlite, which every other suite
 * uses, and Miniflare's D1, the implementation `wrangler --local` runs. bun:sqlite is more
 * permissive than the SQLite D1 ships, so a CHECK or an index proven only on the first is not proven.
 *
 * What is pinned: the table's columns and its two CHECKs, that `user_id` is a plain integer with no
 * foreign key (a record outlives whatever happens to the account), the index the listing reads, that
 * the CHECK on `users.status` still allows `revoked` as the only revoked status, that the table the
 * old code wrote to was never created, and that a batch reports the record's id at the record's own
 * position. Also pinned, with the statements the routes run: an account has at most one OPEN record
 * per IAM user (the partial unique index, and the conditional insert that never trips it), resolved
 * records are outside that rule, and `resolved_at` and `resolved_by` are set together or not at all.
 *
 * The file is found by name, not by number: the number is assigned when the epic merges.
 *
 * CI TIER: unit-pure. Offline: both engines are in-process.
 */

import { Database } from "bun:sqlite";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { IAM_CLEANUP_REASONS, IAM_CLEANUP_SOURCES } from "../../shared/contract/iam-cleanup.js";
import { iamCleanupInsert, iamCleanupOpenId } from "../src/routes/admin/iam-cleanup";
import { realD1 } from "./helpers/d1";
import { MIGRATIONS_DIR, applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne } from "./helpers/miniflare-lifecycle";

const INSERT =
  "INSERT INTO iam_cleanup_pending (user_id, iam_username, source, reason, detail) VALUES (?, ?, ?, ?, ?)";

interface Engine {
  name: string;
  /** Run one statement; the error text when the engine refused it, else null. */
  run(sql: string, ...binds: unknown[]): Promise<string | null>;
  all<T>(sql: string, ...binds: unknown[]): Promise<T[]>;
  /** The engine as the Worker sees it, for the statements the routes run. */
  d1: D1Database;
}

const engines: Engine[] = [];
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;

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

beforeAll(() => {
  const db = new Database(":memory:");
  for (const file of migrationFiles()) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  engines.push({
    d1: realD1(db),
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

  engines.push({
    // A getter, so the engine hands out the live instance's binding after a replacement.
    get d1() {
      return d1 as unknown as D1Database;
    },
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

beforeEach(async () => {
  d1 = await kept.current.mf.getD1Database("DB");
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
      const open = await engine().all<{ name: string }>(
        "PRAGMA index_info(idx_iam_cleanup_pending_one_open)",
      );
      expect(open.map((c) => c.name)).toEqual(["user_id", "iam_username"]);
      const list = await engine().all<{ name: string; unique: number; partial: number }>(
        "PRAGMA index_list(iam_cleanup_pending)",
      );
      expect(
        list
          .filter((i) => i.name.startsWith("idx_iam_cleanup_pending"))
          .map((i) => [i.name, i.unique, i.partial])
          .sort(),
      ).toEqual([
        ["idx_iam_cleanup_pending_one_open", 1, 1],
        ["idx_iam_cleanup_pending_open", 0, 0],
      ]);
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
            await engine().run(INSERT, 12, `nemar-user-${source}-${reason}`, source, reason, null),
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

    test("resolved_at and resolved_by are set together or not at all", async () => {
      expect(
        await engine().run(INSERT, 21, "nemar-user-pair", "revoke", "failed", null),
      ).toBeNull();
      const where = "WHERE user_id = 21";
      expect(
        await engine().run(`UPDATE iam_cleanup_pending SET resolved_at = datetime('now') ${where}`),
      ).toContain("CHECK");
      expect(
        await engine().run(`UPDATE iam_cleanup_pending SET resolved_by = 5 ${where}`),
      ).toContain("CHECK");
      expect(
        await engine().run(
          `UPDATE iam_cleanup_pending SET resolved_at = datetime('now'), resolved_by = 5 ${where}`,
        ),
      ).toBeNull();
    });

    test("one open record per account and IAM user; resolved records are outside the rule", async () => {
      expect(await engine().run(INSERT, 22, "nemar-user-one", "revoke", "failed", null)).toBeNull();
      // A second open record for the same pair is refused by the index ...
      expect(await engine().run(INSERT, 22, "nemar-user-one", "delete", "failed", null)).toContain(
        "UNIQUE",
      );
      // ... another IAM user of the same account, or the same name on another account, is not.
      expect(await engine().run(INSERT, 22, "nemar-user-two", "revoke", "failed", null)).toBeNull();
      expect(await engine().run(INSERT, 23, "nemar-user-one", "revoke", "failed", null)).toBeNull();
      // Once resolved (and renamed to the placeholder), a new open record may follow, and any number
      // of resolved records may share the placeholder.
      const close = `UPDATE iam_cleanup_pending SET resolved_at = datetime('now'), resolved_by = 5,
                       iam_username = 'removed' WHERE user_id = 22 AND resolved_at IS NULL`;
      expect(await engine().run(close)).toBeNull();
      expect(await engine().run(INSERT, 22, "nemar-user-one", "revoke", "failed", null)).toBeNull();
      expect(await engine().run(close)).toBeNull();
      const rows = await engine().all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM iam_cleanup_pending WHERE user_id = 22 AND iam_username = 'removed'",
      );
      expect(rows[0]?.n).toBe(3);
    });

    test("the routes' insert writes once however often it runs, and the id is read back", async () => {
      const d1 = engine().d1;
      const outcome = {
        kind: "pending" as const,
        reason: "failed" as const,
        iamUsername: "nemar-user-twice",
        detail: "Failed to delete IAM user: AccessDenied",
        steps: [],
      };
      // Twice in one batch, as two revokes that both passed the route's guards would.
      const results = await d1.batch<{ id: number }>([
        iamCleanupInsert(d1, 24, "revoke", outcome),
        iamCleanupInsert(d1, 24, "delete", { ...outcome, reason: "partial" }),
        iamCleanupOpenId(d1, 24, outcome.iamUsername),
      ]);
      const rows = await engine().all<{ id: number; source: string; reason: string }>(
        "SELECT id, source, reason FROM iam_cleanup_pending WHERE user_id = 24",
      );
      expect(rows.map((r) => [r.source, r.reason])).toEqual([["revoke", "failed"]]);
      expect(results[2]?.results).toEqual([{ id: rows[0]?.id as number }]);
      // And once more on its own: still one.
      await iamCleanupInsert(d1, 24, "revoke", outcome).run();
      expect(
        await engine().all("SELECT id FROM iam_cleanup_pending WHERE user_id = 24"),
      ).toHaveLength(1);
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
