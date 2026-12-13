import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import type { Server } from "bun";
import { Hono } from "hono";
import validatorPin from "../../validator-version.json" with { type: "json" };
import { registerGithubWebhookRoutes } from "../src/routes/webhooks/github";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const SECRET = "central-check-webhook-test";
const SHA = "b".repeat(40);
const DATASET = "nm001442";
const DISPATCH_PATH = "/repos/nemarDatasets/.github/dispatches";
const repository = {
  name: DATASET,
  full_name: `nemarDatasets/${DATASET}`,
  owner: { login: "nemarDatasets" },
};
const bidsPayload = {
  dataset_id: DATASET,
  ref: "main",
  head_sha: SHA,
  pr_number: "",
  validator_version: validatorPin.version,
};
const dataPush = {
  repository,
  ref: "refs/heads/main",
  after: SHA,
  commits: [{ modified: ["sub-01/sub-01_scans.tsv"] }],
};
const pullRequest = {
  repository,
  action: "opened",
  number: 7,
  pull_request: {
    number: 7,
    state: "open",
    title: "Update the dataset metadata",
    user: { id: 21, login: "contributor" },
    base: { ref: "main" },
    head: { ref: "fork-topic", sha: SHA },
  },
};

const requests: Array<{ method: string; path: string; body: unknown }> = [];
const github = globalThis as { NEMAR_GITHUB_API_URL?: string };
let server: Server;
let dispatchStatus = 204;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push({
        method: req.method,
        path: new URL(req.url).pathname,
        body: await req.json(),
      });
      return new Response(null, { status: dispatchStatus });
    },
  });
  github.NEMAR_GITHUB_API_URL = server.url.origin;
});

afterAll(() => {
  github.NEMAR_GITHUB_API_URL = undefined;
  server.stop(true);
});

beforeEach(() => {
  requests.length = 0;
  dispatchStatus = 204;
});

async function deliver(
  event: "push" | "pull_request",
  payload: unknown,
  flag: string | undefined,
  environment: Bindings["ENVIRONMENT"] = "production",
  breakReview = false,
) {
  const app = new Hono<{ Bindings: Bindings }>();
  registerGithubWebhookRoutes(app);
  const db = freshDb();
  const body = JSON.stringify(payload);
  try {
    if (breakReview) db.exec("ALTER TABLE datasets RENAME TO unavailable_datasets");
    const response = await app.request(
      "/github",
      {
        method: "POST",
        headers: {
          "X-GitHub-Event": event,
          "X-GitHub-Delivery": "central-check-test-delivery",
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
        },
        body,
      },
      {
        DB: realD1(db),
        ENVIRONMENT: environment,
        GITHUB_WEBHOOK_SECRET: SECRET,
        GITHUB_ADMIN_PAT: "ghp_test_central_dispatch",
        CENTRAL_CHECK_DISPATCH: flag,
        PR_REVIEW_ENABLED: "1",
        PRESCREEN_CALLBACK_SECRET: "central-check-review-test",
      } as Bindings,
    );
    return { status: response.status, body: await response.json() };
  } finally {
    db.close();
  }
}

function posted(event_type: string, client_payload: Record<string, string>) {
  return { method: "POST", path: DISPATCH_PATH, body: { event_type, client_payload } };
}

test("a data-only push reaches the central repo before the other push paths return", async () => {
  const result = await deliver("push", dataPush, "1");
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ central_checks: { sent: ["run-bids-validation"] } });
  expect(requests).toEqual([posted("run-bids-validation", bidsPayload)]);
});

test("a raw recording push also sends central validation alongside Zarr requeue", async () => {
  const result = await deliver(
    "push",
    { ...dataPush, commits: [{ modified: ["sub-01/eeg/sub-01_task-rest_eeg.edf"] }] },
    "1",
  );
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    central_checks: { sent: ["run-bids-validation"] },
    zarr_requeue: "unknown_dataset",
  });
  expect(requests).toEqual([posted("run-bids-validation", bidsPayload)]);
});

test.each([undefined, "0", "true"])("switch %p preserves the push response", async (flag) => {
  const result = await deliver("push", dataPush, flag);
  expect(result).toEqual({
    status: 200,
    body: { ok: true, dispatched: false, reason: "no_enrichment_paths_touched" },
  });
  expect(requests).toEqual([]);
});

test("the reciprocal ownership fences run before dispatch", async () => {
  const dev = await deliver("push", dataPush, "1", "development");
  expect(dev.body).toMatchObject({ reason: "prod_range_repo_on_dev_worker" });
  const fixture = await deliver(
    "push",
    { ...dataPush, repository: { ...repository, name: "nm099999" } },
    "1",
  );
  expect(fixture.body).not.toHaveProperty("central_checks");
  const devOwned = await deliver(
    "push",
    { ...dataPush, repository: { ...repository, name: "nm099998" } },
    "1",
  );
  expect(devOwned.body).toMatchObject({ reason: "dev_range_repo" });
  expect(requests).toEqual([]);
});

test("PR checks dispatch and the delivery still carries the review result", async () => {
  const result = await deliver("pull_request", pullRequest, "1");
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    reason: "unknown_dataset",
    central_checks: { sent: ["run-bids-validation", "run-version-check"] },
  });
  const common = { dataset_id: DATASET, ref: "fork-topic", head_sha: SHA, pr_number: "7" };
  expect(requests).toEqual([
    posted("run-bids-validation", { ...common, validator_version: validatorPin.version }),
    posted("run-version-check", common),
  ]);
});

test("a review database failure leaves both dispatches recorded in the delivery", async () => {
  const result = await deliver("pull_request", pullRequest, "1", "production", true);
  expect(result.status).toBe(500);
  expect(result.body).toMatchObject({
    reason: "pr_review_error",
    central_checks: { sent: ["run-bids-validation", "run-version-check"] },
  });
  expect(requests).toHaveLength(2);
});

test("a merge sends only the release dispatch", async () => {
  const result = await deliver(
    "pull_request",
    {
      ...pullRequest,
      action: "closed",
      pull_request: { ...pullRequest.pull_request, merged: true },
    },
    "1",
  );
  expect(result.status).toBe(200);
  expect(requests).toEqual([posted("run-pr-merge", { dataset_id: DATASET, pr_number: "7" })]);
});

test("a dispatch refusal fails the PR delivery after review and keeps the push delivery at 200", async () => {
  dispatchStatus = 422;
  const pr = await deliver("pull_request", pullRequest, "1");
  expect(pr.status).toBe(502);
  expect(pr.body).toMatchObject({
    reason: "central_check_dispatch_failed",
    review: { reason: "unknown_dataset" },
    central_checks: {
      sent: [],
      errors: { "run-bids-validation": "HTTP 422", "run-version-check": "HTTP 422" },
    },
  });
  const push = await deliver("push", dataPush, "1");
  expect(push.status).toBe(200);
  expect(push.body).toMatchObject({
    central_checks: { sent: [], errors: { "run-bids-validation": "HTTP 422" } },
  });
});
