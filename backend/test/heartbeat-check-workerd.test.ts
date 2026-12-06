/**
 * The daily heartbeat check on its first production run, in workerd.
 *
 * Release 0.10.71 ran the check for the first time and its ledger row read `failed`, `TypeError`,
 * after about a second. Bun's `fetch` accepts `redirect: "error"`; workerd's refuses it with a
 * TypeError before any request leaves. Every guarded read swallowed that and reported "could not
 * read", and the first unguarded call (the tracking issue list) rejected the whole check. So this
 * runs the real check in workerd, with the deployed compatibility settings, on Miniflare's D1 with
 * the ledger migration applied, against a GitHub stand-in on loopback.
 * CI TIER: unit-pure. An in-process Miniflare; no request leaves loopback.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";
import { Miniflare } from "miniflare";
import type { JobHeartbeatRow } from "../src/services/heartbeat";
import { HEARTBEAT_REGISTRY } from "../src/services/heartbeat-registry";
import { applyMigrations } from "./helpers/miniflare-d1";
import { wranglerCompatibility } from "./helpers/worker-bundle";

const PAT = "loopback-fixture-token";
/** The first production run: the 30-minute tick of 21:30 UTC on the day of the release. */
const FIRST_RUN = "2026-12-05T21:30:07Z";
const TRACKING_ISSUES = "/repos/nemarDatasets/.github/issues";

type Seen = { method: string; path: string; authorized: boolean };

let mf: Miniflare;
let server: ReturnType<typeof Bun.serve>;
const seen: Seen[] = [];
let issueBody: string | null = null;

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname: path } = new URL(req.url);
      seen.push({
        method: req.method,
        path,
        authorized: req.headers.get("Authorization") === `Bearer ${PAT}`,
      });
      // No tracking issue exists yet, as on the first production run.
      if (path === TRACKING_ISSUES && req.method === "GET") return Response.json([]);
      if (path === TRACKING_ISSUES && req.method === "POST") {
        issueBody = ((await req.json()) as { body: string }).body;
        return Response.json({ number: 1 }, { status: 201 });
      }
      const runs = /^\/repos\/(.+)\/actions\/workflows\/[^/]+\/runs$/.exec(path);
      if (runs) {
        return Response.json({
          workflow_runs: [
            {
              conclusion: "success",
              created_at: FIRST_RUN,
              updated_at: FIRST_RUN,
              html_url: `https://github.com/${runs[1]}/actions/runs/42`,
            },
          ],
        });
      }
      if (/\/actions\/workflows\/[^/]+$/.test(path)) return Response.json({ state: "active" });
      if (path.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
      if (path === "/rate_limit") return Response.json({});
      return new Response(null, { status: 404 });
    },
  });

  const build = await Bun.build({
    entrypoints: [`${import.meta.dir}/helpers/heartbeat-check-worker.ts`],
    target: "browser",
    format: "esm",
    external: ["node:*"],
  });
  const [output] = build.outputs;
  if (!build.success || !output) {
    throw new Error(`bundling the heartbeat check failed: ${build.logs.join("\n")}`);
  }
  const { date, flags } = wranglerCompatibility();
  mf = new Miniflare({
    modules: true,
    script: await output.text(),
    compatibilityDate: date,
    compatibilityFlags: flags,
    d1Databases: ["DB"],
    bindings: {
      ENVIRONMENT: "production",
      GITHUB_ADMIN_PAT: PAT,
      GITHUB_API_STAND_IN: server.url.origin,
    },
  });
  await applyMigrations(await mf.getD1Database("DB"), ["0184_job_heartbeats.sql"]);
});

afterAll(async () => {
  await mf?.dispose();
  server?.stop(true);
});

test("the first production run reads GitHub, files the issue and is recorded ok", async () => {
  // A first-run ledger: no job has a row, no tick has run, no credential has been probed.
  const d1 = await mf.getD1Database("DB");
  const worker = await mf.getWorker();
  await worker.scheduled({ cron: "*/30 * * * *", scheduledTime: new Date(FIRST_RUN) });

  // The Worker's own account of the run: its report line, not a failure line.
  const outcome = (await (await mf.dispatchFetch("http://worker/")).json()) as {
    line?: string;
    failure?: string;
  } | null;
  expect(outcome?.failure).toBeUndefined();
  expect(outcome?.line).toStartWith("[heartbeat-check] late=");
  expect(outcome?.line).toEndWith("issue=created");

  // The ledger row production showed as `failed`, `TypeError`.
  const row = await d1
    .prepare("SELECT * FROM job_heartbeats WHERE job_id = 'heartbeat-check'")
    .first<JobHeartbeatRow>();
  expect(row).toMatchObject({ last_outcome: "ok", last_error: null, consecutive_failures: 0 });
  const { results: seeded } = await d1.prepare("SELECT job_id FROM job_heartbeats").all();
  expect(seeded.length).toBe(HEARTBEAT_REGISTRY.length);

  // Every kind of GitHub call left the Worker: workflow reads, discovery, the credential probe,
  // the issue list and the issue itself.
  const paths = seen.map(({ method, path }) => `${method} ${path}`);
  expect(paths).toContain("GET /repos/nemarOrg/nemar-cli/actions/workflows/nightly-tests.yml");
  expect(paths).toContain("GET /repos/nemarOrg/nemar-cli/actions/runs");
  expect(paths).toContain("GET /rate_limit");
  expect(paths).toContain(`GET ${TRACKING_ISSUES}`);
  expect(paths).toContain(`POST ${TRACKING_ISSUES}`);

  // A wired public workflow was read, so the issue does not call it unreadable, and the personal
  // access token was probed, so it has a credential row.
  expect(issueBody).not.toContain("| nightly-tests |");
  const credential = await d1
    .prepare("SELECT state FROM credential_states WHERE label = 'GITHUB_ADMIN_PAT'")
    .first<{ state: string }>();
  expect(credential).toEqual({ state: "no_expiry" });
});

test('no Worker source asks fetch for redirect: "error", which workerd refuses', () => {
  const src = `${import.meta.dir}/../src`;
  // Code lines only: the comments that explain the rule name the value.
  const asksForError = (file: string) =>
    readFileSync(`${src}/${file}`, "utf-8")
      .split("\n")
      .some(
        (line) => !/^\s*(?:\/\/|\/?\*)/.test(line) && /redirect\s*:\s*["'`]error["'`]/.test(line),
      );
  expect([...new Glob("**/*.ts").scanSync(src)].filter(asksForError).sort()).toEqual([]);
});
