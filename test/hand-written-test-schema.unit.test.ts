// CI TIER: unit-pure

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const REPO = join(import.meta.dir, "..");
const MIGRATIONS = join(REPO, "backend/src/db/migrations");
const CREATE_TABLE =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?\s*\(/gi;

const migratedTables = new Set(
  readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .flatMap((file) =>
      [...readFileSync(join(MIGRATIONS, file), "utf8").matchAll(CREATE_TABLE)].map((match) =>
        match[1].toLowerCase(),
      ),
    ),
);

function scan(root: string, tree: string): string[] {
  const findings: string[] = [];
  for (const file of readdirSync(join(root, tree), { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith(".ts")) continue;
    const path = join(file.parentPath, file.name);
    if (path === import.meta.path) continue;

    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(CREATE_TABLE)) {
      const table = match[1].toLowerCase();
      if (!migratedTables.has(table)) continue;

      const line = source.slice(0, match.index).split("\n").length;
      findings.push(`${relative(root, path)}:${line}: ${table}`);
    }
  }
  return findings.sort();
}

test("the scan finds at least 100 table names in migrations", () => {
  expect(migratedTables.size).toBeGreaterThanOrEqual(100);
});

test("tests get migrated tables from the migrations", () => {
  const findings = [...scan(REPO, "test"), ...scan(REPO, "backend/test")];
  if (findings.length > 0) {
    throw new Error(
      `Use freshDb() or freshDbWithForeignKeys() for migrated tables:\n${findings.join("\n")}`,
    );
  }
});

test("the scan finds migrated DDL in nested files and allows scratch tables and name checks", () => {
  const root = mkdtempSync(join(tmpdir(), "nemar-test-schema-"));
  try {
    mkdirSync(join(root, "helpers"));
    writeFileSync(join(root, "helpers", "fixture.ts"), '\n"CREATE TABLE datasets (id INTEGER)";\n');
    writeFileSync(
      join(root, "allowed.ts"),
      '"CREATE TABLE scratch_t (x)";\n"CREATE TABLE IF NOT EXISTS manifest_jobs";\n',
    );
    expect(scan(root, ".")).toEqual(["helpers/fixture.ts:2: datasets"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
