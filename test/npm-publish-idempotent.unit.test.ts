/**
 * A rerun of the npm publish is a no-op when this commit's build is already on the registry.
 *
 * GitHub can record a publish job cancelled after `npm publish` succeeded (run 47240621186
 * logged its last step at 01:08:07 and was marked cancelled at 01:20:58), and a rerun then
 * failed with npm's E403 "cannot publish over the previously published versions" (run
 * 47240966647). The "Publish to npm" step of `.github/workflows/npm-publish.yml` now asks the
 * registry first. Absent (404) publishes. Present (200) skips only when the published build
 * is this commit's (same version and gitHead) and the tag still points at it; a build from
 * another commit, a tag that moved on, or an unreadable answer fails. Anything else after
 * three tries fails, because an unavailable registry is never read as "published".
 *
 * The step's real script is sliced from the workflow and run by bash the way Actions runs it
 * (`bash --noprofile --norc -eo pipefail`), with PATH stand-ins for `curl`, `npm` and `sleep`:
 * each records its arguments, and `curl` answers from a scripted list of statuses and bodies.
 * `jq` is the real one, linked into the stand-in folder.
 *
 * CI TIER: unit-pure. It reads the workflow from disk and runs bash with stand-ins; it names
 * no live backend and touches no network.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

const VERSION = "0.10.69-PR2770.68f4c4e";
const TAG = "PR2770";
const SHA = "68f4c4e592db4d2d973b980a515624b3aeaf9a79";
const VERSION_URL = `https://registry.npmjs.org/nemar-cli/${VERSION}`;
const TAGS_URL = "https://registry.npmjs.org/-/package/nemar-cli/dist-tags";

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "npm-publish-idempotent-"));
  // curl: log the call, then answer with the next scripted line, "STATUS [BODY]": the body is
  // written to the -o file. "000" stands for a transport error: curl prints 000 for
  // %{http_code} and exits 28 (timeout).
  writeFileSync(
    join(dir, "curl"),
    `#!/bin/bash
echo "curl $*" >> "$CALLS"
out=/dev/null
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift; fi
  shift
done
line=$(head -n 1 "$STATUSES")
tail -n +2 "$STATUSES" > "$STATUSES.next" && mv "$STATUSES.next" "$STATUSES"
status="\${line%% *}"
status="\${status:-000}"
if [ "$line" != "$status" ]; then printf '%s' "\${line#* }" > "$out"; fi
printf '%s' "$status"
if [ "$status" = "000" ]; then exit 28; fi
`,
  );
  writeFileSync(
    join(dir, "npm"),
    `#!/bin/bash\necho "npm $*" >> "$CALLS"\nif [ "\${NPM_FAIL:-}" = "1" ]; then exit 1; fi\n`,
  );
  writeFileSync(join(dir, "sleep"), `#!/bin/bash\necho "sleep $*" >> "$CALLS"\n`);
  for (const name of ["curl", "npm", "sleep"]) chmodSync(join(dir, name), 0o755);
  const jq = Bun.which("jq");
  if (!jq) throw new Error("jq is not on PATH; the step needs it, as the runner provides it");
  symlinkSync(jq, join(dir, "jq"));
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

/** The registry's version document for a build. */
const versionDoc = (version = VERSION, gitHead = SHA) =>
  `200 ${JSON.stringify({ name: "nemar-cli", version, gitHead })}`;
/** The registry's dist-tags document. */
const tagsDoc = (tags: Record<string, string>) => `200 ${JSON.stringify(tags)}`;

