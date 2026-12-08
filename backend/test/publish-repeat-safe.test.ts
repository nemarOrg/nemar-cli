/** The real admin routes on Miniflare D1, with GitHub dispatch counted on loopback. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseScreenReport } from "../../shared/identifier-screen-report";
import { PUBLICATION_REVIEW_DEADLINE_MINUTES } from "../../shared/publication-review";
import { assertLoopbackApi } from "../../test/helpers/loopback-api";
import { SCREEN_REPORT_DEADLINE_MINUTES } from "../src/services/identifier-screen";
import { hashApiKey } from "../src/services/token";
import type { Bindings } from "../src/types/bindings";
import { SCREENED_HEAD, mainRefAnswer } from "./helpers/identifier-screen";
import { miniflareD1ForFile } from "./helpers/miniflare-d1";
import { screenReportBodyFor } from "./helpers/publication-review";
import { makePublicationReviewApp } from "./helpers/publication-review-app";

const ADMIN_KEY = "repeat-admin-key-0123456789abcdef0123456789abcdef";
const OTHER_HEAD = "d".repeat(40);
const db = miniflareD1ForFile({
  async seed(d1) {
    await d1
      .prepare(
        `INSERT INTO users (id, username, email, password_hash, status, role, email_verified)
       VALUES (1, 'repeatadmin', 'repeatadmin@example.org', 'x', 'approved', 'admin', 1)`,
      )
      .run();
    await d1
      .prepare("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (1, ?, ?)")
      .bind(await hashApiKey(ADMIN_KEY), ADMIN_KEY.slice(0, 8))
      .run();
  },
});

const app = makePublicationReviewApp();
const headers = { Authorization: `Bearer ${ADMIN_KEY}` };
const dispatches: Array<{ event_type: string; client_payload: { dataset_id: string } }> = [];
const gitHubGlobal = globalThis as { NEMAR_GITHUB_API_URL?: string };
const originalGitHubUrl = gitHubGlobal.NEMAR_GITHUB_API_URL;
let github: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  github = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path === "/repos/nemarDatasets/.github/dispatches") {
        dispatches.push((await req.json()) as (typeof dispatches)[number]);
        return new Response(null, { status: 204 });
      }
      return mainRefAnswer(req, SCREENED_HEAD) ?? new Response(null, { status: 404 });
    },
  });
  gitHubGlobal.NEMAR_GITHUB_API_URL = github.url.origin;
});

afterAll(() => {
  gitHubGlobal.NEMAR_GITHUB_API_URL = originalGitHubUrl;
  github?.stop(true);
});

function env(): Bindings {
  return {
    DB: db.d1 as unknown as D1Database,
    ENVIRONMENT: "production",
    API_BASE_URL: "http://127.0.0.1",
    PRESCREEN_CALLBACK_SECRET: "repeat-callback-secret",
    PUBLICATION_REVIEW_ENABLED: "1",
    GITHUB_ADMIN_PAT: "ghp_repeat_test",
  } as Bindings;
}

function screenReport(dataset: string, head = SCREENED_HEAD): string {
  return JSON.stringify(parseScreenReport(screenReportBodyFor(dataset, "clean", head)));
}

async function seedRequest(dataset: string) {
  await db.d1
    .prepare(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, github_repo)
     VALUES (?, 'A local repeat-dispatch fixture', 1, 'active', 'private', ?)`,
    )
    .bind(dataset, `nemarDatasets/${dataset}`)
    .run();
  const row = await db.d1
    .prepare(
      `INSERT INTO publication_requests (dataset_id, requested_by, status, anonymous,
                                       identifier_screen_status, identifier_screen_report)
     VALUES (?, 1, 'requested', 0, 'clean', ?) RETURNING id`,
    )
    .bind(dataset, screenReport(dataset))
    .first<{ id: number }>();
  if (!row) throw new Error("Publication request did not seed");
  return row.id;
}

const OPERATIONS = [
  { command: "start", path: "review/start", event: "run-publication-review", state: "dispatched" },
  {
    command: "screen",
    path: "identifier-screen",
    event: "run-identifier-screen",
    state: "pending",
  },
] as const;

function post(path: string) {
  return app.handle(new Request(`http://127.0.0.1${path}`, { method: "POST", headers }), env());
}

for (const [index, operation] of OPERATIONS.entries()) {
  const { command, path, event, state } = operation;
  const count = (dataset: string) =>
    dispatches.filter(
      (call) => call.event_type === event && call.client_payload.dataset_id === dataset,
    ).length;

  test(`${command} refuses a repeat and lets a stale dispatch be replaced`, async () => {
    const dataset = `nm00092${index}`;
    const requestId = await seedRequest(dataset);
    const endpoint = `/admin/publish/${dataset}/${path}`;
    const first = await post(endpoint);
    expect(first.status).toBe(202);
    const firstBody = (await first.json()) as { review_id?: number };

    const repeat = await post(endpoint);
    expect(count(dataset)).toBe(1);
    expect(repeat.status).toBe(409);
    expect(await repeat.json()).toMatchObject({
      code: "already_in_flight",
      run: { id: firstBody.review_id ?? requestId, state, started_at: expect.any(String) },
    });

    if (command === "start") {
      // The previous review is still in flight while another screen is pending.
      await db.d1
        .prepare(
          "UPDATE publication_requests SET identifier_screen_status = 'pending' WHERE id = ?",
        )
        .bind(requestId)
        .run();
      const duringScreen = await post(endpoint);
      expect(await duringScreen.json()).toMatchObject({ code: "already_in_flight" });
      // A newly screened commit still cannot start while the previous review is in flight.
      await db.d1
        .prepare(
          "UPDATE publication_requests SET identifier_screen_status = 'clean', identifier_screen_report = ? WHERE id = ?",
        )
        .bind(screenReport(dataset, OTHER_HEAD), requestId)
        .run();
      expect((await post(endpoint)).status).toBe(409);
      expect(count(dataset)).toBe(1);
      await db.d1
        .prepare("UPDATE publication_reviews SET created_at = datetime('now', ?) WHERE id = ?")
        .bind(`-${PUBLICATION_REVIEW_DEADLINE_MINUTES + 1} minutes`, firstBody.review_id)
        .run();
    } else {
      await db.d1
        .prepare(
          "UPDATE publication_requests SET identifier_screen_dispatched_at = datetime('now', ?) WHERE id = ?",
        )
        .bind(`-${SCREEN_REPORT_DEADLINE_MINUTES + 1} minutes`, requestId)
        .run();
    }
    expect((await post(endpoint)).status).toBe(202);
    expect(count(dataset)).toBe(2);
  });

  for (const failure of ["dropped response", "HTTP 500"] as const) {
    test(`${command} checks the stored run after a ${failure}`, async () => {
      const dataset = `nm0009${failure === "HTTP 500" ? 4 : 3}${index}`;
      await seedRequest(dataset);
      const endpoint = `/admin/publish/${dataset}/${path}`;
      const calls: string[] = [];
      const config = mkdtempSync(join(tmpdir(), "nemar-dispatch-cli-"));
      writeFileSync(
        join(config, "config.json"),
        JSON.stringify({
          activeAccount: "repeatadmin",
          accounts: { repeatadmin: { apiKey: ADMIN_KEY } },
        }),
      );
      const api = createServer(async (req, res) => {
        if (req.url === "/notices" || req.url === "/datasets/facets") {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ notices: [] }));
          return;
        }
        calls.push(`${req.method} ${req.url}`);
        const response = await app.handle(
          new Request(`http://127.0.0.1${req.url}`, {
            method: req.method,
            headers: { Authorization: req.headers.authorization ?? "" },
          }),
          env(),
        );
        if (req.method === "POST" && req.url === endpoint && response.status === 202) {
          if (failure === "dropped response") req.socket.destroy();
          else res.writeHead(500).end("Lost dispatch result");
          return;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
      });
      try {
        await new Promise<void>((resolve, reject) => {
          api.once("error", reject);
          api.listen(0, "127.0.0.1", resolve);
        });
        const address = api.address();
        if (address === null || typeof address === "string") throw new Error("Expected a TCP port");
        const childEnv = {
          NEMAR_CONFIG_DIR: config,
          TEST_API_URL: `http://127.0.0.1:${address.port}`,
          NEMAR_GITHUB_API_URL: github.url.origin,
          NEMAR_NO_UPDATE_CHECK: "1",
          NO_COLOR: "1",
        };
        assertLoopbackApi(childEnv, "publish-repeat-safe");
        const child = Bun.spawn({
          cmd: [
            process.execPath,
            "run",
            join(import.meta.dir, "../../src/index.ts"),
            "admin",
            "repo",
            "publish",
            command,
            dataset,
          ],
          env: childEnv,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exit] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect({ exit, output: stdout + stderr }).toEqual({
          exit: 0,
          output: expect.stringContaining("The earlier request landed"),
        });
        expect(calls).toEqual([`POST ${endpoint}`, `GET /admin/publish/${dataset}/review`]);
        expect(count(dataset)).toBe(1);
      } finally {
        api.close();
        rmSync(config, { recursive: true, force: true });
      }
    });
  }
}
