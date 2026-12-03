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
// A declaration (exported or not) or a re-export/import alias that names
// something else UploadProgress. The alias form is limited to brace lists so
// a cast (`x as UploadProgress`) is not mistaken for a second declaration,
// and `type` must be followed by `=` so an inline `type UploadProgress`
// import specifier is not either.
const DECLARATION =
  /^\s*(?:export\s+)?(?:interface\s+UploadProgress\b|type\s+UploadProgress\s*(?:<[^>]*>)?\s*=)|^\s*(?:export|import)\b[^;]*\{[^}]*\bas\s+UploadProgress\b/m;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("UploadProgress declaration", () => {
  test("the pattern catches every declaring shape and skips a cast", () => {
    for (const shape of [
      "export interface UploadProgress {",
      "interface UploadProgress {",
      "export type UploadProgress = Foo;",
      "type UploadProgress = Foo;",
      "export { Foo as UploadProgress };",
      'export type { Foo as UploadProgress } from "./foo.js";',
      'import { Foo as UploadProgress } from "./foo.js";',
    ]) {
      expect({ shape, caught: DECLARATION.test(shape) }).toEqual({ shape, caught: true });
    }
    expect(DECLARATION.test("const p = read() as UploadProgress;")).toBe(false);
    expect(
      DECLARATION.test('import {\n  type UploadProgress,\n} from "../upload-progress.js";'),
    ).toBe(false);
  });

  test("is declared only in src/lib/upload-progress.ts", () => {
    const declaring = sourceFiles(SRC)
      .filter((path) => DECLARATION.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(declaring).toEqual(["src/lib/upload-progress.ts"]);
  });
});
