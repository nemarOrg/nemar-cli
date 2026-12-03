/**
 * Which directories CI lints (#1890, #936).
 *
 * `bun run lint` once read only `src/`, so backend/src, shared, scripts/ci and the tests
 * were never Biome-checked in CI, and backend/package.json had no `lint` script at all.
 * These tests pin the widened coverage: the root script names every directory, the
 * backend script exists, both workflows that gate on lint run the root script, and the
 * one rule relaxed for tests stays scoped to the test directories.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = join(import.meta.dir, "..");

const readJson = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** The path arguments of a `biome check ...` script, normalized without a trailing slash. */
function biomeCheckPaths(script: string | undefined): string[] {
  expect(script).toBeDefined();
  const words = (script as string).trim().split(/\s+/);
  expect(words.slice(0, 2)).toEqual(["biome", "check"]);
  return words
    .slice(2)
    .filter((w) => !w.startsWith("-"))
    .map((w) => w.replace(/\/+$/, ""));
}

type Step = { name?: string; run?: string };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const jobRuns = (workflow: string, job: string): string[] => {
  const parsed = parse(readFileSync(join(ROOT, ".github/workflows", workflow), "utf8")) as Workflow;
  const steps = parsed.jobs[job]?.steps;
  expect(steps).toBeDefined();
  return (steps as Step[]).map((s) => (s.run ?? "").trim());
};

describe("lint coverage", () => {
  test("the root lint script checks src, backend, shared, scripts/ci and the tests", () => {
    const paths = biomeCheckPaths(readJson("package.json").scripts.lint);
    for (const dir of ["src", "backend/src", "backend/test", "shared", "scripts/ci", "test"]) {
      expect(paths).toContain(dir);
    }
  });

  test("backend/package.json has a lint script over its sources and tests", () => {
    const paths = biomeCheckPaths(readJson("backend/package.json").scripts.lint);
    expect(paths).toContain("src");
    expect(paths).toContain("test");
  });

  test("lint:fix and format cover the same directories as lint", () => {
    const scripts = readJson("package.json").scripts;
    const lint = biomeCheckPaths(scripts.lint).sort();
    expect(biomeCheckPaths(scripts["lint:fix"]).sort()).toEqual(lint);
    const format = (scripts.format as string).trim().split(/\s+/);
    expect(format.slice(0, 2)).toEqual(["biome", "format"]);
    const formatPaths = format
      .slice(2)
      .filter((w) => !w.startsWith("-"))
      .map((w) => w.replace(/\/+$/, ""))
      .sort();
    expect(formatPaths).toEqual(lint);
  });

  test("the test workflow's lint job and the deploy gate run the root lint script", () => {
    expect(jobRuns("test.yml", "lint")).toContain("bun run lint");
    expect(jobRuns("deploy-backend.yml", "test-gate-static")).toContain("bun run lint");
  });

  test("noDelete is relaxed only in the test directories", () => {
    const biome = readJson("biome.json");
    expect(biome.linter.rules.performance?.noDelete).toBeUndefined();
    const relaxing = (biome.overrides ?? []).filter(
      (o: { linter?: { rules?: { performance?: { noDelete?: string } } } }) =>
        o.linter?.rules?.performance?.noDelete === "off",
    );
    expect(relaxing).toHaveLength(1);
    expect([...relaxing[0].include].sort()).toEqual(["backend/test/**", "test/**"]);
  });
});
