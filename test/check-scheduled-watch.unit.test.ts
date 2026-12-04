/**
 * CI TIER: unit-pure. The real Bun entry point reaches only loopback HTTP fixtures
 * for heartbeat and GitHub, with an injected clock and no retry sleeps.
 */

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "/repos/nemarOrg/nemar-cli";
const NOW = "2026-12-04T15:00:00.000Z";
const FRESH = "2026-12-04T12:00:00.000Z";
const AT_LIMIT = "2026-12-03T12:00:00.000Z";
const STALE = "2026-12-03T11:00:00.000Z";
const TOKEN = "loopback-only";
const TITLE = "Scheduled jobs: the daily check has not run";
const marker = (reason: string) => `<!-- scheduled-watch:${reason} -->`;

type Issue = { number: number; body: string; state: string };
type Write = { path: string; data: Record<string, unknown> };

async function fixture() {
  const config = await mkdtemp(join(tmpdir(), "scheduled-watch-test-"));
  const state = {
    heartbeat: () => Response.json({ last_check_at: FRESH }),
    probes: 0,
    lookups: 0,
    lookupStatus: 200,
    writeStatus: 201,
    hasLabel: false,
    issue: null as Issue | null,
    comments: [] as { body: string; user: { login: string } }[],
    writes: [] as Write[],
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/webhooks/heartbeat" && request.method === "GET") {
        state.probes++;
        expect(request.headers.get("Authorization")).toBeNull();
        expect(request.headers.get("User-Agent")).toBe("nemar-scheduled-watch");
        return state.heartbeat();
      }
      expect(request.headers.get("Authorization")).toBe(`Bearer ${TOKEN}`);
      if (request.method === "GET" && path === `${REPO}/issues`) {
        state.lookups++;
        expect(url.searchParams.get("state")).toBe("open");
        expect(url.searchParams.get("labels")).toBe("scheduled-watch");
        if (state.lookupStatus !== 200) return new Response(null, { status: state.lookupStatus });
        return Response.json(state.issue?.state === "open" ? [state.issue] : []);
      }
      if (request.method === "GET" && path === `${REPO}/labels/scheduled-watch`) {
        return new Response(null, { status: state.hasLabel ? 200 : 404 });
      }
      if (request.method === "GET" && path === `${REPO}/issues/42/comments`) {
        return Response.json(state.comments);
      }

      if (request.method === "POST" || request.method === "PATCH") {
        const data = (await request.json()) as Record<string, unknown>;
        state.writes.push({ path, data });
        if (state.writeStatus !== 201) return new Response(null, { status: state.writeStatus });
        if (path === `${REPO}/labels`) {
          state.hasLabel = data.name === "scheduled-watch";
        } else if (path === `${REPO}/issues`) {
          expect(state.hasLabel).toBe(true);
          expect(data.labels).toEqual(["scheduled-watch"]);
          state.issue = { number: 42, state: "open", body: String(data.body) };
        } else if (path === `${REPO}/issues/42/comments`) {
          state.comments.push({ body: String(data.body), user: { login: "github-actions[bot]" } });
        } else if (path === `${REPO}/issues/42` && state.issue) {
          expect(request.method).toBe("PATCH");
          state.issue.state = String(data.state);
        } else {
          return new Response(null, { status: 404 });
        }
        return Response.json({}, { status: 201 });
      }
      return new Response(null, { status: 404 });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    state,
    async run() {
      const child = Bun.spawn(
        [process.execPath, "--no-env-file", "run", "scripts/ci/check-scheduled-watch.ts"],
        {
          cwd: join(import.meta.dir, ".."),
          env: {
            NEMAR_CONFIG_DIR: config,
            NEMAR_API_URL: url,
            GITHUB_API_URL: url,
            GITHUB_REPOSITORY: "nemarOrg/nemar-cli",
            GITHUB_SERVER_URL: url,
            GITHUB_RUN_ID: "123",
            GITHUB_TOKEN: TOKEN,
            SCHEDULED_WATCH_TEST_NOW: NOW,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(stderr).toBe("");
      return { code, stdout: stdout.trim() };
    },
    async close() {
      await server.stop(true);
      await rm(config, { recursive: true });
    },
  };
}

test("a fresh heartbeat makes no issue write and closes an open watch issue with a comment", async () => {
  const f = await fixture();
  try {
    expect(await f.run()).toEqual({ code: 0, stdout: `healthy ${FRESH}` });
    expect(f.state.writes).toEqual([]);
    f.state.issue = { number: 42, body: marker("stale"), state: "open" };
    f.state.heartbeat = () => Response.json({ last_check_at: AT_LIMIT });
    expect(await f.run()).toEqual({ code: 0, stdout: `healthy ${AT_LIMIT}` });
    expect(f.state.issue.state).toBe("closed");
    expect(f.state.writes.map(({ path }) => path)).toEqual([
      `${REPO}/issues/42/comments`,
      `${REPO}/issues/42`,
    ]);
    expect(f.state.comments[0]?.body).toContain("The daily check has recovered.");
  } finally {
    await f.close();
  }
});

test("a 28-hour-old heartbeat creates one issue; only a changed reason adds a comment", async () => {
  const f = await fixture();
  try {
    f.state.heartbeat = () => Response.json({ last_check_at: STALE });
    expect(await f.run()).toEqual({ code: 1, stdout: `stale ${STALE}` });
    expect(f.state.writes.map(({ path }) => path)).toEqual([`${REPO}/labels`, `${REPO}/issues`]);
    expect(f.state.writes[1]?.data.title).toBe(TITLE);
    expect(f.state.issue?.body).toContain(STALE);
    expect(f.state.issue?.body).toContain("/actions/runs/123");
    expect(f.state.issue?.body).toContain("GET /admin/heartbeats");
    expect(await f.run()).toEqual({ code: 1, stdout: `stale ${STALE}` });
    expect(f.state.writes).toHaveLength(2);

    f.state.heartbeat = () => Response.json({ last_check_at: null });
    expect(await f.run()).toEqual({ code: 1, stdout: "never null" });
    expect(f.state.writes).toHaveLength(3);
    expect(f.state.comments[0]?.body).toStartWith(marker("never"));
    expect(await f.run()).toEqual({ code: 1, stdout: "never null" });
    expect(f.state.writes).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test("three HTTP 503 heartbeat responses open an issue and leave the run red", async () => {
  const f = await fixture();
  try {
    f.state.heartbeat = () => new Response(null, { status: 503 });
    expect(await f.run()).toEqual({ code: 1, stdout: "unreadable unavailable" });
    expect(f.state.probes).toBe(3);
    expect(f.state.issue?.body).toStartWith(marker("unreadable"));
  } finally {
    await f.close();
  }
});

test("malformed heartbeat JSON is retried and a later fresh response clears the run", async () => {
  const f = await fixture();
  try {
    f.state.heartbeat = () =>
      f.state.probes < 3 ? new Response("{") : Response.json({ last_check_at: FRESH });
    expect(await f.run()).toEqual({ code: 0, stdout: `healthy ${FRESH}` });
    expect(f.state.probes).toBe(3);
    expect(f.state.writes).toEqual([]);
  } finally {
    await f.close();
  }
});

test("an unavailable issue lookup fails the run without writing", async () => {
  const f = await fixture();
  try {
    f.state.heartbeat = () => Response.json({ last_check_at: STALE });
    f.state.lookupStatus = 500;
    expect(await f.run()).toEqual({ code: 1, stdout: `stale ${STALE}` });
    expect(f.state.lookups).toBe(3);
    expect(f.state.writes).toEqual([]);
    f.state.heartbeat = () => Response.json({ last_check_at: FRESH });
    expect(await f.run()).toEqual({ code: 1, stdout: `healthy ${FRESH}` });
    expect(f.state.writes).toEqual([]);
  } finally {
    await f.close();
  }
});

test("a failed recovery write leaves the run red and the issue open", async () => {
  const f = await fixture();
  try {
    f.state.issue = { number: 42, body: marker("stale"), state: "open" };
    f.state.writeStatus = 500;
    expect(await f.run()).toEqual({ code: 1, stdout: `healthy ${FRESH}` });
    expect(f.state.issue.state).toBe("open");
    expect(f.state.writes.map(({ path }) => path)).toEqual([`${REPO}/issues/42/comments`]);
  } finally {
    await f.close();
  }
});
