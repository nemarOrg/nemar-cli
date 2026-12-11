import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { publicImportRoutes } from "../src/routes/imports";
import { probeOpenNeuroUpstreamS3 } from "../src/services/import-retry";
import type { Bindings, Variables } from "../src/types/bindings";

function createTestD1(db: Database): D1Database {
  return {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
          const row = db.query(sql).get(...(bound as never[]));
          return (row ?? null) as T | null;
        },
        async all<T>() {
          const results = db.query(sql).all(...(bound as never[])) as T[];
          return { results, success: true, meta: { changes: 0 } };
        },
        async run() {
          const info = db.query(sql).run(...(bound as never[]));
          return { success: true, meta: { changes: info.changes } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;
}

describe("public GET /imports/:id", () => {
  let sqlite: Database;
  let app: Hono<{ Bindings: Bindings; Variables: Variables }>;

  beforeAll(() => {
    sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE import_jobs (
        dataset_id TEXT PRIMARY KEY,
        source_id TEXT,
        status TEXT NOT NULL,
        quarantine_reason TEXT,
        blocklisted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
      );
      INSERT INTO import_jobs (dataset_id, source_id, status, quarantine_reason, blocklisted, updated_at)
      VALUES
        ('on008940', 'ds008940', 'failed', 'upstream_403_after_window', 1, '2026-12-01T00:00:00Z'),
        ('on004362', 'ds004362', 'complete', NULL, 0, '2026-12-02T00:00:00Z');
    `);

    app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.env = { DB: createTestD1(sqlite) } as unknown as Bindings;
      await next();
    });
    app.route("/imports", publicImportRoutes);
  });

  afterAll(() => {
    sqlite.close();
  });

  test("returns import status by OpenNeuro ds* id", async () => {
    const res = await app.fetch(new Request("http://localhost/imports/ds008940"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.dataset_id).toBe("on008940");
    expect(body.source_id).toBe("ds008940");
    expect(body.status).toBe("failed");
    expect(body.quarantine_reason).toBe("upstream_403_after_window");
    expect(body.blocklisted).toBe(true);
  });

  test("returns import status by NEMAR on* id", async () => {
    const res = await app.fetch(new Request("http://localhost/imports/on004362"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.dataset_id).toBe("on004362");
    expect(body.status).toBe("complete");
    expect(body.blocklisted).toBe(false);
  });

  test("returns 404 for unknown dataset id", async () => {
    const res = await app.fetch(new Request("http://localhost/imports/ds999999"));
    expect(res.status).toBe(404);
  });

  test("returns 400 for malformed id", async () => {
    const res = await app.fetch(new Request("http://localhost/imports/not-an-id"));
    expect(res.status).toBe(400);
  });
});

describe("probeOpenNeuroUpstreamS3", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/ds008940/dataset_description.json") {
          return new Response(null, { status: 200 });
        }
        if (path === "/ds008858/dataset_description.json") {
          return new Response(null, { status: 403 });
        }
        return new Response(null, { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  test("returns true when OpenNeuro S3 returns 200", async () => {
    expect(await probeOpenNeuroUpstreamS3("ds008940", { baseUrl })).toBe(true);
  });

  test("returns false when OpenNeuro S3 returns 403", async () => {
    expect(await probeOpenNeuroUpstreamS3("ds008858", { baseUrl })).toBe(false);
  });

  test("returns false for non-ds id", async () => {
    expect(await probeOpenNeuroUpstreamS3("on008940", { baseUrl })).toBe(false);
  });
});
