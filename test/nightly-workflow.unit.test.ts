/**
 * The nightly full suite runs as a matrix of shards, and a night that does not finish green
 * files the tracking issue (#1438).
 *
 * The single nightly job ran every file in one bun process under a 50-minute limit; from
 * 2026-10-28 nearly every night hit the limit and was cancelled, and the issue step ran only on
 * `failure()`, so a cancelled night filed nothing and the alarm was silent for five weeks. Now a
 * `nightly-shard` matrix splits the same file list with `bun test --shard`, and a gate job named
 * like the old check needs the matrix, runs `if: always()`, files or refreshes the issue when the
 * matrix result is anything but `success`, and then fails.
 *
 * This file parses `.github/workflows/nightly-tests.yml` and pins that shape, runs the shard
 * step's own file selection in bash against this checkout, and runs the gate's scripts in bash
 * with sample shard results. The gate's step conditions are evaluated with GitHub's rules for
 * the status functions (a condition with none gets an implicit `success() &&`), over the few
 * operators the workflow uses; an expression outside that grammar fails the test instead of
 * being guessed at.
 *
 * CI TIER: unit-pure. Offline: it reads files and runs bash on temporary files; it names no live
 * backend.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;
const WORKFLOW = ".github/workflows/nightly-tests.yml";
const TIMINGS = "test/nightly-timings.json";

interface Step {
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, unknown>;
}
interface Job {
  name?: string;
  permissions?: Record<string, string>;
  needs?: string | string[];
  if?: string;
  "timeout-minutes"?: number;
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: unknown[] } };
  env?: Record<string, unknown>;
  steps?: Step[];
}
interface Doc {
  concurrency?: { "cancel-in-progress"?: boolean };
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
}

const doc = () => parse(readFileSync(join(ROOT, WORKFLOW), "utf8")) as Doc;
const job = (id: string): Job => {
  const found = doc().jobs[id];
  if (!found) throw new Error(`${WORKFLOW} has no job "${id}"`);
  return found;
};
const stepNamed = (j: Job, name: string): Step => {
  const found = (j.steps ?? []).find((s) => s.name === name);
  if (!found) throw new Error(`no step named "${name}"`);
  return found;
};
const stepIndex = (j: Job, name: string) => (j.steps ?? []).findIndex((s) => s.name === name);
const shardStep = (): Step => {
  const runs = (job("nightly-shard").steps ?? []).filter((s) => s.run?.includes("bun test "));
  if (runs.length !== 1)
    throw new Error(`expected one step running bun test, found ${runs.length}`);
  return runs[0] as Step;
};

const ISSUE_STEP = "Open or refresh dev-health issue on failure";
const RESULTS_STEP = "Name each shard's result";
const FINAL_STEP = "Every shard must have succeeded";
const SHARD_RESULTS = ["success", "failure", "cancelled", "skipped"] as const;
type ShardResult = (typeof SHARD_RESULTS)[number];

/**
 * Evaluate a step's `if:` the way the runner does for the expressions this workflow uses:
 * `always()`, `success()`, `failure()`, `cancelled()`, `needs.<job>.result`, single-quoted
 * strings, `==`, `!=`, `!`, `&&`, `||` and parentheses. `priorFailed` says whether an earlier
 * step of the job failed; the run itself is not cancelled. A condition without a status
 * function is `success() && (...)`, as on GitHub. Anything else throws.
 */
function evaluateIf(
  expr: string | undefined,
  ctx: { needs: Record<string, string>; priorFailed: boolean },
): boolean {
  const source = (expr ?? "")
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, "$1")
    .trim();
  const withStatus =
    source === ""
      ? "success()"
      : /\b(?:always|success|failure|cancelled)\(\)/.test(source)
        ? source
        : `success() && (${source})`;
  const js = withStatus.replace(
    /always\(\)|success\(\)|failure\(\)|cancelled\(\)|needs\.([A-Za-z0-9_-]+)\.result|'([^']*)'|==|!=|&&|\|\||!|\(|\)|\s+|(.)/g,
    (m, needsJob: string | undefined, str: string | undefined, other: string | undefined) => {
      if (other !== undefined) throw new Error(`unsupported expression: ${expr}`);
      if (m === "always()") return "true";
      if (m === "success()") return String(!ctx.priorFailed);
      if (m === "failure()") return String(ctx.priorFailed);
      if (m === "cancelled()") return "false";
      if (needsJob !== undefined) {
        const value = ctx.needs[needsJob];
        if (value === undefined) throw new Error(`no result given for needs.${needsJob}`);
        return JSON.stringify(value);
      }
      if (str !== undefined) return JSON.stringify(str);
      if (m === "==") return "===";
      if (m === "!=") return "!==";
      return m;
    },
  );
  return Boolean(new Function(`return (${js});`)());
}

