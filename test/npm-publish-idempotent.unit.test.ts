/**
 * A rerun of the npm publish is a no-op when its version is already on the registry.
 *
 * GitHub can record a publish job cancelled after `npm publish` succeeded (run 47240621186
 * logged its last step at 01:08:07 and was marked cancelled at 01:20:58), and a rerun then
 * failed with npm's E403 "cannot publish over the previously published versions" (run
 * 47240966647). The "Publish to npm" step of `.github/workflows/npm-publish.yml` now asks the
 * registry first and acts on three answers: present (200) skips, absent (404) publishes, and
 * anything else fails, because an unavailable registry is never read as "published".
 *
 * The step's real script is sliced from the workflow and run by bash the way Actions runs it
 * (`bash --noprofile --norc -eo pipefail`), with PATH stand-ins for `curl` and `npm` only:
 * each records its arguments, and `curl` answers from a scripted list of statuses.
 *
 * CI TIER: unit-pure. It reads the workflow from disk and runs bash with stand-ins; it names
 * no live backend and touches no network.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;

interface Step {
  name?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  run?: string;
}

const workflow = parse(readFileSync(join(ROOT, ".github/workflows/npm-publish.yml"), "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};
const publish = workflow.jobs.publish?.steps.find((s) => s.name === "Publish to npm");
const script = publish?.run ?? "";
const summary = workflow.jobs.publish?.steps.find((s) => s.name === "Summary");

/** The step sleeps 2 s between tries, so three tries outlast the default 5 s test timeout. */
const RETRY_TIMEOUT_MS = 15_000;

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "npm-publish-idempotent-"));
  // curl: log the call, then answer with the next scripted status. "000" stands for a
  // transport error: curl prints 000 for %{http_code} and exits 28 (timeout).
  writeFileSync(
    join(dir, "curl"),
    `#!/bin/bash
echo "curl $*" >> "$CALLS"
status=$(head -n 1 "$STATUSES")
tail -n +2 "$STATUSES" > "$STATUSES.next" && mv "$STATUSES.next" "$STATUSES"
printf '%s' "\${status:-000}"
if [ "\${status:-000}" = "000" ]; then exit 28; fi
`,
  );
  writeFileSync(join(dir, "npm"), `#!/bin/bash\necho "npm $*" >> "$CALLS"\n`);
  chmodSync(join(dir, "curl"), 0o755);
  chmodSync(join(dir, "npm"), 0o755);
  writeFileSync(join(dir, "step.sh"), script);
  writeFileSync(join(dir, "summary.sh"), summary?.run ?? "");
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

interface Run {
  exitCode: number;
  stdout: string;
  calls: string[];
  /** What the step wrote to $GITHUB_OUTPUT. */
  output: string;
}

let runs = 0;

/** Run the step with the registry answering `statuses` in turn. */
function runStep(statuses: string[], env: Record<string, string> = {}): Run {
  runs += 1;
  const calls = join(dir, `calls-${runs}`);
  const answers = join(dir, `statuses-${runs}`);
  const output = join(dir, `output-${runs}`);
  writeFileSync(calls, "");
  writeFileSync(output, "");
  writeFileSync(answers, statuses.map((s) => `${s}\n`).join(""));
  const result = Bun.spawnSync(
    ["/bin/bash", "--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")],
    {
      // Built from nothing: no inherited NEMAR_*, AWS_* or tokens reach the script.
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        CALLS: calls,
        STATUSES: answers,
        GITHUB_OUTPUT: output,
        VERSION: "0.10.69-PR2770.68f4c4e",
        TAG: "PR2770",
        BRANCH: "feature/x",
        ...env,
      },
    },
  );
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    output: readFileSync(output, "utf8"),
  };
}

/** Run the Summary step with the given env and return what it wrote to the step summary. */
function runSummary(env: Record<string, string>): string {
  runs += 1;
  const file = join(dir, `summary-${runs}.md`);
  writeFileSync(file, "");
  const result = Bun.spawnSync(
    ["/bin/bash", "--noprofile", "--norc", "-eo", "pipefail", join(dir, "summary.sh")],
    { env: { PATH: "/usr/bin:/bin", GITHUB_STEP_SUMMARY: file, ...env } },
  );
  expect(result.exitCode).toBe(0);
  return readFileSync(file, "utf8");
}

const npmCalls = (run: Run) => run.calls.filter((c) => c.startsWith("npm "));
const curlCalls = (run: Run) => run.calls.filter((c) => c.startsWith("curl "));

