/**
 * `UploadProgress` is declared once, in src/lib/upload-progress.ts (#921).
 *
 * lib/git-annex/transfer.ts used to export a second, unrelated
 * `UploadProgress` interface that nothing imported; two types with one name
 * let an import from the wrong module typecheck against the wrong shape.
 * This test reads every source file under src/ and fails when a second
 * declaration of the name appears anywhere.
 *
 * CI TIER: unit-pure. Offline: it only reads files under src/.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SRC = join(ROOT, "src");
const DECLARATION = /^\s*export\s+(?:interface|type)\s+UploadProgress\b/m;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("UploadProgress declaration", () => {
  test("is declared only in src/lib/upload-progress.ts", () => {
    const declaring = sourceFiles(SRC)
      .filter((path) => DECLARATION.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(declaring).toEqual(["src/lib/upload-progress.ts"]);
  });
});
