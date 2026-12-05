/**
 * CLI `nemar admin import metrics` (epic #2713, #2717), driven through the real entry point
 * (`bun run src/index.ts admin import metrics ...`) as a subprocess pointed at a local server via
 * TEST_API_URL. The server runs the REAL backend route, `GET /admin/imports/publish-metrics` from
 * `backend/src/routes/admin`, on a real SQLite database with the production schema, so what the
 * command prints is what the service computed, not a hand-written body.
 *
 * What is pinned: the route asked, plain by default and with `?backfill=1` for `--backfill`; the buckets, the median
 * and every open miss with its cause printed; an unknown printed as `unknown`, never 0; `--json`
 * prints the route's answer; a failed request exits 1.
 */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Server, spawn } from "bun";
import { Hono } from "hono";
import { adminRoutes } from "../backend/src/routes/admin";
import { hashApiKey } from "../backend/src/services/token";
import type { Bindings, Variables } from "../backend/src/types/bindings";
import { freshDb, realD1 } from "../backend/test/helpers/d1";

const CLI_ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const REPO_ROOT = join(import.meta.dir, "..");
const ADMIN_KEY = "import-metrics-cli-admin-key-0123456789abcdef012345";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Math.floor(Date.now() / 1000) * 1000;
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString();
const sqlite = (msAgo: number) => iso(msAgo).slice(0, 19).replace("T", " ");

let configDir: string;
let db: Database;
let server: Server;
let requests: URL[];
let failWith: number | null;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), "nemar-import-metrics-cli-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ activeAccount: "pmcli", accounts: { pmcli: { apiKey: ADMIN_KEY } } }),
  );
  db = freshDb();
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('pmcli', 'pmcli@example.org', 'x', 'approved', 'admin', 1)`,
  );
  db.query(
    "INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES ((SELECT id FROM users WHERE username = 'pmcli'), ?, ?)",
  ).run(await hashApiKey(ADMIN_KEY), ADMIN_KEY.slice(0, 8));

  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  requests = [];
  failWith = null;
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/notices") return Response.json({ notices: [] });
      requests.push(url);
      if (failWith !== null) return Response.json({ error: "down" }, { status: failWith });
      // No OpenNeuro binding: a backfill with candidates would fail, and none is seeded.
      return app.fetch(req, { DB: realD1(db), ENVIRONMENT: "development" } as Bindings);
    },
  });
});

afterEach(() => {
  server.stop(true);
  rmSync(configDir, { recursive: true, force: true });
});

async function runCli(
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    NEMAR_CONFIG_DIR: configDir,
    TEST_API_URL: `http://localhost:${server.port}`,
    NEMAR_NO_UPDATE_CHECK: "1",
    NO_COLOR: "1",
  };
  env.FORCE_COLOR = undefined;
  env.CLICOLOR_FORCE = undefined;
  const proc = spawn({
    cmd: ["bun", "run", CLI_ENTRY, ...args],
    cwd: REPO_ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/** A published mirror timed at `hours`, and one snapshot seen three days ago and never imported. */
function seedWorld(): void {
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility, is_sandbox)
     VALUES ('on000101', 'x', 1, 'openneuro', 'ds000101', 'public', 0)`,
  ).run();
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, source_version, source_version_basis)
     VALUES ('on000101', '1.0.0', '10.82901/nemar.on000101.v1.0.0', '1.0.0', 'doi')`,
  ).run();
  const snap = db.prepare(
    "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES (?, '1.0.0', ?, ?)",
  );
  snap.run("ds000101", iso(5 * DAY), iso(5 * DAY));
  snap.run("ds000102", iso(3 * DAY), iso(3 * DAY));
  db.prepare(
    "INSERT INTO publication_requests (dataset_id, status, requested_by, approved_at) VALUES ('on000101', 'published', 1, ?)",
  ).run(sqlite(5 * DAY - 2 * HOUR));
}

describe("nemar admin import metrics", () => {
  test("prints the buckets, the median and each open miss with its cause", async () => {
    seedWorld();
    const r = await runCli(["admin", "import", "metrics"]);
    expect(r.exitCode).toBe(0);
    expect(requests.map((u) => `${u.pathname}${u.search}`)).toEqual([
      "/admin/imports/publish-metrics",
    ]);
    expect(r.stdout).toContain("under 6 h: 1   6 to 24 h: 0   over 24 h: 0   unknown: 0");
    expect(r.stdout).toContain("median: 2 h   p90: 2 h");
    expect(r.stdout).toContain("Not public 24 h after the snapshot: 1");
    expect(r.stdout).toMatch(/ds000102 +- +1\.0\.0 +7\d(\.\d+)? h {2}not-yet-dispatched/);
    // A plain run asks for no backfill, so it reports none.
    expect(r.stdout).not.toContain("Snapshot backfill");
  });

  test("nothing measured prints unknown, never 0", async () => {
    const r = await runCli(["admin", "import", "metrics", "--backfill"]);
    expect(r.exitCode).toBe(0);
    expect(requests.map((u) => u.search)).toEqual(["?backfill=1"]);
    expect(r.stdout).toContain("Snapshot backfill: asked about 0 older mirror(s)");
    expect(r.stdout).toContain("median: unknown   p90: unknown");
    expect(r.stdout).not.toContain("median: 0");
    expect(r.stdout).toContain("figures are unknown old at the median, unknown at the oldest");
    expect(r.stdout).toContain("No discovery scan has recorded a snapshot time yet");
  });

  test("--json prints the route's answer", async () => {
    seedWorld();
    const r = await runCli(["admin", "import", "metrics", "--json"]);
    expect(r.exitCode).toBe(0);
    const body = JSON.parse(r.stdout) as {
      open: { misses: { source_id: string; cause: string }[] };
    };
    expect(body.open.misses.map((m) => [m.source_id, m.cause])).toEqual([
      ["ds000102", "not-yet-dispatched"],
    ]);
  });

  test("a failed request exits 1", async () => {
    failWith = 500;
    const r = await runCli(["admin", "import", "metrics"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Publish metrics failed");
  });
});
