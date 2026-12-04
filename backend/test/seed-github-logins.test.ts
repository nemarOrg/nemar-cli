/**
 * scripts/seed-dev-db.sql: no seeded account names a GitHub login a stranger
 * holds or could register (#1057).
 *
 * The collaborator reconcile adds a row's github_username to dataset
 * repositories, so a registrable placeholder ('test-admin-gh') is an
 * invitation waiting for whoever registers it, and 'test-user-gh' is already a
 * stranger's account. Every seeded login must be NULL, a login NEMAR controls,
 * or one GitHub can never issue: accepted by the collaborator calls'
 * GITHUB_LOGIN_CHARS_RE and refused by the profile form's GITHUB_HANDLE_RE
 * (in practice a trailing hyphen, which GitHub refuses for every account).
 *
 * Real engine, no mocks: every migration applied to bun:sqlite (freshDb()),
 * then the WHOLE real seed file executed with readFileSync, never retyped
 * (.rules/testing.md).
 */

import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GITHUB_LOGIN_CHARS_RE } from "../src/services/github/repos";
import { GITHUB_HANDLE_RE } from "../src/services/profile";
import { CONTROLLED_GITHUB_LOGINS } from "./helpers/controlled-github-logins";
import { freshDb } from "./helpers/d1";

const SEED_SQL = readFileSync(join(import.meta.dir, "../../scripts/seed-dev-db.sql"), "utf-8");

/** Every account the seed file creates. */
const SEEDED_USERNAMES = [
  "test-owner",
  "test-admin",
  "test-user",
  "test-web",
  "test-pending",
  "test-verified",
  "test-revoked",
] as const;

/** The values the seed held before #1057, as they still sit on a dev database seeded earlier. */
const LEGACY_LOGINS: Record<(typeof SEEDED_USERNAMES)[number], string> = {
  "test-owner": "test-owner-gh",
  "test-admin": "test-admin-gh",
  "test-user": "test-user-gh",
  "test-web": "test-web-gh",
  "test-pending": "test-pending-gh",
  "test-verified": "test-verified-gh",
  "test-revoked": "test-revoked-gh",
};

const EXPECTED_LOGINS: Record<(typeof SEEDED_USERNAMES)[number], string | null> = {
  "test-owner": "test-owner-",
  "test-admin": "test-admin-",
  "test-user": "nemarAdmin",
  "test-web": null,
  "test-pending": "test-pending-",
  "test-verified": "test-verified-",
  "test-revoked": "test-revoked-",
};

const REPAIR_BEGIN = "-- GITHUB-HANDLE-SEED:BEGIN";
const REPAIR_END = "-- GITHUB-HANDLE-SEED:END";

function seed(db: Database): void {
  db.exec(SEED_SQL);
}

/** The real seed file with its repair block cut out: what the INSERTs alone create. */
function seedSqlWithoutRepair(): string {
  const begin = SEED_SQL.indexOf(REPAIR_BEGIN);
  const end = SEED_SQL.indexOf(REPAIR_END);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error("scripts/seed-dev-db.sql's GITHUB-HANDLE-SEED markers were not found");
  }
  return SEED_SQL.slice(0, begin) + SEED_SQL.slice(end + REPAIR_END.length);
}

/** A row as the pre-#1057 seed left it (the columns the repair reads). */
function insertLegacyRow(db: Database, username: string, github: string): void {
  db.query(
    `INSERT INTO users (username, email, github_username, status, role, email_verified)
     VALUES (?, ?, ?, 'approved', 'member', 1)`,
  ).run(username, `${username}@nemar.test`, github);
}

function loginOf(db: Database, username: string): string | null {
  const row = db
    .query<{ github_username: string | null }, [string]>(
      "SELECT github_username FROM users WHERE username = ?",
    )
    .get(username);
  if (!row) throw new Error(`no row for ${username}`);
  return row.github_username;
}

function seededLogins(db: Database): Record<string, string | null> {
  return Object.fromEntries(SEEDED_USERNAMES.map((u) => [u, loginOf(db, u)]));
}

