/**
 * Two CI fences in test.yml, read from the files on disk.
 *
 *   - THE SECOND GIT-ANNEX LEG (#2688). `annex-gate` installs a git-annex that has the
 *     unverified-remote gate from a pinned, SHA256-checked package, runs every test file that
 *     probes the gate, and fails when any test skips. A test file that probes the gate and is
 *     missing from its list would skip on every other leg and run nowhere.
 *   - THE LIVE JOBS WAIT FOR THE DEV DEPLOY (#1798). On a push to dev, `api-test`, the
 *     `integration-dev` shards and `zenodo-sandbox-test` need `wait-for-dev-deploy`, which
 *     waits for the auto-bump-dev.yml run of the same commit to finish its dev deploy; on a
 *     pull request or an epic-branch push the wait is skipped and the live jobs still run.
 *
 * CI TIER: unit-pure. Offline: it reads files and parses YAML.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const WAIT_SCRIPT = "scripts/ci/wait-for-dev-deploy.sh";
const WAIT_JOB = "wait-for-dev-deploy";
const LIVE_JOBS = ["api-test", "integration-dev-shard", "integration-dev", "zenodo-sandbox-test"];

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
};
type Job = {
  needs?: string | string[];
  if?: string;
  uses?: string;
  "timeout-minutes"?: number;
  env?: Record<string, string>;
  permissions?: Record<string, string>;
  steps?: Step[];
};
type Workflow = { jobs: Record<string, Job> };

const load = (name: string) => parse(readFileSync(join(WORKFLOWS, name), "utf8")) as Workflow;
const testYml = load("test.yml");
const needsOf = (job: Job) => (Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : []);
const runOf = (job: Job) => (job.steps ?? []).map((s) => s.run ?? "").join("\n");

/** `a.b.c` style version strings compared numerically, part by part. */
function versionAtLeast(version: string, floor: string): boolean {
  const a = version.split(".").map(Number);
  const b = floor.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** The test files `annex-gate` runs, from its `files=( ... )` block. */
function gateFiles(job: Job): string[] {
  const block = runOf(job).match(/files=\(\n([\s\S]*?)\n\s*\)/);
  if (!block) throw new Error("annex-gate has no files=( ... ) block");
  return block[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Test files that ask git-annex whether it has the gate (`git annex verifyremote --help`). */
function filesProbingTheGate(): string[] {
  const out: string[] = [];
  for (const dir of ["test", "backend/test"]) {
    for (const name of readdirSync(join(ROOT, dir))) {
      if (!name.endsWith(".test.ts")) continue;
      const path = `${dir}/${name}`;
      if (/\[\s*"git",\s*"annex",\s*"verifyremote"/.test(readFileSync(join(ROOT, path), "utf8"))) {
        out.push(path);
      }
    }
  }
  return out.sort();
}

describe("annex-gate: the gate tests run on a git-annex that has the gate", () => {
  const job = testYml.jobs["annex-gate"];

  test("the job exists, is path-filtered by `changes` and has a timeout", () => {
    expect(job).toBeDefined();
    expect(needsOf(job)).toEqual(["changes"]);
    expect(job.if).toContain("needs.changes.outputs.");
    expect(job["timeout-minutes"]).toBeGreaterThan(0);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(20);
  });

  test("it runs on a backend change and installs backend's packages before the tests", () => {
    // exemplar-clone and import-prepare-pin import backend/src (CI run 47295627144 failed on
    // "Cannot find module '@hono/zod-validator'" without this install).
    expect(job.if).toContain("needs.changes.outputs.backend == 'true'");
    const steps = job.steps ?? [];
    const install = steps.findIndex((s) => s.run?.trim() === "cd backend && bun install");
    const tests = steps.findIndex((s) => s.run?.includes('bun test "${files[@]}"'));
    expect(install).toBeGreaterThan(-1);
    expect(tests).toBeGreaterThan(install);
  });

  test("it pins a release with the gate (10.20261113 or later) and a SHA256", () => {
    const version = String(job.env?.GIT_ANNEX_VERSION);
    expect(versionAtLeast(version, "10.20261113")).toBe(true);
    expect(job.env?.GIT_ANNEX_DEB_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the package is hashed before dpkg installs it", () => {
    const run = runOf(job);
    const check = run.indexOf("sha256sum -c -");
    const install = run.indexOf("dpkg -i");
    expect(run).toContain("$GIT_ANNEX_DEB_SHA256");
    expect(check).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(check);
    expect(run).toContain("releases/download/${GIT_ANNEX_VERSION}/");
  });

  test("the scan finds the gate's test files (a scan that matches nothing passes everything)", () => {
    expect(filesProbingTheGate()).toContain("test/git-annex-unverified-remote.test.ts");
    expect(filesProbingTheGate()).toContain("test/download-unverified-remote.test.ts");
  });

  test("it runs the two exemplar tests, which drive the remote check but do not probe the gate", () => {
    // The scan above cannot see these: they call no `verifyremote`, so they are named here.
    const listed = gateFiles(job);
    expect(listed).toContain("test/exemplar-clone.test.ts");
    expect(listed).toContain("test/exemplar-prepare-retry.test.ts");
  });

  test("it runs every test file that probes the gate, and each listed file exists", () => {
    const listed = gateFiles(job);
    for (const file of filesProbingTheGate()) expect(listed).toContain(file);
    for (const file of listed) expect(() => readFileSync(join(ROOT, file))).not.toThrow();
  });

  test("the step holds its skip, pass and file-count checks (test/ci-annex-gate-step.test.ts runs them)", () => {
    const run = runOf(job);
    expect(run).toContain("(skip|todo)");
    expect(run).toContain('[ "$skipped" != "0" ]');
    expect(run).toContain('[ "$passed" != "$tests" ]');
    expect(run).toContain('[ "$ran" != "${#files[@]}" ]');
  });
});

describe("the live jobs start after this push's dev deploy", () => {
  const wait = testYml.jobs[WAIT_JOB];

  test("the wait runs only on a push to dev, so pull requests and epic branches skip it", () => {
    expect(wait).toBeDefined();
    // Both terms lead a top-level conjunction, so a pull request run or a push to any other
    // branch makes the whole condition false.
    expect(wait.if).toStartWith(
      "github.event_name == 'push' && github.ref == 'refs/heads/dev' && (",
    );
    expect(wait.if?.endsWith(")")).toBe(true);
  });

  test("it runs the wait script with a read-only Actions token and a hard stop above 20 minutes", () => {
    expect(runOf(wait).trim()).toBe(WAIT_SCRIPT);
    expect(wait.permissions).toEqual({ actions: "read", contents: "read" });
    expect(wait["timeout-minutes"]).toBeGreaterThan(20);
    expect(wait["timeout-minutes"]).toBeLessThanOrEqual(30);
    const env = (wait.steps ?? []).find((s) => s.run?.trim() === WAIT_SCRIPT)?.env ?? {};
    expect(env.COMMIT_SHA).toBe("${{ github.sha }}");
  });

  test.each(LIVE_JOBS)("%s needs the wait and still runs when it is skipped", (name) => {
    const job = testYml.jobs[name];
    expect(needsOf(job)).toContain(WAIT_JOB);
    expect(needsOf(job)).toContain("changes");
    // Without a status function a job whose need was skipped is skipped too, which would turn
    // every pull request's live jobs off.
    expect(job.if).toMatch(/!cancelled\(\)|always\(\)/);
    // The wait fails open: no live job may demand that it succeeded.
    expect(job.if).not.toContain(`needs.${WAIT_JOB}.result`);
  });

  test("the script waits 20 minutes at most and gives up looking for the run after 3", () => {
    const script = readFileSync(join(ROOT, WAIT_SCRIPT), "utf8");
    expect(script).toContain('WAIT_LIMIT="${WAIT_LIMIT:-1200}"');
    expect(script).toContain('FIND_LIMIT="${FIND_LIMIT:-180}"');
    expect(script).toContain('--commit "$COMMIT_SHA"');
  });

  test("the run and job it waits for are the ones that deploy dev", () => {
    const script = readFileSync(join(ROOT, WAIT_SCRIPT), "utf8");
    const workflow = script.match(/^WORKFLOW="([^"]+)"$/m)?.[1];
    const deployJob = script.match(/^DEPLOY_JOB="([^"]+)"$/m)?.[1];
    expect(workflow).toBe("auto-bump-dev.yml");
    // A reusable workflow's job is named `<caller job> / <callee job>` in the run.
    const [caller, callee] = (deployJob ?? "").split(" / ");
    const bump = load(String(workflow));
    expect(bump.jobs[caller]?.uses).toBe("./.github/workflows/deploy-backend.yml");
    expect(load("deploy-backend.yml").jobs[callee]).toBeDefined();
    expect(callee).toBe("deploy-dev");
  });
});
