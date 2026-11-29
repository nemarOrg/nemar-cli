/**
 * `METADATA_QUALITY_DISPATCH` is the owner's dark switch, and where it is NOT set (ADR 0146, epic #2524
 * phase 1a.2; owner ruling of 2026-11-28).
 *
 * The switch appears in no table of `backend/wrangler-sccn.toml`, so the file dispatches the metadata
 * completeness check nowhere. The owner sets it after the `run-metadata-quality` workflow is deployed to
 * nemarDatasets/.github, and its first live run is on nm099999 alone; a line added by any other change
 * would start dispatches somewhere nobody decided they should run, and that is what this test refuses.
 * It is pinned until that change, which edits this test. Like the compute switches' test it walks every
 * table of the parsed file, not only the vars blocks, and covers the file only: a Worker secret of the
 * same name would also take effect and does not show here.
 *
 * It also pins the switch rule through the real function: on only as the exact string "1".
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { metadataQualityDispatchEnabled } from "../src/services/metadata-quality-dispatch";
import type { Bindings } from "../src/types/bindings";

const config = Bun.TOML.parse(
  readFileSync(join(import.meta.dir, "../wrangler-sccn.toml"), "utf-8"),
) as { vars?: Record<string, unknown>; env?: Record<string, { vars?: Record<string, unknown> }> };

const SWITCH = "METADATA_QUALITY_DISPATCH";

/** The dotted path of every key named `name`, anywhere in the parsed document. */
function pathsOf(name: string, node: unknown, path = ""): string[] {
  if (typeof node !== "object" || node === null) return [];
  const found: string[] = [];
  const entries: Array<[string, unknown]> = Array.isArray(node)
    ? node.map((v, i) => [`[${i}]`, v])
    : Object.entries(node);
  for (const [key, value] of entries) {
    const here = path === "" ? key : Array.isArray(node) ? `${path}${key}` : `${path}.${key}`;
    if (key === name) found.push(here);
    found.push(...pathsOf(name, value, here));
  }
  return found;
}

describe("backend/wrangler-sccn.toml and the metadata-quality switch", () => {
  test("the vars blocks it checks exist (the guard is not vacuous)", () => {
    expect(config.vars?.ENVIRONMENT).toBe("production");
    expect(config.env?.dev?.vars?.ENVIRONMENT).toBe("development");
  });

  test("the walk sees the name wherever it is (the walk is not vacuous)", () => {
    expect(pathsOf(SWITCH, { a: { b: [{ [SWITCH]: "1" }] }, c: { [SWITCH]: "0" } })).toEqual([
      `a.b[0].${SWITCH}`,
      `c.${SWITCH}`,
    ]);
  });

  test("the switch is set in no table of the file", () => {
    expect(pathsOf(SWITCH, config)).toEqual([]);
  });
});

describe("metadataQualityDispatchEnabled", () => {
  test("is true only for exactly '1'", () => {
    expect(metadataQualityDispatchEnabled({ [SWITCH]: "1" } as unknown as Bindings)).toBe(true);
  });

  test.each([["true"], [" 1"], ["1 "], ["01"], ["yes"], ["on"], ["0"], [""], ["1\n"], [undefined]])(
    "is false for %p",
    (value) => {
      expect(metadataQualityDispatchEnabled({ [SWITCH]: value } as unknown as Bindings)).toBe(
        false,
      );
    },
  );
});