/** Run the step with the registry answering `answers` ("STATUS [BODY]") in turn. */
function runStep(answers: string[], env: Record<string, string> = {}): Run {
  runs += 1;
  const calls = join(dir, `calls-${runs}`);
  const statuses = join(dir, `statuses-${runs}`);
  const output = join(dir, `output-${runs}`);
  writeFileSync(calls, "");
  writeFileSync(output, "");
  writeFileSync(statuses, answers.map((s) => `${s}\n`).join(""));
  const result = Bun.spawnSync(
    ["/bin/bash", "--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")],
    {
      // Built from nothing: no inherited NEMAR_*, AWS_* or tokens reach the script.
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        CALLS: calls,
        STATUSES: statuses,
        GITHUB_OUTPUT: output,
        GITHUB_SHA: SHA,
        VERSION,
        TAG,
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
const curlUrls = (run: Run) =>
  run.calls.filter((c) => c.startsWith("curl ")).map((c) => c.split(" ").at(-1));
const sleeps = (run: Run) => run.calls.filter((c) => c.startsWith("sleep "));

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
    expect(run.calls[0]).toMatch(
      new RegExp(`^curl -s -o \\S+ -w %\\{http_code\\} --max-time 20 ${VERSION_URL}$`),
    );
  });

  test("present, this commit's build, tag on it: publishes nothing, says so, exits 0", () => {
    const run = runStep([versionDoc(), tagsDoc({ latest: "0.10.68", [TAG]: VERSION })]);
    expect(run.exitCode).toBe(0);
    expect(curlUrls(run)).toEqual([VERSION_URL, TAGS_URL]);
    expect(npmCalls(run)).toEqual([]);
    expect(run.stdout).toContain(
      `::notice::nemar-cli@${VERSION} is already on the registry; this run publishes nothing`,
    );
    expect(run.output).toBe("result=skipped\n");
  });

  test("present but the tag points at another build: fails, publishes nothing", () => {
    const run = runStep([versionDoc(), tagsDoc({ [TAG]: "0.10.69-PR2770.1234567" })]);
    expect(run.exitCode).toBe(1);
    expect(npmCalls(run)).toEqual([]);
    expect(run.output).toBe("");
    expect(run.stdout).toContain(
      `::error::nemar-cli@${VERSION} is on the registry but ${TAG} points at 0.10.69-PR2770.1234567; push a new commit to republish`,
    );
  });

  test("present but the tag is missing: fails", () => {
    const run = runStep([versionDoc(), tagsDoc({ latest: "0.10.68" })]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain(`but ${TAG} points at nothing`);
    expect(run.output).toBe("");
  });

  test("present but the dist-tags are unavailable (503 three times): fails", () => {
    const run = runStep([versionDoc(), "503", "503", "503"]);
    expect(run.exitCode).toBe(1);
    expect(npmCalls(run)).toEqual([]);
    expect(run.output).toBe("");
    expect(run.stdout).toContain(
      `::error::the registry could not say where the ${TAG} tag points (status 503)`,
    );
  });

  test("present but the dist-tags body is not JSON: fails", () => {
    const run = runStep([versionDoc(), "200 <html>oops</html>"]);
    expect(run.exitCode).toBe(1);
    expect(run.output).toBe("");
    expect(run.stdout).toContain(`could not say where the ${TAG} tag points (status 200)`);
  });

  test("present but built from another commit: fails, naming the recorded gitHead", () => {
    const other = "1111111111111111111111111111111111111111";
    const run = runStep([versionDoc(VERSION, other)]);
    expect(run.exitCode).toBe(1);
    expect(curlUrls(run)).toEqual([VERSION_URL]);
    expect(npmCalls(run)).toEqual([]);
    expect(run.output).toBe("");
    expect(run.stdout).toContain(
      `::error::nemar-cli@${VERSION} is on the registry but its record is ${VERSION} from gitHead ${other}, not ${VERSION} from gitHead ${SHA}`,
    );
  });

  test("present but the document names another version: fails", () => {
    const run = runStep([versionDoc("0.10.69-PR2770.0000000")]);
    expect(run.exitCode).toBe(1);
    expect(run.output).toBe("");
    expect(npmCalls(run)).toEqual([]);
    expect(run.stdout).toContain(
      `its record is 0.10.69-PR2770.0000000 from gitHead ${SHA}, not ${VERSION} from gitHead ${SHA}`,
    );
  });

  test("a version with characters outside [0-9A-Za-z.+-] fails before asking", () => {
    const run = runStep(["404"], { VERSION: "0.10.69/../x" });
    expect(run.exitCode).toBe(1);
    expect(run.calls).toEqual([]);
  });

  test("absent (404): publishes once, with the tag", () => {
    const run = runStep(["404"]);
    expect(run.exitCode).toBe(0);
    expect(curlUrls(run)).toEqual([VERSION_URL]);
    expect(npmCalls(run)).toEqual([`npm publish --tag ${TAG} --access public`]);
    expect(run.output).toBe("result=published\n");
  });

  test("absent on dev: publishes once with --ignore-scripts, keeping the URL injection", () => {
    const run = runStep(["404"], { BRANCH: "dev", VERSION: "0.10.69-dev.812", TAG: "dev" });
    expect(run.exitCode).toBe(0);
    expect(npmCalls(run)).toEqual(["npm publish --tag dev --access public --ignore-scripts"]);
  });

  test("absent on a tag release: publishes to latest without --ignore-scripts", () => {
    const run = runStep(["404"], { BRANCH: "", VERSION: "0.10.69", TAG: "latest" });
    expect(run.exitCode).toBe(0);
    expect(npmCalls(run)).toEqual(["npm publish --tag latest --access public"]);
    expect(run.output).toBe("result=published\n");
  });

  test("a failing npm publish fails the step and records no result", () => {
    const run = runStep(["404"], { NPM_FAIL: "1" });
    expect(run.exitCode).not.toBe(0);
    expect(npmCalls(run).length).toBe(1);
    expect(run.output).toBe("");
  });

  test("unavailable (503 three times): sleeps 2 s twice, fails, publishes nothing", () => {
    const run = runStep(["503", "503", "503"]);
    expect(run.exitCode).toBe(1);
    expect(curlUrls(run)).toEqual([VERSION_URL, VERSION_URL, VERSION_URL]);
    expect(sleeps(run)).toEqual(["sleep 2", "sleep 2"]);
    expect(run.calls.at(-1)).toMatch(/^curl /);
    expect(npmCalls(run)).toEqual([]);
    expect(run.output).toBe("");
    expect(run.stdout).toContain(
      `::error::the registry could not say whether nemar-cli@${VERSION} exists (status 503)`,
    );
  });

  test("a transport error three times fails too, never read as published", () => {
    const run = runStep(["000", "000", "000"]);
    expect(run.exitCode).toBe(1);
    expect(sleeps(run)).toEqual(["sleep 2", "sleep 2"]);
    expect(npmCalls(run)).toEqual([]);
    expect(run.stdout).toContain("(status 000)");
  });

  test("a 429 three times fails, since rate limiting says nothing about the version", () => {
    const run = runStep(["429", "429", "429"]);
    expect(run.exitCode).toBe(1);
    expect(npmCalls(run)).toEqual([]);
  });

  test("one 503 then 200: retries once, then skips and exits 0", () => {
    const run = runStep(["503", versionDoc(), tagsDoc({ [TAG]: VERSION })]);
    expect(run.exitCode).toBe(0);
    expect(curlUrls(run)).toEqual([VERSION_URL, VERSION_URL, TAGS_URL]);
    expect(sleeps(run)).toEqual(["sleep 2"]);
    expect(npmCalls(run)).toEqual([]);
    expect(run.output).toBe("result=skipped\n");
  });

  test("an empty version fails before asking, since the bare package URL answers 200", () => {
    const run = runStep([versionDoc()], { VERSION: "" });
    expect(run.exitCode).toBe(1);
    expect(run.calls).toEqual([]);
  });
});

describe("the Summary step", () => {
  const base = {
    SKIP_PUBLISH: "false",
    IS_TAG: "false",
    BRANCH: "feature/x",
    VERSION,
    TAG,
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
    expect(text).toContain(`- **Version:** ${VERSION}`);
    expect(text).toContain(`- **Tag:** ${TAG}`);
  });

  test("a publish says Published to npm", () => {
    const text = runSummary({ ...base, PUBLISH_RESULT: "published" });
    expect(text).toContain("## Published to npm");
    expect(text).not.toContain("Already on the registry");
    expect(text).toContain(`npm install -g nemar-cli@${TAG}`);
  });
});
