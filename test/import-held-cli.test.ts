/**
 * CLI `nemar admin import held` (epic #2713, #2715, ADR 0157), driven through the real entry point
 * (`bun run src/index.ts admin import held ...`) as a subprocess pointed at a local `Bun.serve()`
 * stand-in. The stand-in runs the REAL backend route, `GET /admin/imports/held` from
 * `backend/src/routes/admin`, on a real SQLite database with the production schema, so what the
 * command prints is what the route computed, not a hand-written body.
 *
 * What is pinned: the route asked; each held mirror printed with its cause, its hours held and its
 * hours since the snapshot, an unknown snapshot printed as `unknown`, never 0; `--json` prints the
 * route's answer; a failed request exits 1.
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
import type { HeldImportsResponse } from "../shared/contract/publish-metrics";

const CLI_ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const REPO_ROOT = join(import.meta.dir, "..");
const ADMIN_KEY = "import-held-cli-admin-key-0123456789abcdef0123456789";
const HOUR = 3_600_000;

let configDir: string;
let db: Database;
let server: Server;
let requests: URL[];
let failWith: number | null;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), "nemar-import-held-cli-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ activeAccount: "heldcli", accounts: { heldcli: { apiKey: ADMIN_KEY } } }),
  );
  db = freshDb();
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('heldcli', 'heldcli@example.org', 'x', 'approved', 'admin', 1)`,
  );
  db.query(
    "INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES ((SELECT id FROM users WHERE username = 'heldcli'), ?, ?)",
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

const sqlite = (msAgo: number) =>
  new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace("T", " ");

/**
 * Two held mirrors, each finalized: one awaiting a person for a photograph, held 30 hours, its snapshot seen 50
 * hours ago; one blocked by BIDS validation, with no snapshot NEMAR has seen.
 */
function seedWorld(): void {
  for (const [id, status, block] of [
    ["on000101", "requested", null],
    ["on000102", "blocked", "bids_validation_pending"],
  ] as const) {
    db.run(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility, is_sandbox)
       VALUES (?, 'x', 1, 'openneuro', ?, 'private', 0)`,
      [id, `ds${id.slice(2)}`],
    );
    // Finalized: complete, its data check recorded (ADR 0156), so the release gate holds neither.
    db.run(
      `INSERT INTO import_jobs (dataset_id, source, source_id, stage, status, data_verified_commit)
       VALUES (?, 'openneuro', ?, 'finalize', 'complete', ?)`,
      [id, `ds${id.slice(2)}`, "c".repeat(40)],
    );
    db.run(
      `INSERT INTO publication_requests (dataset_id, requested_by, status, block_reason, requested_at,
                                         held_cause, held_since)
       VALUES (?, 1, ?, ?, ?, ?, ?)`,
      [
        id,
        status,
        block,
        sqlite(40 * HOUR),
        status === "requested" ? "photo-or-face" : null,
        status === "requested" ? sqlite(30 * HOUR) : null,
      ],
    );
  }
  db.run(
    "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES ('ds000101', '1.0.0', ?, ?)",
    [
      new Date(Date.now() - 50 * HOUR).toISOString(),
      new Date(Date.now() - 50 * HOUR).toISOString(),
    ],
  );
}

describe("nemar admin import held", () => {
  test("prints each held mirror with its cause, hours held and hours since the snapshot", async () => {
    seedWorld();
    const r = await runCli(["admin", "import", "held"]);
    expect(r.exitCode).toBe(0);
    expect(requests.map((u) => `${u.pathname}${u.search}`)).toEqual(["/admin/imports/held"]);
    expect(r.stdout).toContain("Held OpenNeuro mirrors: 2");
    // Longest held first: the blocked one waits since its request (40 h).
    expect(r.stdout).toMatch(
      /on000102 +\d+ bids-pending +(39\.9\d|40(\.0\d)?) h +unknown {2}blocked/,
    );
    expect(r.stdout).toMatch(
      /on000101 +\d+ photo-or-face +(29\.9\d|30(\.0\d)?) h +(49\.9\d|50(\.0\d)?) h {2}requested/,
    );
    expect(r.stdout.indexOf("on000102")).toBeLessThan(r.stdout.indexOf("on000101"));
    expect(r.stdout).not.toMatch(/ 0 h/);
  });

  test("a mirror still short on time after its re-screen shows the spent re-screen", async () => {
    seedWorld();
    db.run(
      `UPDATE publication_requests SET held_cause = 'no-rule',
              held_detail = 'screen_incomplete: time, re-screened', held_at = ?
        WHERE dataset_id = 'on000101'`,
      [sqlite(HOUR)],
    );
    const r = await runCli(["admin", "import", "held"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/on000101 +\d+ no-rule .*screen_incomplete: time, re-screened/);
  });

  test("no held mirror says so", async () => {
    const r = await runCli(["admin", "import", "held"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("No OpenNeuro mirror is held.");
  });

  test("--json prints the route's answer", async () => {
    seedWorld();
    const r = await runCli(["admin", "import", "held", "--json"]);
    expect(r.exitCode).toBe(0);
    const body = JSON.parse(r.stdout) as HeldImportsResponse;
    expect(body.held.map((h) => [h.dataset_id, h.cause, h.hours_since_snapshot === null])).toEqual([
      ["on000102", "bids-pending", true],
      ["on000101", "photo-or-face", false],
    ]);
  });

  test("a failed request exits 1", async () => {
    failWith = 500;
    const r = await runCli(["admin", "import", "held"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Held imports failed");
  });
});
