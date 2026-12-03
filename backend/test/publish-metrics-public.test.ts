/**
 * The public `GET /stats/openneuro-mirror` (epic #2713, #2717), through the `api` mounts the
 * Worker serves (`/stats` and `/nemar/stats`), on a real SQLite database.
 *
 * What is pinned: no authentication; aggregates only, so no dataset id and no source id appears
 * anywhere in the body; a private mirror's figures never reach it (a dataset published slowly and
 * since made private moves no bucket, and its availability is not counted); unknown stays null,
 * never 0; the answer is cached for 300 seconds; and it never asks OpenNeuro.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { STATS_MAX_AGE, statsRoutes } from "../src/routes/stats";
import type { Bindings, Variables } from "../src/types/bindings";
import { InMemoryCache } from "./helpers/cache";
import { freshDb, realD1 } from "./helpers/d1";
import { startOpenNeuroStandin } from "./helpers/openneuro-standin";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Math.floor(Date.now() / 1000) * 1000;
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString();
const sqlite = (msAgo: number) => iso(msAgo).slice(0, 19).replace("T", " ");

let db: Database;
let openneuro: ReturnType<typeof startOpenNeuroStandin>;

beforeAll(() => {
  openneuro = startOpenNeuroStandin();
});
afterAll(() => openneuro.stop());
beforeEach(() => {
  db = freshDb();
  openneuro.reset();
});

/** The two mounts, as `backend/src/index.ts` makes them. */
function app(): Hono<{ Bindings: Bindings; Variables: Variables }> {
  const api = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  api.route("/stats", statsRoutes);
  const root = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  root.route("/nemar", api);
  root.route("/", api);
  return root;
}

function get(path = "/stats/openneuro-mirror"): Promise<Response> {
  return app().request(path, {}, {
    DB: realD1(db),
    ENVIRONMENT: "development",
    OPENNEURO_GRAPHQL_URL: openneuro.url,
  } as Bindings);
}

/** A mirror published `hours` after its clock started, with an availability summary. */
function seedMirror(
  num: number,
  visibility: "public" | "private",
  hours: number,
  pct: number | null,
): void {
  const id = `on${String(num).padStart(6, "0")}`;
  const source = `ds${String(num).padStart(6, "0")}`;
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility, is_sandbox)
     VALUES (?, ?, 1, 'openneuro', ?, ?, 0)`,
  ).run(id, `Dataset ${id}`, source, visibility);
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, created_at, source_version, source_version_basis)
     VALUES (?, '1.0.0', ?, ?, '1.0.0', 'doi')`,
  ).run(id, `10.82901/nemar.${id}.v1.0.0`, sqlite(5 * DAY));
  db.prepare(
    "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES (?, '1.0.0', ?, ?)",
  ).run(source, iso(10 * DAY), iso(10 * DAY));
  db.prepare(
    `INSERT INTO publication_requests (dataset_id, status, requested_by, approved_at)
     VALUES (?, 'published', 1, ?)`,
  ).run(id, sqlite(10 * DAY - hours * HOUR));
  db.prepare(
    `INSERT INTO dataset_availability (dataset_id, version, complete, pct_bytes, files_present, files_declared, generated_at)
     VALUES (?, '1.0.0', ?, ?, 1, 2, ?)`,
  ).run(id, pct === 1 ? 1 : 0, pct, iso(2 * HOUR));
}