/** Why a login may sit on a seeded row, or null when it may not. */
function placeholderVerdict(login: string | null): string | null {
  if (login === null) return "null";
  if (CONTROLLED_GITHUB_LOGINS.includes(login)) return "controlled";
  if (GITHUB_LOGIN_CHARS_RE.test(login) && !GITHUB_HANDLE_RE.test(login)) return "unissuable";
  return null;
}

/** The seeded rows whose login the placeholder rule refuses, as [username, login]. */
function offendersIn(db: Database): [string, string | null][] {
  return SEEDED_USERNAMES.map((u): [string, string | null] => [u, loginOf(db, u)]).filter(
    ([, login]) => placeholderVerdict(login) === null,
  );
}

describe("scripts/seed-dev-db.sql: GitHub logins (#1057)", () => {
  test("a fresh seed creates every fixture, each holding a login no stranger can hold", () => {
    const db = freshDb();
    seed(db);

    // Every fixture exists: an INSERT OR IGNORE skipped by a conflicting
    // handle would drop the row, and its tokens and grants with it.
    expect(seededLogins(db)).toEqual(EXPECTED_LOGINS);

    expect(offendersIn(db)).toEqual([]);
  });

  test("the INSERTs alone carry the new logins (the repair block must not be what hides a placeholder)", () => {
    // A fresh seed runs the repair too, and the repair would rewrite a legacy
    // value an INSERT reintroduced; this checks the INSERTs on their own.
    const db = freshDb();
    db.exec(seedSqlWithoutRepair());
    expect(offendersIn(db)).toEqual([]);
    expect(seededLogins(db)).toEqual(EXPECTED_LOGINS);
  });

  test("test-user stays a member of kind test (REVIEW_EXEMPT_SQL must never match nemarAdmin on dev)", () => {
    const db = freshDb();
    seed(db);
    const row = db
      .query<{ role: string; account_kind: string }, []>(
        "SELECT role, account_kind FROM users WHERE username = 'test-user'",
      )
      .get();
    expect(row).toEqual({ role: "member", account_kind: "test" });
  });

  test("the placeholder rule refuses a registrable login and accepts the three allowed shapes", () => {
    // The rule itself, so a widened expression cannot make the fresh-seed test vacuous.
    for (const legacy of Object.values(LEGACY_LOGINS)) {
      expect(placeholderVerdict(legacy)).toBeNull();
    }
    expect(placeholderVerdict("mojombo")).toBeNull();
    expect(placeholderVerdict(null)).toBe("null");
    expect(placeholderVerdict("nemarAdmin")).toBe("controlled");
    expect(placeholderVerdict("test-owner-")).toBe("unissuable");
  });

  test("a database seeded before #1057 is repaired, and a second run changes nothing", () => {
    const db = freshDb();
    for (const [username, github] of Object.entries(LEGACY_LOGINS)) {
      insertLegacyRow(db, username, github);
    }
    // A real user's row with a stranger-shaped handle: the repair must not touch it.
    insertLegacyRow(db, "someone-real", "test-user-gh2");

    seed(db);
    expect(seededLogins(db)).toEqual(EXPECTED_LOGINS);
    expect(loginOf(db, "someone-real")).toBe("test-user-gh2");

    const snapshot = db.query("SELECT * FROM users ORDER BY id").all();
    seed(db);
    expect(db.query("SELECT * FROM users ORDER BY id").all()).toEqual(snapshot);
  });

  test("the test-user repair is skipped, not failed, when another row already holds nemarAdmin", () => {
    const db = freshDb();
    for (const [username, github] of Object.entries(LEGACY_LOGINS)) {
      insertLegacyRow(db, username, github);
    }
    insertLegacyRow(db, "holder", "NEMARADMIN");

    expect(() => seed(db)).not.toThrow();
    expect(loginOf(db, "test-user")).toBe("test-user-gh");
    expect(loginOf(db, "holder")).toBe("NEMARADMIN");
    // The other fixtures are still repaired.
    expect(loginOf(db, "test-admin")).toBe("test-admin-");
    expect(loginOf(db, "test-web")).toBeNull();
  });
});
