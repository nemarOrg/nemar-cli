/**
 * CI TIER: process (it runs the Biome binary as a child process).
 *
 * Which directories CI lints (#1890, #936).
 *
 * `bun run lint` once read only `src/`, so backend, shared, scripts and the tests were
 * never Biome-checked in CI, and backend/package.json had no `lint` script at all.
 * These tests pin the widened coverage: the root script names every directory with no
 * flag that could weaken it, the backend script exists, both workflows that gate on lint
 * run the root script unconditionally, nothing in biome.json ignores or disables a linted
 * directory, and the one rule relaxed for tests stays scoped to the test directories.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";

const ROOT = join(import.meta.dir, "..");
const LINTED = [
  "src",
  "backend/src",
  "backend/scripts",
  "backend/test",
  "shared",
  "scripts",
  "test",
];
const TEST_DIRS = ["test", "backend/test"];

const readJson = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** Splits a `biome <command> ...` script into its flags and its paths (no trailing slash). */
function biomeArgs(script: string | undefined, command: string) {
  expect(script).toBeDefined();
  const words = (script as string).trim().split(/\s+/);
  expect(words.slice(0, 2)).toEqual(["biome", command]);
  const rest = words.slice(2);
  return {
    flags: rest.filter((w) => w.startsWith("-")),
    paths: rest.filter((w) => !w.startsWith("-")).map((w) => w.replace(/\/+$/, "")),
  };
}

type Step = { name?: string; run?: string; if?: unknown; "continue-on-error"?: unknown };
type Job = { steps?: Step[]; "continue-on-error"?: unknown };
type Workflow = { jobs: Record<string, Job> };

function lintStep(workflow: string, jobName: string): { job: Job; step: Step } {
  const parsed = parse(readFileSync(join(ROOT, ".github/workflows", workflow), "utf8")) as Workflow;
  const job = parsed.jobs[jobName];
  expect(job?.steps).toBeDefined();
  const steps = (job.steps as Step[]).filter((s) => (s.run ?? "").trim() === "bun run lint");
  expect(steps).toHaveLength(1);
  return { job, step: steps[0] };
}

type Rules = Record<string, Record<string, unknown> | undefined>;
type Override = {
  include?: string[];
  linter?: { enabled?: boolean; rules?: Rules };
  formatter?: { enabled?: boolean };
};
const biome = readJson("biome.json") as {
  linter: { enabled?: boolean; rules: Rules };
  formatter?: { enabled?: boolean };
  files?: { ignore?: string[] };
  overrides?: Override[];
};
const overrides = biome.overrides ?? [];

