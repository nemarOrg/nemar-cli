/**
 * The availability sweep over every mirror after a deploy (epic #2713 seam review):
 * `POST /admin/datasets/availability-report-sweep?summary-passes=N` runs the summary backfill N
 * passes of 50 in one invocation, clamped to what one invocation's D1 allowance holds.
 *
 * Real engine: bun:sqlite behind realD1 with every migration, the real admin middleware with a
 * seeded admin token, the route through Hono's `app.request()`. GitHub's raw host is a
 * `Bun.serve()` stand-in (GITHUB_RAW_BASE) that answers each repository's committed
 * `.nemar/availability-report.json`, or 404 for the ones a test names; the datasets token is a PAT.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { Hono } from "hono";
import { D1_QUERIES_PER_INVOCATION } from "../src/lib/invocation-budget";
import { adminRoutes } from "../src/routes/admin";
import {
  AVAILABILITY_SUMMARY_BACKFILL_MAX,
  AVAILABILITY_SUMMARY_PASSES_MAX,
  AVAILABILITY_SUMMARY_PASS_D1_MAX,
} from "../src/services/availability-report";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const ADMIN_KEY = "avsummary-admin-key-0123456789abcdef0123456789abcdef";
const STAMPED_AT = "2026-12-01T00:00:00.000Z";

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let raw: Server;
let reads: string[];
let missing: Set<string>;

beforeAll(() => {
  raw = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const m = /^\/nemarDatasets\/([^/]+)\/main\/\.nemar\/availability-report\.json$/.exec(path);
      if (!m || req.headers.get("authorization") !== "Bearer test-pat") {
        return new Response("not found", { status: 404 });
      }
      const id = m[1] as string;
      reads.push(id);
      if (missing.has(id)) return new Response("not found", { status: 404 });
      return Response.json({
        dataset_id: id,
        version: "1.0.0",
        complete: true,
        generated_at: STAMPED_AT,
        completeness: {
          files_present: 3,
          files_declared: 3,
          bytes_present: 30,
          bytes_declared: 30,
          pct_bytes: 1,
        },
        missing: [],
      });
    },
  });
});
afterAll(() => raw.stop(true));

beforeEach(async () => {
  db = freshDb();
  reads = [];
  missing = new Set();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/admin", adminRoutes);
  db.run(
    `INSERT INTO users (username, email, password_hash, status, role, email_verified)
     VALUES ('avsummaryadmin', 'avsummaryadmin@example.org', 'x', 'approved', 'admin', 1)`,
  );
  const u = db
    .query<{ id: number }, []>("SELECT id FROM users WHERE username='avsummaryadmin'")
    .get();
  if (!u) throw new Error("seed: admin insert failed");
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    u.id,
    await hashApiKey(ADMIN_KEY),
    ADMIN_KEY.slice(0, 8),
  );
});

function env(): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "production",
    GITHUB_ADMIN_PAT: "test-pat",
    GITHUB_RAW_BASE: `http://127.0.0.1:${raw.port}`,
  } as unknown as Bindings;
}

/** `n` mirrors whose report the sweep committed before `dataset_availability` existed. */
function seedStamped(n: number): string[] {
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) {
    const id = `on${String(700000 + i).padStart(6, "0")}`;
    db.run(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, visibility, is_sandbox, github_repo,
                             source, source_id, sweep_stamps)
       VALUES (?, 'A mirror', 1, 'private', 0, ?, 'openneuro', ?, json_object('availability_report_at', ?))`,
      [id, `nemarDatasets/${id}`, `ds${id.slice(2)}`, STAMPED_AT],
    );
    ids.push(id);
  }
  return ids;
}

async function sweep(passes: string): Promise<{
  status: number;
  body: {
    summaries?: {
      passes: number;
      examined: number;
      written: number;
      failed: number;
      remaining: number | null;
    };
  };
}> {
  const res = await app.request(
    `/admin/datasets/availability-report-sweep?summary-passes=${passes}`,
    { method: "POST", headers: { Authorization: `Bearer ${ADMIN_KEY}` } },
    env(),
  );
  return { status: res.status, body: (await res.json()) as never };
}

const stored = () =>
  (db.query("SELECT COUNT(*) AS n FROM dataset_availability").get() as { n: number }).n;

describe("the availability summary sweep, several passes in one call", () => {
  test("the passes fit one invocation's D1 allowance", () => {
    expect(AVAILABILITY_SUMMARY_PASSES_MAX).toBe(8);
    expect(AVAILABILITY_SUMMARY_PASSES_MAX * AVAILABILITY_SUMMARY_PASS_D1_MAX).toBeLessThan(
      D1_QUERIES_PER_INVOCATION,
    );
    // About 650 mirrors: two calls of eight passes (400 each).
    expect(
      Math.ceil(650 / (AVAILABILITY_SUMMARY_PASSES_MAX * AVAILABILITY_SUMMARY_BACKFILL_MAX)),
    ).toBe(2);
  });

  test("one call covers more than the daily pass's 50, and stops when none is left", async () => {
    seedStamped(120);
    const r = await sweep("8");
    expect(r.status).toBe(200);
    // 50 + 50 + 20: the third pass found fewer than it may take, so nothing was left.
    expect(r.body.summaries).toEqual({
      passes: 3,
      examined: 120,
      written: 120,
      failed: 0,
      remaining: 0,
    });
    expect(stored()).toBe(120);
  });

  test("a call asking for more passes than the allowance holds runs the bound", async () => {
    seedStamped(AVAILABILITY_SUMMARY_PASSES_MAX * AVAILABILITY_SUMMARY_BACKFILL_MAX + 10);
    const r = await sweep("999");
    expect(r.body.summaries).toMatchObject({
      passes: AVAILABILITY_SUMMARY_PASSES_MAX,
      written: 400,
      remaining: 10,
    });
    // The next call finishes it.
    expect((await sweep("999")).body.summaries).toMatchObject({ written: 10, remaining: 0 });
  });

  test("one pass is the daily pass's 50; a read that fails is left for later, and counted", async () => {
    const ids = seedStamped(60);
    missing.add(ids[0] as string);
    const one = await sweep("1");
    expect(one.body.summaries).toMatchObject({ passes: 1, examined: 50, written: 49, failed: 1 });
    expect(one.body.summaries?.remaining).toBe(11);
    // The failed one goes to the back: the next pass reads the ten never tried first.
    reads = [];
    const two = await sweep("8");
    expect(reads.slice(0, 10)).not.toContain(ids[0]);
    expect(two.body.summaries).toMatchObject({ written: 10, remaining: 1 });
  });

  test("a bad pass count is refused", async () => {
    for (const bad of ["0", "-3", "x"]) {
      expect((await sweep(bad)).status).toBe(400);
    }
    expect(reads).toEqual([]);
  });
});
