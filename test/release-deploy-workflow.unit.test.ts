/**
 * CI TIER: unit-pure. Pin the GitHub workflow contract around the release planner.
 */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

interface Step {
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
}

interface Job {
  "timeout-minutes"?: number;
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
  uses?: string;
}

function workflow(file: string): Record<string, Job> {
  return parse(readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), "utf8"))
    .jobs;
}

const deploy = workflow("deploy-backend");
const detect = deploy["detect-environment"];
const step = (id: string) => detect?.steps?.find((s) => s.id === id);

test("only a production deploy with a successful or proven reused gate is eligible", () => {
  expect(deploy["deploy-production"]?.if).toBe(
    "!cancelled() && needs.detect-environment.outputs.environment == 'production' " +
      "&& (needs.test-gate.result == 'success'\n" +
      "    || (needs.test-gate.result == 'skipped' && needs.detect-environment.outputs.gate_reused == 'true'))",
  );
  expect(detect?.outputs?.gate_reused).toBe("${{ steps.reuse.outputs.gate_reused }}");
});

test("both planner modes run only for an unoverridden push to main", () => {
  const push = "github.event_name == 'push' && github.ref == 'refs/heads/main' && inputs.sha == ''";
  expect(step("merge-plan")?.if).toBe(`${push} && steps.push.outputs.auto_bump == 'false'`);
  expect(step("reuse")?.if).toBe(
    `${push} && steps.detect.outputs.environment == 'production' && steps.push.outputs.auto_bump == 'true'`,
  );
  expect(step("merge-plan")?.run).toBe(
    'bash scripts/ci/release-deploy-plan.sh merge >> "$GITHUB_OUTPUT"',
  );
  expect(step("reuse")?.run).toBe(
    'bash scripts/ci/release-deploy-plan.sh strip >> "$GITHUB_OUTPUT"',
  );
  expect(step("reuse")?.env?.BEFORE).toBe("${{ github.event.before }}");
  expect(step("detect")?.env?.DEPLOY).toBe("${{ steps.merge-plan.outputs.deploy }}");
  expect(detect?.["timeout-minutes"]).toBe(15);
});

test.each(["", "true", "false"])("detect handles a main push with deploy=%j", (decision) => {
  const dir = mkdtempSync(join(tmpdir(), "nemar-release-workflow-"));
  const output = join(dir, "output");
  const sha = "e".repeat(40);
  try {
    const run = Bun.spawnSync(["/bin/bash", "-eo", "pipefail", "-c", step("detect")?.run ?? ""], {
      env: {
        PATH: "/usr/bin:/bin",
        EVENT: "push",
        REF: "refs/heads/main",
        INPUT_SHA: "",
        DEPLOY: decision,
        GITHUB_SHA: sha,
        GITHUB_OUTPUT: output,
      },
    });
    expect(run.exitCode).toBe(0);
    if (decision === "false") {
      expect(existsSync(output)).toBe(false);
    } else {
      expect(readFileSync(output, "utf8")).toBe(`environment=production\nsha=${sha}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a successful e2e-upload in a Tests PR run requires a same-repo PR into main", () => {
  expect(workflow("test")["e2e-upload"]?.if?.trim().replace(/\s+/g, " ")).toBe(
    "( (github.event_name == 'push' && github.ref == 'refs/heads/main') || " +
      "( github.event_name == 'pull_request' && github.event.pull_request.base.ref == 'main' && " +
      "github.event.pull_request.head.repo.full_name == github.repository ) ) && " +
      "(needs.changes.outputs.backend == 'true' || needs.changes.outputs.tests == 'true' || " +
      "needs.changes.outputs.cli == 'true')",
  );
});

test("auto-bump-dev grants both permissions used by the reusable deploy workflow", () => {
  const caller = workflow("auto-bump-dev").deploy;
  expect(caller?.uses).toBe("./.github/workflows/deploy-backend.yml");
  expect(detect?.permissions).toEqual({ actions: "read", contents: "read" });
  expect(caller?.permissions).toEqual(detect?.permissions);
});
