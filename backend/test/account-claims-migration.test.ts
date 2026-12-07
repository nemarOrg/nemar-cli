/**
 * The `account_claims` migration (#2691; the ADR "An existing account is recovered by proving the
 * iD it lists"), on two engines: bun:sqlite, which every other suite uses, and Miniflare's D1, the
 * implementation `wrangler --local` runs, where foreign keys are enforced. bun:sqlite is more
 * permissive than the SQLite D1 ships, so a statement proven only on the first is not proven.
 *
 * What is pinned: exactly one migration creates the table and `users` keeps its columns; the
 * table's columns and the index the per-account limits read; on D1 a claim belongs to an existing
 * account and goes with it on a hard delete. And, with the statements the routes run (imported,
 * never copied): the issue statement writes `expires_at` in SQLite's format ten minutes out and
 * keeps to 1 a minute and 5 an hour per account; the candidate read, with its JSON reads of the
 * attestation audit row, runs on both engines and reads a non-JSON `details` as no attestation; the
 * guard of the consume refuses a changed address or iD and accepts the same address in another case.
 *
 * The file is found by name, not by number: the number is assigned at the epic's gate.
 *
 * CI TIER: unit-pure. Offline: both engines are in-process.
 */

import { Database } from "bun:sqlite";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  ACCOUNT_CLAIM_MAX_ATTEMPTS,
  ACCOUNT_CLAIM_PER_HOUR,
  ACCOUNT_CLAIM_PER_MINUTE,
} from "../../shared/contract/account-claim.js";
import {
  ACCOUNT_CLAIMS_PURGE_SQL,
  CLAIM_CANDIDATES_SQL,
  CLAIM_CONSUME_SQL,
  CLAIM_ISSUE_SQL,
} from "../src/services/account-claim";
import { MIGRATIONS_DIR, applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, selectOne } from "./helpers/miniflare-lifecycle";

const ORCID = "synthetic-orcid-a";
const OTHER_ORCID = "synthetic-orcid-b";

