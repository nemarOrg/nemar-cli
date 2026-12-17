/** CI TIER: unit-pure. Pin the release workflow and its trust boundaries. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { HEARTBEAT_REGISTRY } from "../backend/src/services/heartbeat-registry";
import {
  FIRST_PARTY_OIDC_ISSUER,
  FIRST_PARTY_SIGNING_IDENTITY,
} from "../shared/contract/pipeline-release";

interface Job {
  environment?: string;
  if?: string;
  permissions?: Record<string, string>;
  "timeout-minutes": number;
  steps: { run?: string; uses?: string; with?: Record<string, string> }[];
}

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const workflow = parse(read("../.github/workflows/admit-pipeline-release.yml")) as {
  on: Record<string, unknown> & { schedule: { cron: string }[] };
  permissions: Record<string, string>;
  concurrency: unknown;
  jobs: Record<string, Job>;
};
const { jobs } = workflow;
const commands = (job: string) => jobs[job]?.steps.map(({ run }) => run ?? "").join("\n") ?? "";

test("dispatch and the heartbeat-registered poll resolve only numeric image tags", () => {
  expect(workflow.on).toEqual({
    workflow_dispatch: {
      inputs: { version: { description: expect.any(String), required: true, type: "string" } },
    },
    repository_dispatch: { types: ["nemar-process-release"] },
    schedule: [{ cron: "17 6 * * *" }],
  });
  expect(commands("resolve")).toContain(String.raw`^image-nemar-python-v[0-9]+\.[0-9]+\.[0-9]+$`);
  expect(commands("resolve")).toContain('[[ "$tag" =~ $pattern ]]');
  const entry = HEARTBEAT_REGISTRY.find(
    (entry) => entry.source === "github" && entry.workflow === "admit-pipeline-release.yml",
  );
  expect(entry).toMatchObject({
    repo: "nemarOrg/nemar-cli",
    cron: workflow.on.schedule[0]?.cron,
    graceMinutes: 360,
  });
});

test("admission serializes runs for the same version without cancelling them", () => {
  expect(workflow.concurrency).toEqual({
    group:
      "admit-pipeline-release-${{ inputs.version || github.event.client_payload.version || 'poll' }}",
    "cancel-in-progress": false,
  });
});

test("the verification job installs cosign 3.1.4 with installer v4", () => {
  expect(
    jobs.verify?.steps.filter(({ uses }) => uses?.startsWith("sigstore/cosign-installer@")),
  ).toEqual([{ uses: "sigstore/cosign-installer@v4", with: { "cosign-release": "v3.1.4" } }]);
});

test("the verifier uses nemar-cli's pinned identity, issuer and workflow repository", () => {
  expect(FIRST_PARTY_SIGNING_IDENTITY).toBe(
    String.raw`^https://github\.com/nemarOrg/nemar-process/\.github/workflows/image-nemar-python\.yml@refs/(tags/image-nemar-python-v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$`,
  );
  expect(FIRST_PARTY_OIDC_ISSUER).toBe("https://token.actions.githubusercontent.com");
  const verifier = read("../scripts/pipeline-release-verify.ts");
  expect(verifier).toMatch(
    /import \{[^}]*\bFIRST_PARTY_OIDC_ISSUER\b[^}]*\bFIRST_PARTY_SIGNING_IDENTITY\b[^}]*\} from "\.\.\/shared\/contract\/pipeline-release\.js"/,
  );
  expect(commands("verify")).toContain("bun scripts/pipeline-release-verify.ts");
  expect(verifier).toMatch(
    /"--certificate-github-workflow-repository",\s*"nemarOrg\/nemar-process"/,
  );
  expect(verifier).toContain("const identity = FIRST_PARTY_SIGNING_IDENTITY;");
});

test("the verification job does not echo the signing constants", () => {
  expect(commands("verify")).not.toMatch(/FIRST_PARTY_(SIGNING_IDENTITY|OIDC_ISSUER)/);
});

test("conflict issues explain when the stored object fails verification", () => {
  expect(commands("report-conflict")).toContain(
    'if .verification_failed then " The stored object fails verification."',
  );
});

test("only the main branch admits to production and only staging promotes", () => {
  expect(jobs["admit-production"]).toMatchObject({
    environment: "production",
    if: "github.ref == 'refs/heads/main'",
  });
  expect(commands("admit-production")).not.toContain("--promote");
  expect(commands("admit-staging")).toContain("--promote");
  for (const [secret, allowed] of [
    ["PROD_ADMIN_API_KEY", "admit-production"],
    ["TEST_ADMIN_API_KEY", "admit-staging"],
    ["TEST_OWNER_API_KEY", "admit-staging"],
  ]) {
    expect(Object.keys(jobs).filter((name) => JSON.stringify(jobs[name]).includes(secret))).toEqual(
      [allowed],
    );
  }
});

test("only the conflict reporter can write issues, and all jobs have a deadline", () => {
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(
    Object.entries(jobs)
      .filter(([, job]) => job.permissions)
      .map(([name, job]) => [name, job.permissions]),
  ).toEqual([["report-conflict", { issues: "write" }]]);
  expect(commands("report-conflict")).toContain("gh issue create");
  for (const job of Object.values(jobs)) expect(job["timeout-minutes"]).toBe(20);
});
