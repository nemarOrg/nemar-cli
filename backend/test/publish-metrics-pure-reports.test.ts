/**
 * The report modules stay pure (epic #2713, #2717): `import-weekly-summary.ts`, `import-coverage.ts`
 * and the section they both print, `publish-metrics-section.ts`, import nothing outside the pure set,
 * which is `shared/` (the contract among it) and the section module. A service import would bring
 * D1, GitHub or OpenNeuro code into modules whose tests are pure, so it fails here.
 *
 * A source scan with TypeScript's own import reader (`preProcessFile`), which sees every static and
 * dynamic import, multi-line ones included. The rule is proven to fire on a planted import.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const SERVICES = join(import.meta.dir, "../src/services");
const SHARED = resolve(import.meta.dir, "../../shared");
const SECTION = join(SERVICES, "publish-metrics-section.ts");
const PURE_MODULES = [
  "import-weekly-summary.ts",
  "import-coverage.ts",
  "publish-metrics-section.ts",
];

/** Every import of `source` (a file at `file`) that leaves the pure set. */
function impureImports(file: string, source: string): string[] {
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map((i) => i.fileName)
    .filter((spec) => {
      if (!spec.startsWith(".")) return true; // a package is not in the pure set
      const target = resolve(dirname(file), spec).replace(/\.js$/, ".ts");
      const inShared = !relative(SHARED, target).startsWith("..");
      return !(inShared || target === SECTION);
    });
}

describe("the report modules import only the pure set", () => {
  for (const name of PURE_MODULES) {
    test(name, () => {
      const file = join(SERVICES, name);
      const source = readFileSync(file, "utf-8");
      // The scan must see what it is about, or an empty answer is not a pass.
      expect(ts.preProcessFile(source, true, true).importedFiles.length).toBeGreaterThan(0);
      expect(impureImports(file, source)).toEqual([]);
    });
  }

  test("it fires on a planted service import, a multi-line one included", () => {
    const file = join(SERVICES, "import-coverage.ts");
    const planted = `import {\n  computePublishMetrics,\n} from "./publish-metrics.js";\n${readFileSync(file, "utf-8")}`;
    expect(impureImports(file, planted)).toEqual(["./publish-metrics.js"]);
    expect(impureImports(file, `import x from "hono";\n`)).toEqual(["hono"]);
  });
});
