/** CI TIER: process. Spawns the real Bun script against a loopback heartbeat door. */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const script = new URL("../scripts/ci/push-heartbeat.ts", import.meta.url).pathname;
const workflowPath = new URL("../.github/workflows/credential-probe.yml", import.meta.url);
const token = "synthetic-heartbeat-token";
const credentials = [
  { label: "GH_TOKEN", state: "rejected", expires_at: null },
  { label: "AUTO_TAG_PAT", state: "expiring", expires_at: "2026-12-24T10:00:00Z" },
];

let temp: string;
let server: ReturnType<typeof Bun.serve>;
let reply: number;
let requests: Array<{ path: string; authorized: boolean; method: string; body: unknown }>;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "push-heartbeat-"));
  reply = 204;
  requests = [];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({
        path: new URL(request.url).pathname,
        method: request.method,
        authorized: request.headers.get("Authorization") === `Bearer ${token}`,
        body: await request.json(),
      });
      if (reply === 204) return new Response(null, { status: reply });
      if (reply === 307) {
        return new Response(token, { status: reply, headers: { Location: "/redirected" } });
      }
      return new Response(token, { status: reply });
    },
  });
});

afterEach(async () => {
  server.stop(true);
  await rm(temp, { recursive: true, force: true });
});

async function push({ includeToken = true, includeReport = true } = {}) {
  const report = join(temp, "credentials.jsonl");
  if (includeReport)
    await Bun.write(report, `${credentials.map((row) => JSON.stringify(row)).join("\n")}\n`);
  const child = Bun.spawn([process.execPath, "run", "--no-env-file", script, report], {
    cwd: temp,
    env: {
      HEARTBEAT_URL: server.url.origin,
      NEMAR_CONFIG_DIR: temp,
      ...(includeToken ? { HEARTBEAT_TOKEN: token } : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect((output + error + JSON.stringify(requests)).includes(token)).toBe(false);
  return { code, output, error };
}

test.each([
  [204, 0],
  [200, 1],
  [401, 1],
  [307, 1],
])("pushes the JSONL facts once and prints only HTTP %i", async (status, code) => {
  reply = status;
  expect(await push()).toEqual({ code, output: `HTTP ${status}\n`, error: "" });
  expect(requests).toEqual([
    { path: "/webhooks/heartbeat", authorized: true, method: "POST", body: { credentials } },
  ]);
});

test("missing token fails before any request", async () => {
  const result = await push({ includeToken: false });
  expect(result.code).toBe(1);
  expect(result.error).toContain("HEARTBEAT_TOKEN is required");
  expect(requests).toEqual([]);
});

test("missing report fails before any request", async () => {
  const result = await push({ includeReport: false });
  expect(result.code).toBe(1);
  expect(result.error).toContain("Could not read the credential report");
  expect(requests).toEqual([]);
});

test("the scheduled and dispatched workflow pushes partial results and fails on a refused push", async () => {
  const workflow = parse(await Bun.file(workflowPath).text()) as {
    on: Record<string, unknown>;
    jobs: {
      probe: {
        steps: {
          id?: string;
          if?: string;
          "continue-on-error"?: boolean;
          env?: Record<string, string>;
          run?: string;
        }[];
      };
    };
  };
  expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
  const { steps } = workflow.jobs.probe;
  const pushStep = steps.at(-2);
  const finalStep = steps.at(-1);
  expect(pushStep).toMatchObject({
    id: "push-heartbeat",
    if: "always()",
    "continue-on-error": true,
    env: { HEARTBEAT_TOKEN: "${{ secrets.HEARTBEAT_TOKEN }}" },
  });
  const probes = steps.filter(({ id }) => id?.startsWith("probe-"));
  expect(probes).toHaveLength(3);
  const report = /--report-file ("\$RUNNER_TEMP\/[^"]+")/.exec(probes[0].run ?? "")?.[1];
  expect(report).toBeDefined();
  for (const probe of probes) {
    expect(probe.run).toContain(`--report-file ${report}`);
    expect(probe.run).toContain("--fail-days 14");
  }
  expect(pushStep?.run).toContain(`scripts/ci/push-heartbeat.ts ${report}`);
  expect(finalStep?.if).toBe("always()");
  const finalCommand = finalStep?.run ?? "";
  for (const pushOutcome of ["success", "failure"]) {
    const command = finalCommand.replace(/\$\{\{ steps\.([a-z-]+)\.outcome \}\}/g, (_, step) =>
      step === "push-heartbeat" ? pushOutcome : "success",
    );
    const result = Bun.spawnSync(["/bin/bash", "-c", command], { env: {} });
    expect(result.exitCode).toBe(pushOutcome === "success" ? 0 : 1);
  }
});