describe("the shard matrix", () => {
  test("covers 1..N in order with fail-fast off, and the gate's SHARD_TOTAL is that N", () => {
    const shards = job("nightly-shard");
    expect(shards.strategy?.["fail-fast"]).toBe(false);
    const list = shards.strategy?.matrix?.shard ?? [];
    expect(list.length).toBeGreaterThan(1);
    expect(list).toEqual(list.map((_, i) => i + 1));
    expect(String(job("nightly").env?.SHARD_TOTAL)).toBe(String(list.length));
    expect(shards.name).toBe("Full suite shard ${{ matrix.shard }}/${{ strategy.job-total }}");
  });

  test("every shard has a time limit, and the run does not cancel a night in progress", () => {
    const limit = job("nightly-shard")["timeout-minutes"] ?? 0;
    // At most the old single job's 50 minutes, and room for the expected 16-minute shard.
    expect(limit).toBeGreaterThanOrEqual(20);
    expect(limit).toBeLessThanOrEqual(50);
    expect(doc().concurrency?.["cancel-in-progress"]).toBe(false);
  });

  test("the slice comes from the job's position and the label must match it", () => {
    const step = shardStep();
    expect(step.env?.SHARD_INDEX).toBe("${{ strategy.job-index }}");
    expect(step.env?.SHARD_TOTAL).toBe("${{ strategy.job-total }}");
    expect(step.env?.SHARD_LABEL).toBe("${{ matrix.shard }}");
    expect(step.run).toContain("shard=$((SHARD_INDEX + 1))");
    expect(step.run).toContain('if [ "$shard" != "$SHARD_LABEL" ]; then');
  });

  test("every shard runs the same bun test flags, split by --shard and weighed by the table", () => {
    const run = shardStep().run ?? "";
    const lines = run
      .replace(/\\\n\s*/g, " ")
      .split("\n")
      .filter((l) => /^\s*bun test /.test(l));
    expect(lines).toHaveLength(1);
    const line = (lines[0] ?? "").trim();
    expect(line).toStartWith("bun test --retry=2 --timeout 30000 ");
    expect(line).toContain('--shard="$shard/$SHARD_TOTAL"');
    expect(line).toContain('--timings "$out/timings.json" --update-timings');
    expect(line).toContain('"${files[@]}"');
    expect(run).toContain(`cp ${TIMINGS} "$out/timings.json"`);
  });

  test("a shard that runs fewer files than it planned, or a list bun did not see, fails", () => {
    const run = shardStep().run ?? "";
    expect(run).toContain("set -euo pipefail");
    expect(run).toContain('[ "$ran" != "$planned" ]');
    expect(run).toContain('[ "$discovered" != "${#files[@]}" ]');
    expect(run).toContain('[ "$ran" -lt 1 ] || [ "$tests" -lt 1 ]');
    expect(run).toContain(
      'if [ ${#files[@]} -eq 0 ]; then echo "No test files matched" >&2; exit 1; fi',
    );
  });

  test("the timings table is the format bun reads, with a positive duration per file", () => {
    const table = JSON.parse(readFileSync(join(ROOT, TIMINGS), "utf8")) as {
      version: unknown;
      files: Record<string, unknown>;
    };
    expect(table.version).toBe(1);
    const entries = Object.entries(table.files);
    expect(entries.length).toBeGreaterThan(500);
    for (const [path, ms] of entries) {
      expect(Number.isInteger(ms) && (ms as number) > 0, `${path}: ${String(ms)}`).toBe(true);
    }
  });
});

