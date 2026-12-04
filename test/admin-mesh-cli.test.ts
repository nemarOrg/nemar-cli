/**
 * `nemar admin mesh status|sync`, driven through the real entry point (`bun run src/index.ts ...`)
 * against a local HTTP server standing in for the two admin routes (`GET /admin/mesh`,
 * `POST /admin/mesh/sync`), answering in their shapes and recording every request. What is
 * asserted is what the CLI sends, prints and exits with. The routes themselves are proven against
 * the real Worker in backend/test/admin-mesh-routes-d1.test.ts.
 *
 * The child process gets an environment built from nothing but what it needs, so no real
 * account's key or API address can reach it.
 *
 * CI TIER: integration, like the other CLI suites that start the binary against a local server;
 * it touches no live backend and holds no secret, so it also passes offline.
 */

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";

setDefaultTimeout(60_000);

const CLI_ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const REPO_ROOT = join(import.meta.dir, "..");
const AT = "2026-12-03T05:20:00.000Z";

function release(over: Record<string, unknown> = {}) {
  return {
    generation: 3,
    meshYear: 2026,
    sourceUrl: "https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh/desc2026.gz",
    sourceLastModified: "Wed, 12 Aug 2026 18:33:47 GMT",
    sourceEtag: '"1008a44-658ddd3fe86cb"',
    state: "loading",
    cursor: 0,
    descriptorCount: 0,
    termCount: 0,
    startedAt: AT,
    activatedAt: null,
    endedAt: null,
    purgedAt: null,
    lastError: null,
    updatedAt: AT,
    ...over,
  };
}

function mirrorState(over: Record<string, unknown> = {}) {
  return {
    active: null,
    orphanedActive: null,
    loading: null,
    unpurged: [],
    sync: {
      lastCheckAt: AT,
      lastCheckOkAt: AT,
      lastCheckError: null,
      newestSeen: {
        year: 2026,
        lastModified: "Wed, 12 Aug 2026 18:33:47 GMT",
        etag: '"1008a44-658ddd3fe86cb"',
        at: AT,
      },
      refused: null,
      updatedAt: AT,
    },
    ...over,
  };
}

/** A step answer as the route sends it. */
function stepAnswer(step: string, generation?: number, cursor?: number) {
  return {
    step,
    detail: `${step} detail`,
    ...(generation === undefined ? {} : { generation }),
    state: mirrorState(cursor === undefined ? {} : { loading: release({ generation, cursor }) }),
  };
}

interface Server {
  url: string;
  /** The body of every `POST /admin/mesh/sync`, in order (`null` for no body). */
  syncBodies: unknown[];
  paths: string[];
  stop(): void;
}

/** Answer the sync route with `steps` in order, then with the last one again. */
function startServer(opts: {
  steps?: ReturnType<typeof stepAnswer>[];
  syncStatus?: number;
  status?: unknown;
}): Server {
  const syncBodies: unknown[] = [];
  const paths: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      paths.push(`${req.method} ${path}`);
      if (req.method === "POST" && path === "/admin/mesh/sync") {
        const text = await req.text();
        syncBodies.push(text === "" ? null : JSON.parse(text));
        if (opts.syncStatus) {
          return Response.json({ error: "Admin access required" }, { status: opts.syncStatus });
        }
        const steps = opts.steps ?? [];
        return Response.json(steps[Math.min(syncBodies.length, steps.length) - 1]);
      }
      if (req.method === "GET" && path === "/admin/mesh") return Response.json(opts.status);
      return Response.json({ error: "Not Found" }, { status: 404 });
    },
  });
  return {
    url: `http://localhost:${server.port}`,
    syncBodies,
    paths,
    stop: () => server.stop(true),
  };
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nemar-mesh-cli-"));
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({ activeAccount: "meshcli", accounts: { meshcli: { apiKey: "k" } } }),
  );
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