describe("lint coverage", () => {
  test("the root lint script checks every source, script and test directory, with no flags", () => {
    const { flags, paths } = biomeArgs(readJson("package.json").scripts.lint, "check");
    expect(flags).toEqual([]);
    expect([...paths].sort()).toEqual([...LINTED].sort());
  });

  test("backend/package.json lints its sources, scripts and tests, with no flags", () => {
    const { flags, paths } = biomeArgs(readJson("backend/package.json").scripts.lint, "check");
    expect(flags).toEqual([]);
    expect([...paths].sort()).toEqual(["scripts", "src", "test"]);
  });

  test("lint:fix and format cover the same directories as lint", () => {
    const scripts = readJson("package.json").scripts;
    const fix = biomeArgs(scripts["lint:fix"], "check");
    expect(fix.flags).toEqual(["--fix"]);
    expect([...fix.paths].sort()).toEqual([...LINTED].sort());
    const format = biomeArgs(scripts.format, "format");
    expect(format.flags).toEqual(["--write"]);
    expect([...format.paths].sort()).toEqual([...LINTED].sort());
  });

  test("the test workflow's lint job and the deploy gate run the root lint script unconditionally", () => {
    for (const [workflow, job] of [
      ["test.yml", "lint"],
      ["deploy-backend.yml", "test-gate-static"],
    ]) {
      const found = lintStep(workflow, job);
      expect(found.step.if).toBeUndefined();
      expect(found.step["continue-on-error"]).toBeUndefined();
      expect(found.job["continue-on-error"]).toBeUndefined();
    }
  });

  test("biome.json neither ignores nor disables a linted directory", () => {
    expect(biome.linter.enabled).not.toBe(false);
    expect(biome.formatter?.enabled).not.toBe(false);
    // An allowlist, not a pattern check: Biome 1.9 matches a glob at any depth, so any new
    // entry can hide part of a linted directory. test/neurobagel/** holds vendored fixtures
    // and goldens and was ignored before #1890.
    expect(biome.files?.ignore).toEqual([
      "node_modules",
      "dist",
      "*.json",
      "*.jsonld",
      "test/neurobagel/**",
    ]);
    for (const o of overrides) {
      expect(o.linter?.enabled).not.toBe(false);
      expect(o.formatter?.enabled).not.toBe(false);
    }
  });

  test("noUndeclaredVariables is an error everywhere", () => {
    expect(biome.linter.rules.correctness?.noUndeclaredVariables).toBe("error");
    for (const o of overrides) {
      expect(o.linter?.rules?.correctness?.noUndeclaredVariables).toBeUndefined();
    }
  });

  test("noDelete is off only in the test directories, never under src, shared or scripts", () => {
    expect(biome.linter.rules.performance?.noDelete).toBeUndefined();
    const setting = (o: Override) => o.linter?.rules?.performance?.noDelete;
    const off = overrides.findIndex((o) => setting(o) === "off");
    const on = overrides.findIndex((o) => setting(o) === "error");
    expect(overrides.filter((o) => setting(o) !== undefined)).toHaveLength(2);
    expect([...(overrides[off].include ?? [])].sort()).toEqual(
      [...TEST_DIRS.map((d) => `${d}/**`)].sort(),
    );
    // Biome 1.9 matches an include glob at any depth, so "test/**" alone also exempts
    // src/test/x.ts; the later override turns the rule back on for every non-test root.
    expect(on).toBeGreaterThan(off);
    expect([...(overrides[on].include ?? [])].sort()).toEqual([
      "scripts/**",
      "shared/**",
      "src/**",
    ]);
  });
});

describe("noDelete scoping, measured with Biome", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nemar-lint-coverage-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const fixtures = [
    "test/x.ts",
    "test/sub/test/x.ts",
    "backend/test/x.ts",
    "src/test/x.ts",
    "backend/src/test/x.ts",
    "shared/test/x.ts",
    "scripts/test/x.ts",
    "backend/scripts/test/x.ts",
  ];
  writeFileSync(join(scratch, "biome.json"), readFileSync(join(ROOT, "biome.json")));
  for (const f of fixtures) {
    mkdirSync(join(scratch, dirname(f)), { recursive: true });
    writeFileSync(
      join(scratch, f),
      "const o: { a?: number } = { a: 1 };\ndelete o.a;\nexport { o };\n",
    );
  }

  const flagged = (cwd: string, paths: string[]): string[] => {
    const proc = Bun.spawnSync(
      [
        process.execPath,
        join(ROOT, "node_modules/@biomejs/biome/bin/biome"),
        "lint",
        "--reporter=github",
        ...paths,
      ],
      { cwd, env: { PATH: dirname(process.execPath) } },
    );
    const out = proc.stdout.toString();
    return [...out.matchAll(/noDelete,file=([^,]+),/g)].map((m) => m[1]).sort();
  };

  test("from the repository root", () => {
    expect(flagged(scratch, ["src", "test", "backend", "shared", "scripts"])).toEqual([
      "backend/scripts/test/x.ts",
      "backend/src/test/x.ts",
      "scripts/test/x.ts",
      "shared/test/x.ts",
      "src/test/x.ts",
    ]);
  });

  test("from backend/, as `cd backend && bun run lint` runs it", () => {
    expect(flagged(join(scratch, "backend"), ["src", "scripts", "test"])).toEqual([
      "scripts/test/x.ts",
      "src/test/x.ts",
    ]);
  });
});