describe("the file selection, run in bash against this checkout", () => {
  // The shard step's own selection, from `shopt -s nullglob` to the empty-list guard, run as
  // the workflow writes it, then compared with a listing made here without bash.
  const selection = () => {
    const run = shardStep().run ?? "";
    const start = run.indexOf("shopt -s nullglob");
    const guard = "if [ ${#files[@]} -eq 0 ]";
    const end = run.indexOf(guard);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return `${run.slice(start, run.indexOf("\n", end))}\nprintf '%s\\n' "\${files[@]}"\n`;
  };
  const expected = () =>
    ["test", "backend/test", "backend/test/helpers"]
      .flatMap((dir) =>
        readdirSync(join(ROOT, dir))
          .filter((f) => f.endsWith(".test.ts"))
          .map((f) => `${dir}/${f}`),
      )
      .filter((p) => !/(^|\/)(e2e-upload|e2e-sandbox)\.test\.ts$/.test(p))
      .sort();

  test("selects every test file of the three directories except the two e2e suites", () => {
    const r = Bun.spawnSync(["bash", "-c", `set -euo pipefail\n${selection()}`], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" },
    });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const out = r.stdout.toString();
    const selected = out
      .split("\n")
      .filter((l) => l.endsWith(".test.ts") && !l.startsWith("Skipping"))
      .sort();
    expect(selected.length).toBeGreaterThan(1000);
    expect(selected).toEqual(expected());
    expect(out).toContain("Skipping e2e-upload.test.ts");
    expect(out).toContain("Skipping e2e-sandbox.test.ts");
    // One `basename` process per file: about 1300 of them, seconds on a laptop.
  }, 60_000);
});

