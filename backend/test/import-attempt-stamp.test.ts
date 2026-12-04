/**
 * Every place that starts an import attempt stamps `attempt_started_at` and clears the previous
 * attempt's data check, in the same statement (ADR 0156). The onboard workflow never posts
 * `preparing`: an attempt starts at the import route's seed, the retry route, the auto-import's
 * re-dispatch of a failed import, and the retry engine's dispatch. Each is driven through its own
 * entry point here, never by posting `preparing` or by writing the columns.
 *
 * Real engine only: bun:sqlite behind realD1 with every migration applied, the real routes through
 * Hono's `app.request()`, the real `autoImportTick` and `applyRetryPlan`. GitHub is a `Bun.serve()`
 * stand-in (NEMAR_GITHUB_API_URL) that creates repositories and accepts dispatches, and OpenNeuro's
 * GraphQL answer is served from this file: nothing leaves the machine.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { adminRoutes } from "../src/routes/admin";
import webhooks from "../src/routes/webhooks";
import { autoImportTick } from "../src/services/auto-import";
import { applyRetryPlan } from "../src/services/import-retry";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const ADMIN_KEY = "attempt-stamp-admin-key-0123456789abcdef0123456789";
const OLD = "2026-01-01 00:00:00";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let db: Database;
let server: ReturnType<typeof Bun.serve>;
const dispatches: string[] = [];
const realFetch = globalThis.fetch;
let offHost: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (req.method === "POST" && pathname === "/orgs/nemarDatasets/repos") {
        const { name } = (await req.json()) as { name: string };
        return Response.json(
          {
            id: 1,
            name,
            full_name: `nemarDatasets/${name}`,
            html_url: `https://github.com/nemarDatasets/${name}`,
            clone_url: `https://github.com/nemarDatasets/${name}.git`,
            ssh_url: `git@github.com:nemarDatasets/${name}.git`,
          },
          { status: 201 },
        );
      }
      // The auto-import reads the queue's depth before it dispatches (ADR 0158): an empty queue.
      if (req.method === "GET" && pathname.endsWith("/actions/runs")) {
        return Response.json({ total_count: 0, workflow_runs: [] });
      }
      if (req.method === "POST" && pathname.endsWith("/dispatches")) {
        const body = (await req.json()) as { event_type: string };
        dispatches.push(body.event_type);
        return new Response(null, { status: 204 });
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL =
    `http://127.0.0.1:${server.port}`;
  // OpenNeuro's discovery answer: one in-scope dataset, served here. Any other host is refused
  // and fails the test that reached it.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const host = new URL(req.url).hostname;
    if (host === "openneuro.org") {
      return Promise.resolve(
        Response.json({
          data: {
            datasets: {
              pageInfo: { count: 1, hasNextPage: false, endCursor: null },
              edges: [
                {
                  node: {
                    id: "ds000777",
                    latestSnapshot: { tag: "1.0.0", summary: { modalities: ["EEG"] } },
                  },
                },
              ],
            },
          },
        }),
      );
    }
    if (host !== "127.0.0.1" && host !== "localhost") {
      offHost.push(host);
      return Promise.resolve(new Response("refused by the test", { status: 503 }));
    }
    return realFetch(req);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis as { NEMAR_GITHUB_API_URL?: string }, "NEMAR_GITHUB_API_URL");
  server.stop(true);
});

beforeEach(async () => {
  db = freshDb();
  dispatches.length = 0;
  db.run(
    `INSERT INTO users (username, email, password_hash, github_username, status, role, email_verified,
                        service_access, sandbox_completed, account_kind)
     VALUES ('stampadmin', 'stampadmin@example.org', 'x', 'stampadmin-gh', 'approved', 'admin', 1, 1, 1, 'service')`,
  );
  const id = db.query<{ id: number }, []>("SELECT id FROM users WHERE username='stampadmin'").get()
    ?.id as number;
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    id,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
});

afterEach(() => {
  const left = offHost;
  offHost = [];
  expect(left).toEqual([]);
});

/** A job left by an earlier attempt: stamped then, and carrying that attempt's data check. */
function earlierAttempt(datasetId: string, status: string, extra = ""): void {
  db.run(
    `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, updated_at,
                              attempt_started_at, data_verified_at, data_verified_commit,
                              data_verified_keys${extra ? `, ${extra.split("=")[0]}` : ""})
     VALUES (?, 'openneuro', ?, 'finalize', ?, ?, ?, ?, ?, 7${extra ? `, ${extra.split("=")[1]}` : ""})`,
    [datasetId, `ds${datasetId.slice(2)}`, status, OLD, OLD, OLD, COMMIT],
  );
}

function job(datasetId: string) {
  return db
    .query(
      "SELECT attempt_started_at, data_verified_at, data_verified_commit, data_verified_keys FROM import_jobs WHERE dataset_id = ?",
    )
    .get(datasetId) as Record<string, string | number | null>;
}

/** A new attempt: a fresh stamp, and no data check of the earlier one. */
function expectFreshAttempt(datasetId: string): void {
  const j = job(datasetId);
  expect(typeof j.attempt_started_at).toBe("string");
  expect(j.attempt_started_at).not.toBe(OLD);
  expect(j.data_verified_at).toBeNull();
  expect(j.data_verified_commit).toBeNull();
  expect(j.data_verified_keys).toBeNull();
}

