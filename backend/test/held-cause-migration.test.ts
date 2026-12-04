/**
 * Migration 0178 (ADR 0157, #2715): a held mirror's cause and the server's own acknowledgment, on
 * `publication_requests`.
 *
 * Runs against a real in-memory SQLite database via bun:sqlite (no mocks), applying every
 * migration in order so the schema matches production, then asserting:
 *
 *   1. `held_cause`, `held_detail`, `held_at` and `held_since` exist, nullable, with no default; the
 *      automated flag is
 *      NOT NULL DEFAULT 0 and refuses anything but 0 and 1;
 *   2. a row written before them reads back NULL, NULL and 0 (no acknowledgment is automated);
 *   3. the trigger keeps the flag true to the acknowledgment on record, whoever writes it: the
 *      server's record raises it, a person's acknowledgment over it and a re-screen's reset (the
 *      real `RESET_SCREEN_COLUMNS_SQL`) lower it, and a new automatic record raises it again.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { RESET_SCREEN_COLUMNS_SQL } from "../src/services/identifier-screen";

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

function seedRequest(db: Database): number {
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('admin', 'admin@example.org', 'x', 'approved', 'admin', 1)`,
  );
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
     VALUES ('on000001', 'x', 1, 'active', 'private', 0)`,
  );
  db.run(
    "INSERT INTO publication_requests (dataset_id, requested_by, status) VALUES ('on000001', 1, 'requested')",
  );
  return 1;
}

const flag = (db: Database) =>
  (
    db
      .prepare("SELECT identifier_screen_ack_automated AS a FROM publication_requests WHERE id = 1")
      .get() as { a: number }
  ).a;

describe("migration 0178: held cause and the automated acknowledgment", () => {
  test("adds the columns: two nullable, the flag NOT NULL DEFAULT 0 and only 0 or 1", () => {
    const db = freshDb();
    const cols = db.prepare("PRAGMA table_info(publication_requests)").all() as Column[];
    for (const name of ["held_cause", "held_detail", "held_at", "held_since"]) {
      const col = cols.find((c) => c.name === name);
      expect(col, name).toBeDefined();
      expect(col?.notnull).toBe(0);
      expect(col?.dflt_value).toBeNull();
    }
    const automated = cols.find((c) => c.name === "identifier_screen_ack_automated");
    expect(automated?.notnull).toBe(1);
    expect(automated?.dflt_value).toBe("0");
    seedRequest(db);
    expect(() =>
      db.run("UPDATE publication_requests SET identifier_screen_ack_automated = 2 WHERE id = 1"),
    ).toThrow();
    db.close();
  });

  test("the columns do not exist before it, and a row from then reads them back NULL, and the flag 0", () => {
    const file = migrations().find((f) => f.startsWith("0178_"));
    expect(file).toBe("0178_publication_requests_held_cause.sql");
    const db = freshDb(file);
    const before = (db.prepare("PRAGMA table_info(publication_requests)").all() as Column[]).map(
      (c) => c.name,
    );
    for (const name of [
      "held_cause",
      "held_detail",
      "held_at",
      "held_since",
      "identifier_screen_ack_automated",
    ]) {
      expect(before).not.toContain(name);
    }
    seedRequest(db);
    db.exec(readFileSync(join(MIGRATIONS_DIR, file as string), "utf-8"));
    expect(
      db
        .prepare(
          "SELECT held_cause, held_detail, held_at, held_since, identifier_screen_ack_automated FROM publication_requests WHERE id = 1",
        )
        .get(),
    ).toEqual({
      held_cause: null,
      held_detail: null,
      held_at: null,
      held_since: null,
      identifier_screen_ack_automated: 0,
    });
    db.close();
  });

  test("the flag follows the acknowledgment on record, whoever writes it", () => {
    const db = freshDb();
    seedRequest(db);
    const serverAck = () =>
      db.run(
        `UPDATE publication_requests
            SET identifier_screen_ack_by = 1, identifier_screen_ack_reason = 'public-upstream',
                identifier_screen_ack_at = datetime('now'), identifier_screen_ack_automated = 1
          WHERE id = 1 AND identifier_screen_ack_at IS NULL`,
      );
    serverAck();
    expect(flag(db)).toBe(1);
    // A person acknowledges over it (the approval path writes the three columns only): theirs.
    db.run(
      `UPDATE publication_requests
          SET identifier_screen_ack_by = 1, identifier_screen_ack_reason = 'read by hand',
              identifier_screen_ack_at = datetime('now')
        WHERE id = 1`,
    );
    expect(flag(db)).toBe(0);
    // A re-screen resets the screen's columns (the real statement): no acknowledgment, no flag.
    db.run(`UPDATE publication_requests SET ${RESET_SCREEN_COLUMNS_SQL} WHERE id = 1`);
    serverAck();
    expect(flag(db)).toBe(1);
    db.run(`UPDATE publication_requests SET ${RESET_SCREEN_COLUMNS_SQL} WHERE id = 1`);
    expect(flag(db)).toBe(0);
    // A write that does not touch the acknowledgment leaves the flag alone.
    serverAck();
    db.run("UPDATE publication_requests SET held_cause = 'unread-format' WHERE id = 1");
    expect(flag(db)).toBe(1);
    db.close();
  });
});
