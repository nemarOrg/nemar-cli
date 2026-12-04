/**
 * Test dataset ids come from a counter, never from chance (#2424).
 *
 * Two halves: the counter in `helpers/fixture-ids.ts` (unique per process, never in the reserved
 * fixture band), and a scan of every test source that fails the next test building a dataset id
 * from `Math.random`.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  ABSENT_DATASET_ID,
  RESERVED_FIXTURE_FLOOR,
  isValidDatasetId,
} from "../src/services/datasetId";
import { createTestDatasetIdCounter, nextTestDatasetId } from "./helpers/fixture-ids";

const REPO = resolve(import.meta.dir, "../..");
const SCANNED_DIRS = ["test", "backend/test"];

/**
 * A template literal that starts with a dataset prefix and interpolates an expression using
 * `Math.random`, possibly over several lines. Backticks cannot nest inside the match, so the
 * match stays inside one template.
 */
const RANDOM_ID = /`(?:nm|xx|on)\$\{[^`]*?Math\.random/g;

/** Intentional exceptions, as `path:line` from the repository root. Empty: there are none. */
const ALLOWLIST: readonly string[] = [];

function randomIdSites(path: string, source: string): string[] {
  const sites: string[] = [];
  for (const m of source.matchAll(RANDOM_ID)) {
    const line = source.slice(0, m.index).split("\n").length;
    sites.push(`${path}:${line}`);
  }
  return sites;
}

function testSources(): string[] {
  const files: string[] = [];
  for (const dir of SCANNED_DIRS) {
    for (const entry of readdirSync(join(REPO, dir), { recursive: true, encoding: "utf8" })) {
      if (!entry.endsWith(".ts") || entry.split("/").includes("node_modules")) continue;
      files.push(join(REPO, dir, entry));
    }
  }
  return files;
}

describe("nextTestDatasetId", () => {
  test("returns distinct, valid, zero-padded ids, one counter across every prefix", () => {
    const ids = [
      nextTestDatasetId(),
      nextTestDatasetId("xx"),
      nextTestDatasetId("on"),
      nextTestDatasetId("nm"),
    ];
    const numbers = ids.map((id) => Number.parseInt(id.slice(2), 10));
    expect(ids.map((id) => id.slice(0, 2))).toEqual(["nm", "xx", "on", "nm"]);
    for (const id of ids) {
      expect(id).toMatch(/^(nm|xx|on)\d{6}$/);
      expect(isValidDatasetId(id)).toBe(true);
    }
    // Shared by every prefix: consecutive numbers, so no number repeats under another prefix.
    expect(numbers).toEqual(numbers.map((_, i) => (numbers[0] as number) + i));
    expect(numbers[0]).toBeGreaterThanOrEqual(50_001);
    expect(numbers[3]).toBeLessThan(RESERVED_FIXTURE_FLOOR);
  });

  test("a fresh counter starts at 050001", () => {
    expect(createTestDatasetIdCounter()()).toBe("nm050001");
  });

  test("never hands out an id in the reserved fixture band, and never wraps", () => {
    const next = createTestDatasetIdCounter(RESERVED_FIXTURE_FLOOR - 2);
    expect(next()).toBe("nm099898");
    expect(next("xx")).toBe("xx099899");
    expect(() => next()).toThrow(/reserved fixture band/);
    expect(() => next("xx")).toThrow(/xx099900/);
    expect(() => next()).toThrow(new RegExp(ABSENT_DATASET_ID));
  });
});

describe("no test builds a dataset id from Math.random", () => {
  test("the scan fires on the two lines of #2424", () => {
    // \u0060 is a backtick, so this file's own source does not match the scan.
    const input =
      'const freshId = () =>\n  \u0060nm${String(20_000 + Math.floor(Math.random() * 60_000) + ++seq).padStart(6, "0")}\u0060;\n';
    const pipeline =
      'a\nb\n    const id = \u0060nm${String(10_000 + Math.floor(Math.random() * 80_000)).padStart(6, "0")}\u0060;\n';
    expect(randomIdSites("input.ts", input)).toEqual(["input.ts:2"]);
    expect(randomIdSites("pipeline.ts", pipeline)).toEqual(["pipeline.ts:3"]);
    // A random temporary file name is not this class, nor is a counter id.
    expect(
      randomIdSites(
        "tmp.ts",
        "const d = \u0060nemar-${Math.random()}\u0060;\nconst i = \u0060nm${n}\u0060;\n",
      ),
    ).toEqual([]);
  });

  test("no test source builds one", () => {
    const files = testSources();
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain(join(REPO, "backend/test/compute-pipeline-input.test.ts"));
    const sites = files
      .flatMap((file) => randomIdSites(relative(REPO, file), readFileSync(file, "utf8")))
      .filter((site) => !ALLOWLIST.includes(site));
    expect(sites, "use nextTestDatasetId from backend/test/helpers/fixture-ids.ts").toEqual([]);
  });
});