describe("GET /stats/openneuro-mirror", () => {
  beforeEach(() => {
    seedMirror(101, "public", 2, 1);
    seedMirror(102, "public", 10, 0.5);
    // Published 200 hours late, and private now: its figures must not reach the public answer.
    seedMirror(103, "private", 200, 0.1);
    // Seen three days ago, never imported: an open miss, which the public answer does not carry.
    db.prepare(
      "INSERT INTO openneuro_snapshot_times (source_id, tag, created_at, first_seen_at) VALUES ('ds000104', '1.0.0', ?, ?)",
    ).run(iso(3 * DAY), iso(3 * DAY));
  });

  test("answers without authentication, with aggregates over public mirrors only", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & {
      time_to_publish: Record<string, unknown>;
      availability: Record<string, unknown>;
    };
    expect(body.time_to_publish).toEqual({
      buckets: { under_6h: 1, "6h_to_24h": 1, over_24h: 0, unknown: 0 },
      median_hours: 6,
      p90_hours: 9.2,
    });
    expect(body.availability).toMatchObject({
      mirrors: 2,
      complete: 1,
      under_90_pct: 1,
      unknown: 0,
      pct_bytes_deciles: [0, 0, 0, 0, 0, 1, 0, 0, 0, 1],
    });
    expect(typeof body.generated_at).toBe("string");
    expect(body.window_days).toBe(30);
    expect(body.target_hours).toBe(24);
    // Exactly these keys: no open misses, no re-pull detail, no backfill.
    expect(Object.keys(body).sort()).toEqual([
      "availability",
      "generated_at",
      "measured_since",
      "target_hours",
      "time_to_publish",
      "window_days",
    ]);
  });

  test("the body names no dataset: no on, ds or nm id, and no dataset name", async () => {
    const text = await (await get()).text();
    expect(text).not.toMatch(/\b(on|ds|nm)\d{6}\b/);
    expect(text).not.toContain("Dataset on");
    expect(text).not.toContain("misses");
  });

  test("the same answer is served at /nemar/stats/openneuro-mirror", async () => {
    const res = await get("/nemar/stats/openneuro-mirror");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { availability: { mirrors: number } }).availability.mirrors).toBe(
      2,
    );
  });

  test("cached for 300 seconds", async () => {
    const res = await get();
    expect(STATS_MAX_AGE).toBe(300);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=300");
  });

  test("never asks OpenNeuro, even with older mirrors left to backfill", async () => {
    db.prepare(
      `INSERT INTO datasets (dataset_id, name, owner_user_id, source, source_id, visibility, is_sandbox)
       VALUES ('on003645', 'x', 1, 'openneuro', 'ds003645', 'public', 0)`,
    ).run();
    db.prepare(
      `INSERT INTO dataset_versions (dataset_id, version, doi, source_version, source_version_basis)
       VALUES ('on003645', '1.0.0', '10.82901/nemar.on003645.v1.0.0', '2.0.0', 'doi')`,
    ).run();
    await get();
    expect(openneuro.log).toEqual([]);
  });
});

describe("GET /stats/openneuro-mirror with nothing measured", () => {
  test("unknown stays null, never 0", async () => {
    const body = (await (await get()).json()) as {
      measured_since: string | null;
      time_to_publish: { median_hours: number | null; p90_hours: number | null };
      availability: { generated_at_age_hours: { median: number | null; oldest: number | null } };
    };
    expect(body.measured_since).toBeNull();
    expect(body.time_to_publish.median_hours).toBeNull();
    expect(body.time_to_publish.p90_hours).toBeNull();
    expect(body.availability.generated_at_age_hours).toEqual({ median: null, oldest: null });
  });

  test("a broken database is a 503 that is not cached, never a page of zeros", async () => {
    db.run("DROP TABLE openneuro_snapshot_times");
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("the edge cache", () => {
  test("stores a clean answer: no header of the caller that filled it, and serves it again", async () => {
    const cache = new InMemoryCache();
    const original = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = { default: cache };
    try {
      let n = 0;
      // Stands in for the per-request middleware the Worker runs before every route (CORS,
      // rate-limit and request-id headers set on the context ahead of the handler).
      const api = new Hono<{ Bindings: Bindings; Variables: Variables }>();
      api.use("*", async (c, next) => {
        n++;
        c.header("X-Request-Id", `req-${n}`);
        c.header("Access-Control-Allow-Origin", `https://caller-${n}.example`);
        await next();
      });
      api.route("/stats", statsRoutes);
      const envFor = { DB: realD1(db), ENVIRONMENT: "development" } as Bindings;

      const first = await api.request("/stats/openneuro-mirror", {}, envFor);
      expect(first.status).toBe(200);
      const stored = await cache.match(new Request("http://localhost/stats/openneuro-mirror"));
      expect(stored).toBeDefined();
      expect(stored?.headers.get("X-Request-Id")).toBeNull();
      expect(stored?.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(stored?.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=300");

      // A second caller gets the stored body, never the first caller's headers.
      db.run("DROP TABLE dataset_availability"); // a recomputation would now fail with a 503
      const second = await api.request("/stats/openneuro-mirror", {}, envFor);
      expect(second.status).toBe(200);
      expect(second.headers.get("Access-Control-Allow-Origin")).not.toBe(
        "https://caller-1.example",
      );
      expect(await second.text()).toBe(await first.text());
    } finally {
      (globalThis as { caches?: unknown }).caches = original;
    }
  });
});