async function runCli(args: string[], apiUrl: string) {
  const proc = spawn({
    cmd: [process.execPath, "run", CLI_ENTRY, "admin", "mesh", ...args],
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      TMPDIR: tmpdir(),
      NEMAR_CONFIG_DIR: home,
      TEST_API_URL: apiUrl,
      NEMAR_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return { stdout, stderr, exitCode: await proc.exited };
}

describe("mesh sync", () => {
  test("loops until activated, sends force until the check answers, and exits 0", async () => {
    const server = startServer({
      steps: [
        stepAnswer("load_started", 3, 0),
        stepAnswer("loaded_chunk", 3, 4000),
        stepAnswer("loaded_chunk", 3, 8000),
        stepAnswer("activated", 3),
      ],
    });
    try {
      const r = await runCli(["sync", "--force"], server.url);
      expect(r.exitCode).toBe(0);
      expect(server.syncBodies).toEqual([{ force: true }, {}, {}, {}]);
      const lines = r.stdout.trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain("load_started");
      expect(lines[1]).toMatch(/loaded_chunk\s+release 3\s+cursor 4,000/);
      expect(lines[2]).toMatch(/loaded_chunk\s+release 3\s+cursor 8,000/);
      expect(lines[3]).toMatch(/activated\s+release 3\s+cursor -/);
    } finally {
      server.stop();
    }
  });

  test("force reaches the check behind two purges, and only the steps up to it", async () => {
    const server = startServer({
      steps: [
        stepAnswer("purged", 1),
        stepAnswer("purged", 1),
        stepAnswer("load_started", 3, 0),
        stepAnswer("loaded_chunk", 3, 4000),
        stepAnswer("activated", 3),
      ],
    });
    try {
      const r = await runCli(["sync", "--force"], server.url);
      expect(r.exitCode).toBe(0);
      expect(server.syncBodies).toEqual([
        { force: true },
        { force: true },
        { force: true },
        {},
        {},
      ]);
    } finally {
      server.stop();
    }
  });

  test("a check that fails ends the forced loop without a second forced call", async () => {
    const server = startServer({ steps: [stepAnswer("purged", 1), stepAnswer("failed")] });
    try {
      const r = await runCli(["sync", "--force"], server.url);
      expect(r.exitCode).toBe(1);
      expect(server.syncBodies).toEqual([{ force: true }, { force: true }]);
    } finally {
      server.stop();
    }
  });

  test("without --force no step sends force, and a failed step stops the loop with exit 1", async () => {
    const server = startServer({
      steps: [stepAnswer("load_started", 3, 0), stepAnswer("failed", 3, 0)],
    });
    try {
      const r = await runCli(["sync"], server.url);
      expect(r.exitCode).toBe(1);
      expect(server.syncBodies).toEqual([{}, {}]);
      expect(`${r.stdout}${r.stderr}`).toContain("The sync stopped at failed.");
    } finally {
      server.stop();
    }
  });

  for (const [step, exitCode] of [
    ["idle", 0],
    ["checked_unchanged", 0],
    ["activation_refused", 1],
    ["abandoned", 1],
    ["skipped_refused", 1],
  ] as const) {
    test(`${step} ends the loop at once with exit ${exitCode}`, async () => {
      const server = startServer({ steps: [stepAnswer(step)] });
      try {
        const r = await runCli(["sync", "--json"], server.url);
        expect(r.exitCode).toBe(exitCode);
        expect(server.syncBodies).toHaveLength(1);
        const out = JSON.parse(r.stdout) as { steps: { step: string }[]; state: unknown };
        expect(out.steps.map((s) => s.step)).toEqual([step]);
        expect(out.state).toEqual(mirrorState());
      } finally {
        server.stop();
      }
    });
  }

  test("stops after 200 steps that never end the sync, with exit 1", async () => {
    const server = startServer({ steps: [stepAnswer("loaded_chunk", 3, 1)] });
    try {
      const r = await runCli(["sync"], server.url);
      expect(r.exitCode).toBe(1);
      expect(server.syncBodies).toHaveLength(200);
      expect(`${r.stdout}${r.stderr}`).toContain("did not end within 200 steps");
    } finally {
      server.stop();
    }
  });

  test("a refused request exits 1 after one call", async () => {
    const server = startServer({ syncStatus: 403 });
    try {
      const r = await runCli(["sync"], server.url);
      expect(r.exitCode).toBe(1);
      expect(server.syncBodies).toHaveLength(1);
      expect(`${r.stdout}${r.stderr}`).toContain("Admin access required");
    } finally {
      server.stop();
    }
  });
});

describe("mesh status", () => {
  const status = {
    state: mirrorState({
      active: release({
        generation: 2,
        state: "active",
        cursor: 31110,
        descriptorCount: 31110,
        termCount: 267023,
        activatedAt: AT,
      }),
      loading: release({ generation: 3, meshYear: 2027, cursor: 8000, lastError: "HTTP 503" }),
    }),
    freshness: { status: "stale", reasons: ["newer_release_unloaded"] },
  };

  test("prints the active release, the load, the last check, the newest file and freshness", async () => {
    const server = startServer({ status });
    try {
      const r = await runCli(["status"], server.url);
      expect(r.exitCode).toBe(0);
      expect(server.paths.filter((p) => p.includes("/admin/"))).toEqual(["GET /admin/mesh"]);
      expect(r.stdout).toContain("Freshness: stale (newer_release_unloaded)");
      expect(r.stdout).toContain(
        "Active: desc2026.gz, release 2 (Last-Modified Wed, 12 Aug 2026 18:33:47 GMT",
      );
      expect(r.stdout).toContain("31,110 descriptors, 267,023 terms");
      expect(r.stdout).toContain(`activated at ${AT}`);
      expect(r.stdout).toContain("Loading: desc2027.gz, release 3");
      expect(r.stdout).toContain("cursor 8,000");
      expect(r.stdout).toContain("last error: HTTP 503");
      expect(r.stdout).toContain(`Last check: ${AT}, ok; last success ${AT}`);
      expect(r.stdout).toContain("Newest file seen: desc2026.gz");
    } finally {
      server.stop();
    }
  });

  test("--json prints the route's answer as it came", async () => {
    const server = startServer({ status });
    try {
      const r = await runCli(["status", "--json"], server.url);
      expect(r.exitCode).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual(status);
    } finally {
      server.stop();
    }
  });
});
