/**
 * Migration 0189_collaborator_github_state.sql (#2196; ADR "A collaborator grant records what
 * GitHub confirmed").
 *
 * Real engine, no mocks: every migration before it is applied to bun:sqlite, a grant is written as
 * the old code wrote one, and then the real file is applied on top. Pinned: the migration is
 * additive (the old row survives, unchecked), the six columns and the index exist, and the state
 * column takes the four states of shared/contract/collaborators.ts or NULL and nothing else, so
 * "GitHub could not be read" cannot be stored whoever writes it.
 */

import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { COLLABORATOR_GITHUB_STATES } from "../../shared/contract/collaborators";

const MIGRATIONS_DIR = join(import.meta.dir, "../src/db/migrations");
const MIGRATION = "0189_collaborator_github_state.sql";

let db: Database;
let rowId: number;

beforeEach(() => {
  db = new Database(":memory:");
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  expect(files).toContain(MIGRATION);
  for (const file of files.filter((f) => f < MIGRATION)) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf-8"));
  }
  db.query(
    `INSERT INTO users (username, email, password_hash, github_username, status, role)
     VALUES ('mig-owner', 'mig-owner@nemar.test', 'x', 'mig-owner-', 'approved', 'member'),
            ('mig-invitee', 'mig-invitee@nemar.test', 'x', 'mig-invitee-', 'approved', 'member')`,
  ).run();
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, github_repo, visibility, status)
     SELECT 'nm050000', 'Migration Fixture', id, 'nemarDatasets/nm050000', 'private', 'active'
       FROM users WHERE username = 'mig-owner'`,
  ).run();
  // A grant as the code before this migration wrote it.
  db.query(
    `INSERT INTO dataset_collaborators (dataset_id, user_id, granted_by, access_type, granted_at)
     SELECT d.id, u.id, d.owner_user_id, 'invited', '2026-09-01 10:00:00'
       FROM datasets d, users u WHERE u.username = 'mig-invitee'`,
  ).run();
  db.exec(readFileSync(join(MIGRATIONS_DIR, MIGRATION), "utf-8"));
  const row = db.query<{ id: number }, []>("SELECT id FROM dataset_collaborators").get();
  if (!row) throw new Error("the grant did not survive the migration");
  rowId = row.id;
});

describe("0189_collaborator_github_state", () => {
  test("adds the six columns, nullable and without a default", () => {
    const columns = db
      .query<{ name: string; type: string; notnull: number; dflt_value: string | null }, []>(
        "PRAGMA table_info(dataset_collaborators)",
      )
      .all()
      .filter((c) => c.name.startsWith("github_"))
      .map(({ name, type, notnull, dflt_value }) => ({ name, type, notnull, dflt_value }));
    expect(columns).toEqual([
      { name: "github_state", type: "TEXT", notnull: 0, dflt_value: null },
      { name: "github_checked_at", type: "TEXT", notnull: 0, dflt_value: null },
      { name: "github_invitation_id", type: "INTEGER", notnull: 0, dflt_value: null },
      { name: "github_invited_at", type: "TEXT", notnull: 0, dflt_value: null },
      { name: "github_user_id", type: "INTEGER", notnull: 0, dflt_value: null },
      { name: "github_login", type: "TEXT", notnull: 0, dflt_value: null },
    ]);
  });

  test("a grant from before it is kept as it was, and reads as never checked", () => {
    expect(
      db
        .query(
          `SELECT access_type, granted_at, github_state, github_checked_at, github_invitation_id,
                  github_invited_at, github_user_id, github_login
             FROM dataset_collaborators`,
        )
        .all(),
    ).toEqual([
      {
        access_type: "invited",
        granted_at: "2026-09-01 10:00:00",
        github_state: null,
        github_checked_at: null,
        github_invitation_id: null,
        github_invited_at: null,
        github_user_id: null,
        github_login: null,
      },
    ]);
  });

  test("the state column takes each of the four states, and NULL again", () => {
    const set = db.query("UPDATE dataset_collaborators SET github_state = ? WHERE id = ?");
    for (const state of [...COLLABORATOR_GITHUB_STATES, null]) {
      set.run(state, rowId);
      expect(
        db.query("SELECT github_state FROM dataset_collaborators WHERE id = ?").get(rowId),
      ).toEqual({ github_state: state });
    }
  });

  test("the state column refuses anything else, 'unavailable' first of all", () => {
    const set = db.query("UPDATE dataset_collaborators SET github_state = ? WHERE id = ?");
    for (const bad of ["unavailable", "unchecked", "", "Accepted", "declined"]) {
      expect(() => set.run(bad, rowId)).toThrow(/CHECK constraint failed/);
    }
    expect(
      db.query("SELECT github_state FROM dataset_collaborators WHERE id = ?").get(rowId),
    ).toEqual({ github_state: null });
  });

  test("indexes the time of the last check", () => {
    expect(
      db
        .query<{ sql: string }, []>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_dataset_collaborators_github_checked'",
        )
        .get()?.sql,
    ).toBe(
      "CREATE INDEX idx_dataset_collaborators_github_checked ON dataset_collaborators(github_checked_at)",
    );
  });
});
