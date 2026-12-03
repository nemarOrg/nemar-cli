/**
 * The test type-check ratchet (#1444).
 *
 * The test trees are not type-checked as a whole: most test files carry unrelated type errors,
 * and `bun-types` and `@cloudflare/workers-types` disagree about globals inside backend/src. So
 * `tsconfig.test.json` (root tests, `bun-types`) and `backend/tsconfig.test.json` (backend tests,
 * both type sets) each list, explicitly, the test files that compile clean, and `bun run
 * typecheck` and the CI lint job check them. These tests keep each list sorted, free of
 * duplicates and of missing files, inside its own tree, and at least as long as it was: a file
 * leaves a list only by being deleted, never to make a gate pass.
 *
 * CI TIER: unit-pure. Offline: it reads the configs, package.json and the workflow from disk.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = join(import.meta.dir, "..");

type Ratchet = {
  config: string;
  /** Directory the config's `files` are relative to. */
  base: string;
  /** Prefix every listed file must have, relative to `base`. */
  tree: string;
  /** The list's length when it was last raised. Raise it when you add files; never lower it. */
  floor: number;
  types: string[];
};

const RATCHETS: Ratchet[] = [
  { config: "tsconfig.test.json", base: "", tree: "test/", floor: 416, types: [] },
  {
    config: "backend/tsconfig.test.json",
    base: "backend",
    tree: "test/",
    floor: 144,
    types: ["@cloudflare/workers-types", "bun-types"],
  },
];

type TsConfig = {
  extends?: string;
  include?: string[];
  files?: string[];
  compilerOptions?: { types?: string[] };
};

const readJson = <T>(path: string): T => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as T;

describe.each(RATCHETS)("$config", (ratchet) => {
  const config = readJson<TsConfig>(ratchet.config);
  const files = config.files ?? [];

  test("extends its tree's base config and adds no glob", () => {
    expect(config.extends).toBe("./tsconfig.json");
    expect(config.include).toEqual([]);
    if (ratchet.types.length > 0) expect(config.compilerOptions?.types).toEqual(ratchet.types);
  });

  test("lists at least as many files as at its last raise", () => {
    expect(files.length).toBeGreaterThanOrEqual(ratchet.floor);
  });

  test("is sorted and has no duplicates", () => {
    expect(files).toEqual([...new Set(files)].sort());
  });

  test("names only existing test files inside its own tree", () => {
    const wrong = files.filter(
      (f) =>
        !f.startsWith(ratchet.tree) ||
        !f.endsWith(".ts") ||
        !existsSync(join(ROOT, ratchet.base, f)),
    );
    expect(wrong).toEqual([]);
  });
});

describe("the ratchet is checked", () => {
  test("bun run typecheck checks both lists and runs the import check", () => {
    const script = readJson<{ scripts: Record<string, string> }>("package.json").scripts.typecheck;
    const commands = script.split("&&").map((c) => c.trim());
    expect(commands).toContain("tsc --noEmit -p tsconfig.test.json");
    expect(commands).toContain("tsc --noEmit -p backend/tsconfig.test.json");
    expect(commands).toContain("bun run scripts/ci/test-import-check.ts");
  });

  test("the CI lint job checks both lists and runs the import check, unconditionally", () => {
    type Step = { run?: string; if?: unknown; "continue-on-error"?: unknown };
    const workflow = parse(readFileSync(join(ROOT, ".github/workflows/test.yml"), "utf8")) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    const steps = workflow.jobs.lint.steps;
    const lines = steps
      .filter((s) => s.if === undefined && s["continue-on-error"] === undefined)
      .flatMap((s) => (s.run ?? "").split("\n").map((l) => l.trim()));
    expect(lines).toContain("bun run tsc --noEmit -p tsconfig.test.json");
    expect(lines).toContain("bun run tsc --noEmit -p backend/tsconfig.test.json");
    expect(lines).toContain("bun run scripts/ci/test-import-check.ts");
    const backendInstall = steps.findIndex(
      (s) =>
        (s as { "working-directory"?: string })["working-directory"] === "backend" &&
        s.run === "bun install",
    );
    const backendCheck = steps.findIndex((s) =>
      (s.run ?? "").includes("backend/tsconfig.test.json"),
    );
    expect(backendInstall).toBeGreaterThanOrEqual(0);
    expect(backendInstall).toBeLessThan(backendCheck);
  });
});