function post(path: string, body: unknown): Promise<Response> {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  return app.request(
    path,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    { DB: realD1(db), ENVIRONMENT: "production", GITHUB_ADMIN_PAT: "test-pat" } as Bindings,
  );
}

describe("an import attempt is stamped where it starts", () => {
  test("POST /admin/datasets/import seeds a re-import's job as a new attempt", async () => {
    // A rolled-back import's row outlives its dataset (migration 0044); the re-import resets it.
    earlierAttempt("on000777", "rolled_back");
    const res = await post("/admin/datasets/import", {
      dataset_id: "on000777",
      name: "A mirrored dataset title",
      source: "openneuro",
      source_id: "ds000777",
    });
    expect(res.status).toBe(201);
    expectFreshAttempt("on000777");
  });

  test("POST /admin/datasets/import stamps a first import's new job", async () => {
    const res = await post("/admin/datasets/import", {
      dataset_id: "on000778",
      name: "Another mirrored dataset title",
      source: "openneuro",
      source_id: "ds000778",
    });
    expect(res.status).toBe(201);
    expectFreshAttempt("on000778");
  });

  test("POST /admin/imports/:id/retry starts a new attempt", async () => {
    earlierAttempt("on000779", "quarantined");
    const res = await post("/admin/imports/on000779/retry", {});
    expect(res.status).toBe(200);
    expectFreshAttempt("on000779");
  });

  test("the auto-import's re-dispatch of a failed import starts a new attempt", async () => {
    earlierAttempt("on000777", "failed", "auto_attempts=0");
    db.run("UPDATE import_jobs SET updated_at = datetime('now', '-2 days')");
    await autoImportTick({
      DB: realD1(db),
      ENVIRONMENT: "production",
      AUTO_IMPORT_ENABLED: "true",
      GITHUB_ADMIN_PAT: "test-pat",
      // The org-copy readback (ADR 0158) goes to the stand-in, which has no such file: one dispatch.
      GITHUB_RAW_BASE: `http://127.0.0.1:${server.port}`,
    } as unknown as Bindings);
    expect(dispatches).toEqual(["onboard-openneuro"]);
    expectFreshAttempt("on000777");
  });

  test("a first auto-import dispatch creates the job stamped", async () => {
    // No job row: OpenNeuro's discovery names a dataset NEMAR never imported.
    await autoImportTick({
      DB: realD1(db),
      ENVIRONMENT: "production",
      AUTO_IMPORT_ENABLED: "true",
      GITHUB_ADMIN_PAT: "test-pat",
      // The org-copy readback (ADR 0158) goes to the stand-in, which has no such file: one dispatch.
      GITHUB_RAW_BASE: `http://127.0.0.1:${server.port}`,
    } as unknown as Bindings);
    expect(dispatches).toEqual(["onboard-openneuro"]);
    expectFreshAttempt("on000777");
    const row = db
      .query("SELECT source_id, status, stage FROM import_jobs WHERE dataset_id = 'on000777'")
      .get();
    expect(row).toEqual({ source_id: "ds000777", status: "preparing", stage: "prepare" });
  });

  test("a row first created by a copying callback is stamped; a later callback does not restamp", async () => {
    const callback = async (body: Record<string, unknown>) => {
      const app = new Hono();
      app.route("/webhooks", webhooks);
      return app.request(
        "/webhooks/import-state",
        {
          method: "POST",
          headers: { "X-Webhook-Token": "wh", "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        { DB: realD1(db), NEMAR_WEBHOOK_TOKEN: "wh", ENVIRONMENT: "test" } as never,
        { waitUntil() {}, passThroughOnException() {} } as never,
      );
    };
    const res = await callback({
      dataset_id: "on000781",
      source: "openneuro",
      source_id: "ds000781",
      stage: "copy",
      status: "copying",
    });
    expect(res.status).toBe(200);
    expectFreshAttempt("on000781");
    // A row that already carries an attempt keeps it through the stages that follow.
    earlierAttempt("on000782", "copying");
    await callback({
      dataset_id: "on000782",
      source: "openneuro",
      source_id: "ds000782",
      stage: "finalize",
      status: "finalizing",
    });
    expect(job("on000782").attempt_started_at).toBe(OLD);
  });

  test("the retry engine's dispatch starts a new attempt", async () => {
    earlierAttempt("on000780", "incomplete");
    const result = await applyRetryPlan(
      { DB: realD1(db), ENVIRONMENT: "production", GITHUB_ADMIN_PAT: "test-pat" } as Bindings,
      [
        {
          datasetId: "on000780",
          sourceId: "ds000780",
          decision: {
            action: "dispatch",
            nextRecoveryAttempt: 1,
            nextRetryAt: Date.now() + 3600_000,
          },
        },
      ],
      Date.now(),
    );
    expect(result.dispatched).toBe(1);
    expect(dispatches).toEqual(["onboard-openneuro"]);
    expectFreshAttempt("on000780");
  });
});