describe("the gate", () => {
  test("keeps the check name, needs the matrix and runs whatever the shards did", () => {
    const gate = job("nightly");
    expect(gate.name).toBe("Full suite against dev");
    const needs = Array.isArray(gate.needs) ? gate.needs : [gate.needs];
    expect(needs).toContain("nightly-shard");
    expect(gate.if).toBe("always()");
    expect(String(gate.env?.SHARDS_RESULT)).toBe("${{ needs.nightly-shard.result }}");
    // The job list it reads needs `actions: read`; the issue it files needs `issues: write`.
    expect(gate.permissions).toEqual({ contents: "read", issues: "write", actions: "read" });
  });

  test("the shards, which run every test with a token in .git/config, get only read contents", () => {
    // Neither write to issues nor read of the run's jobs reaches a shard, from its own block or
    // from the workflow's.
    expect(doc().permissions).toEqual({ contents: "read" });
    expect(job("nightly-shard").permissions).toEqual({ contents: "read" });
  });

  test("the issue step comes before the failing step, so its condition is not read off it", () => {
    const gate = job("nightly");
    expect(stepIndex(gate, RESULTS_STEP)).toBeGreaterThanOrEqual(0);
    expect(stepIndex(gate, ISSUE_STEP)).toBeGreaterThan(stepIndex(gate, RESULTS_STEP));
    expect(stepIndex(gate, FINAL_STEP)).toBeGreaterThan(stepIndex(gate, ISSUE_STEP));
  });

  test.each(SHARD_RESULTS.map((r) => [r]))(
    "a %s matrix reaches the issue step exactly when it is not success",
    (result) => {
      const gate = job("nightly");
      const ctx = { needs: { "nightly-shard": result }, priorFailed: false };
      // The gate job itself runs for every result.
      expect(evaluateIf(gate.if, ctx)).toBe(true);
      expect(evaluateIf(stepNamed(gate, RESULTS_STEP).if, ctx)).toBe(true);
      expect(evaluateIf(stepNamed(gate, ISSUE_STEP).if, ctx), `issue step on ${result}`).toBe(
        result !== "success",
      );
      expect(evaluateIf(stepNamed(gate, FINAL_STEP).if, ctx)).toBe(true);
    },
  );

  test("the evaluator reads the old condition as the gap it was", () => {
    // `if: failure()` with no earlier failed step: a cancelled night filed nothing.
    const ctx = { needs: { "nightly-shard": "cancelled" }, priorFailed: false };
    expect(evaluateIf("failure()", ctx)).toBe(false);
    expect(evaluateIf("always() && needs.nightly-shard.result != 'success'", ctx)).toBe(true);
    expect(() => evaluateIf("contains(needs.*.result, 'failure')", ctx)).toThrow();
  });

  test("the issue step keeps its bounded retry and files with the run's results", () => {
    const run = stepNamed(job("nightly"), ISSUE_STEP).run ?? "";
    expect(run).toMatch(/EXISTING=\$\(retry gh issue list /);
    expect(run).toContain('SHARD_RESULTS="$RUNNER_TEMP/shard-results.md"');
    expect(run).toContain('echo "$SHARD_TABLE"');
    expect(run).toContain("${SHARDS_RESULT}");
  });

  describe("its scripts, run in bash with sample shard results", () => {
    let dir = "";
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "nightly-gate-"));
    });
    afterAll(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Run the results step and the final step in a fresh RUNNER_TEMP, with the job list the
     * first step would have written. Returns the table, each step's exit status, and whether
     * the issue step's own condition lets it run in between.
     */
    const runGate = (name: string, matrix: ShardResult, jobs: [string, string][] | null) => {
      const temp = mkdtempSync(join(dir, `${name}-`));
      const summary = join(temp, "summary.md");
      writeFileSync(summary, "");
      if (jobs) {
        writeFileSync(join(temp, "shard-jobs.tsv"), jobs.map(([n, r]) => `${n}\t${r}\n`).join(""));
      }
      const gate = job("nightly");
      const env = {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        RUNNER_TEMP: temp,
        GITHUB_STEP_SUMMARY: summary,
        SHARD_TOTAL: String(gate.env?.SHARD_TOTAL),
        SHARDS_RESULT: matrix,
      };
      const step = (stepName: string) =>
        Bun.spawnSync(["bash", "-e", "-c", stepNamed(gate, stepName).run ?? ""], { env });
      const results = step(RESULTS_STEP);
      const reachesIssue = evaluateIf(stepNamed(gate, ISSUE_STEP).if, {
        needs: { "nightly-shard": matrix },
        priorFailed: results.exitCode !== 0,
      });
      const final = step(FINAL_STEP);
      let table = "";
      try {
        table = readFileSync(join(temp, "shard-results.md"), "utf8");
      } catch {
        table = "";
      }
      return {
        resultsStatus: results.exitCode,
        resultsErr: results.stderr.toString(),
        table,
        summary: readFileSync(summary, "utf8"),
        reachesIssue,
        finalStatus: final.exitCode,
        finalOut: `${final.stdout.toString()}${final.stderr.toString()}`,
      };
    };
    const total = () => Number(job("nightly").env?.SHARD_TOTAL);
    const shardJobs = (result: (i: number) => string): [string, string][] => [
      ...Array.from({ length: total() }, (_, k): [string, string] => [
        `Full suite shard ${k + 1}/${total()}`,
        result(k + 1),
      ]),
      ["Full suite against dev", "in_progress"],
    ];

    test("all shards green: files nothing and exits 0", () => {
      const r = runGate(
        "green",
        "success",
        shardJobs(() => "success"),
      );
      expect(r.resultsStatus, r.resultsErr).toBe(0);
      expect(r.reachesIssue).toBe(false);
      expect(r.finalStatus, r.finalOut).toBe(0);
      for (let i = 1; i <= total(); i++) expect(r.table).toContain(`| ${i}/${total()} | success |`);
    });

    test("one cancelled shard: reaches the issue step, names that shard, and exits non-zero", () => {
      const r = runGate(
        "cancelled",
        "cancelled",
        shardJobs((i) => (i === 3 ? "cancelled" : "success")),
      );
      expect(r.resultsStatus, r.resultsErr).toBe(0);
      expect(r.reachesIssue).toBe(true);
      expect(r.finalStatus).not.toBe(0);
      expect(r.finalOut).toContain("nightly-shard finished as 'cancelled', not 'success'");
      expect(r.table).toContain(`| 3/${total()} | cancelled |`);
      expect(r.table).toContain(`| 1/${total()} | success |`);
      expect(r.summary).toContain("Shard matrix: `cancelled`");
    });

    test("one failed shard: reaches the issue step and exits non-zero", () => {
      const r = runGate(
        "failed",
        "failure",
        shardJobs((i) => (i === 1 ? "failure" : "success")),
      );
      expect(r.reachesIssue).toBe(true);
      expect(r.finalStatus).not.toBe(0);
      expect(r.table).toContain(`| 1/${total()} | failure |`);
    });

    test("a skipped matrix and an unreadable job list: still alerts, and says what it lacks", () => {
      const r = runGate("skipped", "skipped", null);
      expect(r.resultsStatus, r.resultsErr).toBe(0);
      expect(r.reachesIssue).toBe(true);
      expect(r.finalStatus).not.toBe(0);
      for (let i = 1; i <= total(); i++) {
        expect(r.table).toContain(`| ${i}/${total()} | not listed (never ran`);
      }
    });

    test("a shard missing from the job list is named as not listed", () => {
      const jobs = shardJobs(() => "success").filter(
        ([n]) => n !== `Full suite shard 2/${total()}`,
      );
      const r = runGate("missing", "failure", jobs);
      expect(r.table).toContain(`| 2/${total()} | not listed (never ran`);
      expect(r.table).toContain(`| 4/${total()} | success |`);
    });
  });
});
