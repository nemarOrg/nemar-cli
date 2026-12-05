/**
 * scripts/seed-dev-db.sql: no seeded account names a GitHub login a stranger
 * holds or could register (#1057).
 *
 * The collaborator reconcile adds a row's github_username to dataset
 * repositories, so a registrable placeholder ('test-admin-gh') is an
 * invitation waiting for whoever registers it, and 'test-user-gh' is already a
 * stranger's account. Every seeded login must be NULL, a login NEMAR controls,
 * or one GitHub can never issue: exactly a valid handle plus one trailing
 * hyphen, which GitHub refuses for every account (old accounts can hold a
 * doubled hyphen, so only the trailing one is trusted).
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
  if (
    GITHUB_LOGIN_CHARS_RE.test(login) &&
    login.endsWith("-") &&
    GITHUB_HANDLE_RE.test(login.slice(0, -1))
  ) {
    return "unissuable";
  }
  return null;
}

/** The text between the repair block's markers. */
function repairBlock(): string {
  const begin = SEED_SQL.indexOf(REPAIR_BEGIN);
  const end = SEED_SQL.indexOf(REPAIR_END);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error("scripts/seed-dev-db.sql's GITHUB-HANDLE-SEED markers were not found");
  }
  return SEED_SQL.slice(begin + REPAIR_BEGIN.length, end);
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
    // Only a valid handle plus ONE trailing hyphen is unissuable: GitHub never
    // issues a leading hyphen either, but old accounts can hold a doubled one.
    for (const shape of ["-test-owner", "test--owner", "test-owner--", "-"]) {
      expect(placeholderVerdict(shape)).toBeNull();
    }
    expect(placeholderVerdict(null)).toBe("null");
    expect(placeholderVerdict("nemarAdmin")).toBe("controlled");
    expect(placeholderVerdict("test-owner-")).toBe("unissuable");
  });

  test("a database seeded before #1057 is repaired, and a second run changes nothing", () => {
    const db = freshDb();
    for (const [username, github] of Object.entries(LEGACY_LOGINS)) {
      insertLegacyRow(db, username, github);
    }
    // Real users' rows a broadened predicate (LIKE, a prefix, a dropped
    // username term) would hit: the repair must not touch any of them.
    const bystanders = {
      "someone-real": "test-user-gh2",
      "test-pending2": "test-pending-gh-x",
      "test-owner-x": "x-gh",
    };
    for (const [username, github] of Object.entries(bystanders)) {
      insertLegacyRow(db, username, github);
    }

    seed(db);
    expect(seededLogins(db)).toEqual(EXPECTED_LOGINS);
    for (const [username, github] of Object.entries(bystanders)) {
      expect(loginOf(db, username)).toBe(github);
    }

    // Backdate every row so a second run that rewrites anything, even to the
    // same value within the same second, shows up as a changed updated_at.
    db.exec("UPDATE users SET updated_at = '2000-01-01 00:00:00'");
    const snapshot = db.query("SELECT * FROM users ORDER BY id").all();
    seed(db);
    expect(db.query("SELECT * FROM users ORDER BY id").all()).toEqual(snapshot);
  });

  test("the test-user repair is skipped, not failed, when another row already holds nemarAdmin, and the stranger's login is cleared", () => {
    const db = freshDb();
    for (const [username, github] of Object.entries(LEGACY_LOGINS)) {
      insertLegacyRow(db, username, github);
    }
    insertLegacyRow(db, "holder", "NEMARADMIN");

    expect(() => seed(db)).not.toThrow();
    expect(loginOf(db, "test-user")).toBeNull();
    expect(loginOf(db, "holder")).toBe("NEMARADMIN");
    // The other fixtures are still repaired.
    expect(loginOf(db, "test-admin")).toBe("test-admin-");
    expect(loginOf(db, "test-web")).toBeNull();
  });

  test("a fixture whose handle a person changed keeps it", () => {
    const db = freshDb();
    const changed = {
      "test-owner": "owner-handle",
      "test-admin": "someone-set-this",
      "test-user": "kept-handle",
      "test-web": "qa-handle",
      "test-pending": "pending-handle",
      "test-verified": "verified-handle",
      "test-revoked": "revoked-handle",
    };
    for (const [username, github] of Object.entries(changed)) {
      insertLegacyRow(db, username, github);
    }
    seed(db);
    expect(seededLogins(db)).toEqual(changed);
  });

  test("a real user holding a legacy fixture login is left alone", () => {
    const db = freshDb();
    insertLegacyRow(db, "alice", "test-owner-gh");
    seed(db);
    expect(loginOf(db, "alice")).toBe("test-owner-gh");
    expect(loginOf(db, "test-owner")).toBe("test-owner-");
  });

  test("the repair block has no LIKE and keys every UPDATE on an exact username first", () => {
    const block = repairBlock();
    expect(block).not.toMatch(/\bLIKE\b/i);
    const updates = block.split(/\bUPDATE\s+users\b/i).slice(1);
    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) {
      expect(update).toMatch(/\bWHERE\s+username = '/i);
      // The username term comes first, so no other term leads the WHERE.
      expect(
        update
          .split(/\bWHERE\b/i)[1]
          ?.trimStart()
          .startsWith("username = '"),
      ).toBe(true);
    }
  });
});