describe("the Publish to npm step", () => {
  test("is found, and takes its values through env rather than interpolating them", () => {
    expect(script).toContain("npm publish");
    expect(script).not.toContain("${{");
    expect(publish?.env).toEqual({
      VERSION: "${{ steps.version.outputs.version }}",
      TAG: "${{ steps.version.outputs.tag }}",
      BRANCH: "${{ steps.version.outputs.branch }}",
    });
    expect(publish?.if).toBe("steps.version.outputs.skip_publish == 'false'");
  });

  test("asks the registry for the exact version, bounded in time", () => {
    const run = runStep(["404"]);
    expect(curlCalls(run)).toEqual([
      "curl -s -o /dev/null -w %{http_code} --max-time 20 https://registry.npmjs.org/nemar-cli/0.10.69-PR2770.68f4c4e",
    ]);
  });

  test("present (200): publishes nothing, says so, and exits 0", () => {
    const run = runStep(["200"]);
    expect(run.exitCode).toBe(0);
    expect(npmCalls(run)).toEqual([]);
    expect(run.stdout).toContain(
      "::notice::nemar-cli@0.10.69-PR2770.68f4c4e is already on the registry; this run publishes nothing",
    );
    expect(run.output).toBe("result=skipped\n");
  });

  test("absent (404): publishes once, with the tag", () => {
    const run = runStep(["404"]);
    expect(run.exitCode).toBe(0);
    expect(npmCalls(run)).toEqual(["npm publish --tag PR2770 --access public"]);
    expect(run.output).toBe("result=published\n");
  });

  test("absent on dev: publishes once with --ignore-scripts, keeping the URL injection", () => {
    const run = runStep(["404"], { BRANCH: "dev", VERSION: "0.10.69-dev.812", TAG: "dev" });
    expect(run.exitCode).toBe(0);
    expect(npmCalls(run)).toEqual(["npm publish --tag dev --access public --ignore-scripts"]);
  });

  test(
    "unavailable (503 three times): fails after three tries and publishes nothing",
    () => {
      const run = runStep(["503", "503", "503"]);
      expect(run.exitCode).toBe(1);
      expect(curlCalls(run).length).toBe(3);
      expect(npmCalls(run)).toEqual([]);
      expect(run.stdout).toContain(
        "::error::the registry could not say whether nemar-cli@0.10.69-PR2770.68f4c4e exists (status 503)",
      );
    },
    RETRY_TIMEOUT_MS,
  );

  test(
    "a transport error three times fails too, never read as published",
    () => {
      const run = runStep(["000", "000", "000"]);
      expect(run.exitCode).toBe(1);
      expect(npmCalls(run)).toEqual([]);
      expect(run.stdout).toContain("(status 000)");
    },
    RETRY_TIMEOUT_MS,
  );

  test(
    "a 429 three times fails, since rate limiting says nothing about the version",
    () => {
      const run = runStep(["429", "429", "429"]);
      expect(run.exitCode).toBe(1);
      expect(npmCalls(run)).toEqual([]);
    },
    RETRY_TIMEOUT_MS,
  );

  test(
    "one 503 then 200: retries, then skips and exits 0",
    () => {
      const run = runStep(["503", "200"]);
      expect(run.exitCode).toBe(0);
      expect(curlCalls(run).length).toBe(2);
      expect(npmCalls(run)).toEqual([]);
      expect(run.stdout).toContain("is already on the registry");
    },
    RETRY_TIMEOUT_MS,
  );

  test("an empty version fails before asking, since the bare package URL answers 200", () => {
    const run = runStep(["200"], { VERSION: "" });
    expect(run.exitCode).toBe(1);
    expect(run.calls).toEqual([]);
  });
});

describe("the Summary step", () => {
  const base = {
    SKIP_PUBLISH: "false",
    IS_TAG: "false",
    BRANCH: "feature/x",
    VERSION: "0.10.69-PR2770.68f4c4e",
    TAG: "PR2770",
  };

  test("takes its values through env, including the publish step's result", () => {
    expect(summary?.run ?? "").not.toContain("${{");
    expect(summary?.env?.PUBLISH_RESULT).toBe("${{ steps.publish.outputs.result }}");
    expect(publish?.id).toBe("publish");
  });

  test("a skipped rerun says the version was already there, with its version and tag", () => {
    const text = runSummary({ ...base, PUBLISH_RESULT: "skipped" });
    expect(text).toContain("## Already on the registry; this run published nothing");
    expect(text).not.toContain("Published to npm");
    expect(text).toContain("- **Version:** 0.10.69-PR2770.68f4c4e");
    expect(text).toContain("- **Tag:** PR2770");
  });

  test("a publish says Published to npm", () => {
    const text = runSummary({ ...base, PUBLISH_RESULT: "published" });
    expect(text).toContain("## Published to npm");
    expect(text).not.toContain("Already on the registry");
    expect(text).toContain("npm install -g nemar-cli@PR2770");
  });
});
