/**
 * CI TIER: unit-pure. Run the real classifier and deploy planner from a shallow
 * checkout against a local bare origin. PATH stand-ins only serve Actions
 * records and advance the poll loop without sleeping.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../scripts/ci/release-deploy-plan.sh", import.meta.url).pathname;
const CLASSIFIER = new URL("../scripts/ci/classify-push.sh", import.meta.url).pathname;
const REPO = "nemarOrg/nemar-cli";
const BOT = "nemar-bot@users.noreply.github.com";
const VERSION = "0.10.70";
const DEV = `${VERSION}-dev8`;
const DEPLOY_RUN = 47290396945;
const PR_RUN = 47287772020;
const FALLBACK = "deploy=true\ngate_reused=false\n";

const GIT_ENV = {
  PATH: "/usr/bin:/bin",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Fixture author",
  GIT_AUTHOR_EMAIL: "fixture@example.org",
  GIT_COMMITTER_NAME: "Fixture committer",
  GIT_COMMITTER_EMAIL: "fixture@example.org",
};

let scratch = "";
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = "";
});

function git(cwd: string, args: string[], env = GIT_ENV): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

type Options = {
  mergeVersion?: string;
  mergeAuthor?: string;
  unpublishedVersion?: boolean;
  preexistingTag?: boolean;
  strip?: "valid" | "wrong-parent" | "code-change" | "dev-bump";
  stripOnAutoTag?: boolean;
  pushOnStrip?: boolean;
  differentTree?: boolean;
  divergentBase?: boolean;
};

function fixture(options: Options = {}) {
  scratch = mkdtempSync(join(tmpdir(), "nemar-release-deploy-"));
  const bare = join(scratch, "origin.git");
  const origin = `file://${bare}`;
  const work = join(scratch, "work");
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  mkdirSync(work);
  git(scratch, ["init", "-q", "--bare", bare]);
  git(bare, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  git(work, ["init", "-q", "-b", "main"]);
  git(work, ["remote", "add", "origin", origin]);

  for (const name of ["jq", "timeout"]) {
    const tool = Bun.which(name);
    if (!tool) throw new Error(`${name} is required, as it is on the Actions runner`);
    symlinkSync(tool, join(bin, name));
  }
  const calls = join(scratch, "calls");
  const replies = join(scratch, "replies");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/bash
printf 'gh %s\\n' "$*" >> "$CALLS"
[ "$#" -eq 2 ] && [ "$1" = api ] || exit 97
reply=$(jq -er --arg path "$2" '.[$path] // empty' "$REPLIES") || exit 98
[ "$reply" != '!fail' ] || exit 1
if [ "$2" = "$AUTO_TAG_ENDPOINT" ] && [ -n "$STRIP_ON_AUTO_TAG" ]; then
  git --git-dir="$BARE_ORIGIN" update-ref refs/heads/main "$STRIP_ON_AUTO_TAG" || exit 96
fi
printf '%s\\n' "$reply"
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "sleep"), '#!/bin/bash\nprintf "sleep %s\\n" "$*" >> "$CALLS"\n', {
    mode: 0o755,
  });

  mkdirSync(join(work, "backend"));
  const setVersion = (version: string) => {
    writeFileSync(join(work, "package.json"), JSON.stringify({ name: "nemar-cli", version }));
    writeFileSync(
      join(work, "backend/package.json"),
      JSON.stringify({ name: "nemar-api", version }),
    );
  };
  const code = (text: string) => writeFileSync(join(work, "backend/code.ts"), text);
  const commit = (message: string, author = GIT_ENV.GIT_AUTHOR_EMAIL) => {
    git(work, ["add", "-A"]);
    git(work, ["commit", "-qm", message], { ...GIT_ENV, GIT_AUTHOR_EMAIL: author });
    return git(work, ["rev-parse", "HEAD"]);
  };
  const mergeVersion = options.mergeVersion ?? DEV;
  setVersion(options.unpublishedVersion ? mergeVersion : "0.10.69");
  code("export const release = 1;\n");
  const common = commit("previous release");
  if (options.divergentBase) {
    writeFileSync(join(work, "main-only.txt"), "new main base\n");
    commit("main-only change");
  }
  const first = git(work, ["rev-parse", "HEAD"]);
  git(work, ["checkout", "-qb", "release", options.divergentBase ? common : first]);
  setVersion(mergeVersion);
  code("export const release = 2;\n");
  const head = commit("release PR head");
  git(work, ["checkout", "-q", "main"]);
  git(work, ["merge", "-q", "--no-ff", "--no-commit", head]);
  if (options.divergentBase) git(work, ["read-tree", "--reset", "-u", head]);
  if (options.differentTree) code("export const release = 3;\n");
  const merge = commit("merge release PR", options.mergeAuthor);
  if (options.preexistingTag) git(work, ["tag", `v${VERSION}`, first]);

  let strip = "";
  if (options.strip) {
    if (options.strip === "wrong-parent") {
      writeFileSync(join(work, "README.md"), "another push\n");
      commit("push between merge and strip");
    }
    const strippedVersion = options.strip === "dev-bump" ? `${VERSION}-dev9` : VERSION;
    setVersion(strippedVersion);
    if (options.strip === "code-change") code("export const release = 4;\n");
    strip = commit(`chore: bump version to ${strippedVersion}`, BOT);
    if (options.pushOnStrip) {
      code("export const release = 5;\n");
      commit("push on top of strip");
    }
  }
  if (options.stripOnAutoTag) {
    git(work, [
      "push",
      "-q",
      "origin",
      `${merge}:refs/heads/main`,
      "main:refs/heads/pending-strip",
    ]);
  } else {
    git(work, ["push", "-q", "origin", "main", "--tags"]);
  }
  const tagStrip = () => {
    git(work, ["tag", "-am", `Release ${VERSION}`, `v${VERSION}`, strip]);
    git(work, ["push", "-q", "origin", `refs/tags/v${VERSION}`]);
  };
  const endpoints = {
    autoTag: `actions/workflows/auto-tag.yml/runs?head_sha=${merge}&event=push&branch=main&per_page=100`,
    deploy: `actions/workflows/deploy-backend.yml/runs?head_sha=${merge}&event=push&branch=main&status=completed&per_page=1`,
    deployJobs: `actions/runs/${DEPLOY_RUN}/jobs?filter=latest&per_page=100`,
    compare: `compare/${first}...${head}`,
    tests: `actions/workflows/test.yml/runs?head_sha=${head}&event=pull_request&per_page=100`,
    prJobs: `actions/runs/${PR_RUN}/jobs?filter=latest&per_page=100`,
  };
  const api = (path: string) => `repos/${REPO}/${path}`;
  const prRun = {
    id: PR_RUN,
    head_sha: head,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
  };
  const prJobs = [
    "lint",
    "unit-pure",
    "process-tier",
    "e2e-upload",
    ...Array.from({ length: 6 }, (_, i) => `unit-pure shard ${i + 1}/6`),
  ].map((name) => ({ name, status: "completed", conclusion: "success" }));
  const responses: Record<string, unknown> = {
    [endpoints.autoTag]: runs([]),
    [endpoints.deploy]: runs([
      { id: DEPLOY_RUN, head_sha: merge, event: "push", head_branch: "main", status: "completed" },
    ]),
    [endpoints.deployJobs]: jobs([{ name: "test-gate", conclusion: "skipped" }]),
    [endpoints.compare]: { status: options.divergentBase ? "diverged" : "ahead" },
    [endpoints.tests]: runs([prRun]),
    [endpoints.prJobs]: jobs(prJobs),
  };

  const run = (mode: "merge" | "strip", env: Record<string, string> = {}) => {
    const ci = mkdtempSync(join(scratch, "ci-"));
    git(ci, ["init", "-q"]);
    git(ci, ["remote", "add", "origin", origin]);
    const sha = mode === "merge" ? merge : strip;
    git(ci, ["fetch", "-q", "--depth=1", "origin", sha]);
    git(ci, ["checkout", "-q", "--detach", "FETCH_HEAD"]);
    mkdirSync(join(ci, "scripts/ci"), { recursive: true });
    symlinkSync(CLASSIFIER, join(ci, "scripts/ci/classify-push.sh"));
    writeFileSync(calls, "");
    writeFileSync(
      replies,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(responses).map(([path, reply]) => [
            api(path),
            typeof reply === "string" ? reply : JSON.stringify(reply),
          ]),
        ),
      ),
    );
    const result = Bun.spawnSync(["/bin/bash", SCRIPT, mode], {
      cwd: ci,
      timeout: 20_000,
      env: {
        ...GIT_ENV,
        PATH: `${bin}:${GIT_ENV.PATH}`,
        TMPDIR: scratch,
        GITHUB_SHA: sha,
        GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_NAME: "push",
        BEFORE: merge,
        GH_REPO: REPO,
        CALLS: calls,
        REPLIES: replies,
        AUTO_TAG_ENDPOINT: api(endpoints.autoTag),
        BARE_ORIGIN: bare,
        STRIP_ON_AUTO_TAG: options.stripOnAutoTag ? strip : "",
        ...env,
      },
    });
    expect(result.exitCode).toBe(0);
    return {
      out: result.stdout.toString(),
      notes: result.stderr.toString(),
      calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
    };
  };
  return { run, merge, strip, tagStrip, endpoints, api, responses, prRun, prJobs };
}

const runs = (workflow_runs: unknown[]) => ({ total_count: workflow_runs.length, workflow_runs });
const jobs = (list: unknown[]) => ({ total_count: list.length, jobs: list });

test.each([
  { INPUT_SHA: "requested" },
  { GITHUB_EVENT_NAME: "workflow_dispatch" },
  { GITHUB_REF: "refs/heads/dev" },
] satisfies Record<string, string>[])("D1 leaves non-main-push deploys unchanged (%j)", (env) => {
  const f = fixture({ strip: "valid" });
  const result = f.run("merge", env);
  expect(result.out).toBe(FALLBACK);
  expect(result.calls).toEqual([]);
});

test.each([{ mergeVersion: VERSION }, { mergeAuthor: BOT }, { unpublishedVersion: true }])(
  "D2 runs the full gate without an expected strip (%j)",
  (options) => {
    const f = fixture(options);
    const result = f.run("merge");
    expect(result.out).toBe(FALLBACK);
    expect(result.calls).toEqual([]);
  },
);

test.each([false, true])(
  "D3 defers to the 0.10.70 strip (another push on top: %s)",
  (pushOnStrip) => {
    const f = fixture({ strip: "valid", pushOnStrip });
    const result = f.run("merge");
    expect(result.out).toBe("deploy=false\n");
    expect(result.notes).toContain(`deferred from ${f.merge} to release strip ${f.strip}`);
  },
);

test("D3 defers when the valid strip was already tagged before the first run", () => {
  const f = fixture({ strip: "valid" });
  f.tagStrip();
  const result = f.run("merge");
  expect(result.out).toBe("deploy=false\n");
  expect(result.notes).toContain(`deferred from ${f.merge} to release strip ${f.strip}`);
  expect(result.calls).toEqual([]);
});

test("D3 still defers a merge rerun after its strip was tagged", () => {
  const f = fixture({ strip: "valid" });
  expect(f.run("merge").out).toBe("deploy=false\n");
  f.tagStrip();
  const result = f.run("merge", { GITHUB_RUN_ATTEMPT: "2" });
  expect(result.out).toBe("deploy=false\n");
  expect(result.notes).toContain(`deferred from ${f.merge} to release strip ${f.strip}`);
  expect(result.calls).toEqual([]);
});

test("D3 defers when the strip appears in the poll that reports auto-tag success", () => {
  const f = fixture({ strip: "valid", stripOnAutoTag: true });
  f.responses[f.endpoints.autoTag] = runs([{ status: "completed", conclusion: "success" }]);
  const result = f.run("merge");
  expect(result.out).toBe("deploy=false\n");
  expect(result.notes).toContain(`deferred from ${f.merge} to release strip ${f.strip}`);
  expect(result.calls).toEqual([`gh api ${f.api(f.endpoints.autoTag)}`]);
});

test("D4 runs the full gate when a pre-existing tag blocks auto-tag and no strip exists", () => {
  const f = fixture({ preexistingTag: true });
  f.responses[f.endpoints.autoTag] = runs([{ status: "completed", conclusion: "failure" }]);
  const result = f.run("merge");
  expect(result.out).toBe(FALLBACK);
  expect(result.notes).toContain("Auto-tag failed");
  expect(result.calls).toEqual([`gh api ${f.api(f.endpoints.autoTag)}`]);
});

test("D4 stops polling after auto-tag succeeds without a strip", () => {
  const f = fixture();
  f.responses[f.endpoints.autoTag] = runs([{ status: "completed", conclusion: "success" }]);
  const result = f.run("merge");
  expect(result.out).toBe(FALLBACK);
  expect(result.notes).toContain("Auto-tag completed without a release strip");
  expect(result.calls).toEqual([`gh api ${f.api(f.endpoints.autoTag)}`]);
});

test("D4 emits the fallback and exits zero on an unbound variable before planning", () => {
  const f = fixture({ strip: "valid" });
  const startup = join(scratch, "unset-seconds.sh");
  writeFileSync(startup, "unset SECONDS\n");
  const result = f.run("merge", { BASH_ENV: startup });
  expect(result.out).toBe(FALLBACK);
  expect(result.notes).toContain("SECONDS: unbound variable");
  expect(result.calls).toEqual([]);
});

test.each(["wrong-parent", "code-change", "dev-bump"] as const)(
  "D4 refuses a %s strip and falls back after failed auto-tag",
  (strip) => {
    const f = fixture({ strip });
    f.responses[f.endpoints.autoTag] = runs([{ status: "completed", conclusion: "failure" }]);
    const result = f.run("merge");
    expect(result.out).toBe(FALLBACK);
    expect(result.notes).toContain("Auto-tag failed");
    expect(result.calls).toEqual([`gh api ${f.api(f.endpoints.autoTag)}`]);
  },
);

test("D4 runs the full gate if the strip does not appear by the poll limit", () => {
  const f = fixture();
  const result = f.run("merge");
  expect(result.out).toBe(FALLBACK);
  expect(result.notes).toContain("No release strip observed");
  expect(result.calls.filter((call) => call.startsWith("gh "))).toHaveLength(25);
  expect(result.calls.filter((call) => call.startsWith("sleep "))).toEqual(
    Array(24).fill("sleep 20"),
  );
});

test.each(["!fail", "{invalid"])(
  "D4 runs the full gate on an unavailable auto-tag response (%s)",
  (reply) => {
    const f = fixture();
    f.responses[f.endpoints.autoTag] = reply;
    expect(f.run("merge").out).toBe(FALLBACK);
  },
);

test("D5 reuses 0.10.70's previous deploy gate before checking the PR", () => {
  const f = fixture({ strip: "valid" });
  f.responses[f.endpoints.deployJobs] = jobs([{ name: "test-gate", conclusion: "success" }]);
  const result = f.run("strip");
  expect(result.out).toBe(`gate_reused=true\ngate_source=deploy-run:${DEPLOY_RUN}\n`);
  expect(result.calls).toEqual(
    [f.endpoints.deploy, f.endpoints.deployJobs].map((endpoint) => `gh api ${f.api(endpoint)}`),
  );
});

test("D6 reuses the 0.10.70 release PR after its second attempt went green", () => {
  const f = fixture({ strip: "valid" });
  f.responses[f.endpoints.tests] = runs([{ ...f.prRun, run_attempt: 2 }]);
  const result = f.run("strip");
  expect(result.out).toBe(`gate_reused=true\ngate_source=pr-run:${PR_RUN}\n`);
  expect(result.notes).toContain(`release PR Tests run ${PR_RUN} passed`);
  expect(result.calls).toEqual(
    Object.values(f.endpoints)
      .slice(1)
      .map((p) => `gh api ${f.api(p)}`),
  );
});

test.each([
  "skipped shard",
  "renamed job",
  "missing e2e-upload",
  "a second red PR run",
  "jobs beyond the first page",
  "PR runs beyond the first page",
  "GH error",
  "malformed JSON",
])("D7 runs the full gate for %s", (reason) => {
  const f = fixture({ strip: "valid" });
  const required = f.prJobs.find((job) => job.name === "unit-pure shard 1/6");
  if (!required) throw new Error("missing shard fixture");
  switch (reason) {
    case "skipped shard":
      required.conclusion = "skipped";
      break;
    case "renamed job":
      required.name = "pure shard 1/6";
      break;
    case "missing e2e-upload":
      f.responses[f.endpoints.prJobs] = jobs(f.prJobs.filter((job) => job.name !== "e2e-upload"));
      break;
    case "a second red PR run":
      f.responses[f.endpoints.tests] = runs([
        { ...f.prRun, id: PR_RUN - 1, conclusion: "failure" },
        f.prRun,
      ]);
      break;
    case "jobs beyond the first page":
      f.responses[f.endpoints.prJobs] = {
        total_count: 101,
        jobs: [
          ...f.prJobs,
          ...Array.from({ length: 100 - f.prJobs.length }, (_, i) => ({
            name: `Other job ${i}`,
            conclusion: "success",
          })),
        ],
      };
      break;
    case "PR runs beyond the first page":
      f.responses[f.endpoints.tests] = {
        total_count: 101,
        workflow_runs: Array.from({ length: 100 }, (_, i) => ({ ...f.prRun, id: PR_RUN - i })),
      };
      break;
    case "GH error":
      f.responses[f.endpoints.deploy] = "!fail";
      break;
    case "malformed JSON":
      f.responses[f.endpoints.tests] = "{invalid";
      break;
  }
  expect(f.run("strip").out).toBe(FALLBACK);
});

test.each([{ divergentBase: true }, { differentTree: true }])(
  "D7 runs the full gate when the PR merge proof fails (%j)",
  (options) => {
    const f = fixture({ ...options, strip: "valid" });
    expect(f.run("strip").out).toBe(FALLBACK);
  },
);
