/**
 * `users.status` has one vocabulary, and the database holds it: the CHECK of migration
 * `0026_passwordless_auth.sql`. Code once computed a fifth value, a revoked status with a suffix,
 * for an account whose IAM cleanup had failed; the CHECK refused it, the whole revocation batch
 * failed with it, and the failure was recorded nowhere (#1267). A deferred cleanup is now a record
 * (`iam_cleanup_pending`), and this file is the class guard: no source file may spell a status the
 * CHECK does not allow.
 *
 * It fails when any file under `backend/src` (migrations excluded) holds a quoted literal that
 * starts with `revoked_`, naming the file and line. Two such literals are column names, not
 * statuses, and are allowed by name: adding a third takes an edit here, which is the point.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SRC = join(ROOT, "backend/src");
const MIGRATION = join(SRC, "db/migrations/0026_passwordless_auth.sql");

/** Quoted literals that start with `revoked_` and are columns, never values of `users.status`. */
const COLUMN_NAMES = new Set(["revoked_at", "revoked_reason"]);

/** The list inside `CHECK (status IN (...))` of the `users_new` table the migration builds. */
function allowedStatuses(sql: string): string[] {
  const table = /CREATE TABLE users_new \(([\s\S]*?)\n\);/.exec(sql)?.[1];
  if (!table) throw new Error("migration 0026 no longer creates users_new: update this parser");
  const list = /CHECK\s*\(\s*status\s+IN\s*\(([^)]*)\)\s*\)/.exec(table)?.[1];
  if (!list) throw new Error("migration 0026 has no CHECK on status: update this parser");
  return [...list.matchAll(/'([^']*)'/g)].map((m) => m[1] as string);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "migrations" ? [] : sourceFiles(path);
    return /\.(ts|tsx|js|mjs|sql)$/.test(entry.name) ? [path] : [];
  });
}

/** Every quoted `revoked_...` literal in a text, with its line number. */
function suffixedRevokedLiterals(text: string): { line: number; literal: string }[] {
  const found: { line: number; literal: string }[] = [];
  text.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(/(['"`])(revoked_[A-Za-z0-9_]*)\1/g)) {
      found.push({ line: i + 1, literal: m[2] as string });
    }
  });
  return found;
}

describe("the status vocabulary", () => {
  const allowed = allowedStatuses(readFileSync(MIGRATION, "utf8"));

  test("the CHECK allows four statuses, and exactly one of them is a revoked one", () => {
    expect(allowed).toEqual(["pending", "verified", "approved", "revoked"]);
    expect(allowed.filter((s) => s.startsWith("revoked"))).toEqual(["revoked"]);
  });

  test("the scan reads the source tree and can see a literal", () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(100);
    const sample = ["const a = 'revoked_", "x';\nconst b = `revoked_", 'at`; "revoked"'].join("");
    expect(suffixedRevokedLiterals(sample)).toEqual([
      { line: 1, literal: "revoked_x" },
      { line: 2, literal: "revoked_at" },
    ]);
  });

  test("no source file spells a revoked status the CHECK does not allow", () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      suffixedRevokedLiterals(readFileSync(file, "utf8"))
        .filter((hit) => !COLUMN_NAMES.has(hit.literal) && !allowed.includes(hit.literal))
        .map((hit) => `${relative(ROOT, file)}:${hit.line} ${hit.literal}`),
    );
    expect(offenders).toEqual([]);
  });
});