interface Engine {
  name: string;
  /** Run one statement; the error text when the engine refused it, else null. */
  run(sql: string, ...binds: unknown[]): Promise<string | null>;
  /** Run one statement; the rows it changed. */
  changes(sql: string, ...binds: unknown[]): Promise<number>;
  all<T>(sql: string, ...binds: unknown[]): Promise<T[]>;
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
    name: "bun:sqlite",
    async run(sql, ...binds) {
      try {
        db.prepare(sql).run(...(binds as never[]));
        return null;
      } catch (err) {
        return String(err);
      }
    },
    async changes(sql, ...binds) {
      return db.prepare(sql).run(...(binds as never[])).changes;
    },
    async all<T>(sql: string, ...binds: unknown[]) {
      return db.prepare(sql).all(...(binds as never[])) as T[];
    },
  });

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
    async changes(sql, ...binds) {
      const res = await d1
        .prepare(sql)
        .bind(...binds)
        .run();
      return res.meta.changes;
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

test("exactly one migration creates the table, and it does not alter users", () => {
  const files = migrationFiles().filter((f) => f.endsWith("_account_claims.sql"));
  expect(files).toHaveLength(1);
  const sql = readFileSync(join(MIGRATIONS_DIR, files[0] as string), "utf-8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  expect(sql).not.toMatch(/ALTER\s+TABLE\s+users/i);
  expect(sql).not.toMatch(/DROP\s+TABLE/i);
});

let seq = 0;

for (const index of [0, 1]) {
  const engine = (): Engine => {
    const e = engines[index];
    if (!e) throw new Error("engine not set up");
    return e;
  };

  /** A person account; returns its id. */
  async function seedUser(email: string, orcid: string | null = ORCID): Promise<number> {
    seq += 1;
    expect(
      await engine().run(
        "INSERT INTO users (email, status, signup_source, email_verified, orcid) VALUES (?, 'approved', 'cli', 1, ?)",
        email,
        orcid,
      ),
    ).toBeNull();
    const rows = await engine().all<{ id: number }>("SELECT id FROM users WHERE email = ?", email);
    return rows[0]?.id as number;
  }

  /** The production issue statement, as `issueClaimCode` binds it. */
  const issue = (userId: number, email: string, orcid = ORCID) =>
    engine().changes(
      CLAIM_ISSUE_SQL,
      userId,
      orcid,
      email,
      "f".repeat(64),
      userId,
      ACCOUNT_CLAIM_PER_MINUTE,
      userId,
      ACCOUNT_CLAIM_PER_HOUR,
    );

  describe(index === 0 ? "bun:sqlite" : "Miniflare D1", () => {
    test("the columns are the declared ones", async () => {
      const columns = await engine().all<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
        dflt_value: string | null;
      }>("PRAGMA table_info(account_claims)");
      expect(columns.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
        ["id", "INTEGER", 0, 1],
        ["user_id", "INTEGER", 1, 0],
        ["orcid", "TEXT", 1, 0],
        ["email", "TEXT", 1, 0],
        ["code_hash", "TEXT", 1, 0],
        ["attempts", "INTEGER", 1, 0],
        ["created_at", "TEXT", 1, 0],
        ["expires_at", "TEXT", 1, 0],
        ["used_at", "TEXT", 0, 0],
      ]);
    });

    test("user_id references users(id) and cascades on a hard delete", async () => {
      const fks = await engine().all<{
        table: string;
        from: string;
        to: string;
        on_delete: string;
      }>("PRAGMA foreign_key_list(account_claims)");
      expect(fks.map((f) => [f.table, f.from, f.to, f.on_delete])).toEqual([
        ["users", "user_id", "id", "CASCADE"],
      ]);
    });

    test("the limits' index is on (user_id, created_at)", async () => {
      const cols = await engine().all<{ name: string }>(
        "PRAGMA index_info(idx_account_claims_user_created)",
      );
      expect(cols.map((c) => c.name)).toEqual(["user_id", "created_at"]);
    });

    test("the issue statement writes SQLite's format, ten minutes out, and keeps to the limits", async () => {
      const email = `claims-issue-${index}-${seq}@nemar.test`;
      const id = await seedUser(email, null);
      expect(await issue(id, email)).toBe(1);
      const [row] = await engine().all<{ created_at: string; expires_at: string; ttl: number }>(
        `SELECT created_at, expires_at,
                CAST(round((julianday(expires_at) - julianday(created_at)) * 1440) AS INTEGER) AS ttl
           FROM account_claims WHERE user_id = ?`,
        id,
      );
      expect(row?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(row?.expires_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(row?.ttl).toBe(10);
      // A second within the minute writes nothing.
      expect(await issue(id, email)).toBe(0);
      // Four more, each two minutes apart, and then the hour is full.
      const age =
        "UPDATE account_claims SET created_at = datetime(created_at, '-2 minutes') WHERE user_id = ?";
      for (let i = 0; i < 4; i++) {
        await engine().run(age, id);
        expect(await issue(id, email)).toBe(1);
      }
      await engine().run(age, id);
      expect(await issue(id, email)).toBe(0);
      const [n] = await engine().all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM account_claims WHERE user_id = ?",
        id,
      );
      expect(n?.n).toBe(5);
    });

    test("the purge removes one account's claims and no other's", async () => {
      const a = `claims-purge-a-${index}-${seq}@nemar.test`;
      const b = `claims-purge-b-${index}-${seq}@nemar.test`;
      const idA = await seedUser(a, null);
      const idB = await seedUser(b, null);
      expect(await issue(idA, a)).toBe(1);
      expect(await issue(idB, b)).toBe(1);
      expect(await engine().changes(ACCOUNT_CLAIMS_PURGE_SQL, idA)).toBe(1);
      const left = await engine().all<{ user_id: number }>(
        "SELECT user_id FROM account_claims WHERE user_id IN (?, ?)",
        idA,
        idB,
      );
      expect(left).toEqual([{ user_id: idB }]);
    });

    test("the guard refuses a changed address or iD, and accepts the address in another case", async () => {
      const email = `claims-guard-${index}-${seq}@nemar.test`;
      const id = await seedUser(email, ORCID);
      expect(await issue(id, email)).toBe(1);
      const [claim] = await engine().all<{ id: number }>(
        "SELECT id FROM account_claims WHERE user_id = ?",
        id,
      );
      const consume = (mailedTo: string, orcid = ORCID) =>
        engine().changes(
          CLAIM_CONSUME_SQL,
          claim?.id,
          ACCOUNT_CLAIM_MAX_ATTEMPTS,
          id,
          orcid,
          mailedTo,
        );
      expect(await consume(`other-${email}`)).toBe(0);
      expect(await consume(email, OTHER_ORCID)).toBe(0);
      expect(await consume(email.toUpperCase())).toBe(1);
      // Once.
      expect(await consume(email)).toBe(0);
    });

    test("the candidate read runs here, and a details value that is not JSON is no attestation", async () => {
      const iD = index === 0 ? "synthetic-orcid-c" : "synthetic-orcid-d";
      const email = `claims-candidates-${index}-${seq}@nemar.test`;
      const id = await seedUser(email, iD);
      const audit = (details: string) =>
        engine().run(
          "INSERT INTO audit_log (user_id, action, resource_type, resource_id, details) VALUES (1, 'admin_user_edited', 'user', ?, ?)",
          String(id),
          details,
        );
      expect(
        await audit(JSON.stringify({ orcid_attested: true, orcid_attested_value: iD })),
      ).toBeNull();
      expect(await audit("not json at all")).toBeNull();
      expect(
        await audit(JSON.stringify({ orcid_attested: false, orcid_attested_value: null })),
      ).toBeNull();
      const rows = await engine().all<{
        id: number;
        attested_orcid: string | null;
        has_orcid_identity: number;
      }>(CLAIM_CANDIDATES_SQL, iD);
      expect(rows.map((r) => [r.id, r.attested_orcid, r.has_orcid_identity])).toEqual([
        [id, iD, 0],
      ]);
    });
  });
}

describe("Miniflare D1 enforces the account", () => {
  test("a claim for an account that does not exist is refused, and a hard delete takes the claims", async () => {
    const d1 = engines[1] as Engine;
    expect(
      await d1.run(
        "INSERT INTO account_claims (user_id, orcid, email, code_hash, expires_at) VALUES (987654321, ?, 'gone@nemar.test', 'x', datetime('now'))",
        ORCID,
      ),
    ).toContain("FOREIGN KEY");
    expect(
      await d1.run(
        "INSERT INTO users (email, status, signup_source, email_verified) VALUES ('claims-hard-delete@nemar.test', 'approved', 'cli', 1)",
      ),
    ).toBeNull();
    const [user] = await d1.all<{ id: number }>(
      "SELECT id FROM users WHERE email = 'claims-hard-delete@nemar.test'",
    );
    expect(
      await d1.run(
        "INSERT INTO account_claims (user_id, orcid, email, code_hash, expires_at) VALUES (?, ?, 'claims-hard-delete@nemar.test', 'x', datetime('now'))",
        user?.id,
        ORCID,
      ),
    ).toBeNull();
    expect(await d1.run("DELETE FROM users WHERE id = ?", user?.id)).toBeNull();
    const [n] = await d1.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM account_claims WHERE user_id = ?",
      user?.id,
    );
    expect(n?.n).toBe(0);
  });
});
