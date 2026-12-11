import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  channelSearchRoutes,
  cohortRoutes,
  eventSearchRoutes,
  subjectSearchRoutes,
} from "../src/routes/entity-search";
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

describe("entity search & cohort endpoints (#1888)", () => {
  let sqlite: Database;
  let app: Hono<{ Bindings: Bindings; Variables: Variables }>;

  beforeAll(() => {
    sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE datasets (
        id TEXT PRIMARY KEY,
        title TEXT,
        doi TEXT,
        license TEXT,
        current_version TEXT,
        modalities TEXT,
        has_hed INTEGER,
        electrode_system TEXT,
        sampling_frequency_hz REAL,
        age_min_years REAL,
        age_max_years REAL,
        enrichment_json TEXT,
        is_public INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO datasets (
        id, title, doi, license, current_version, modalities, has_hed,
        electrode_system, sampling_frequency_hz, age_min_years, age_max_years, enrichment_json, is_public
      ) VALUES
        ('nm000103', 'Face Perception', '10.82901/nemar.nm000103', 'CC0-1.0', '1.0.0', 'eeg', 1, '10-10', 500, 18, 35, '{"channels":["C3","C4","Cz"],"diagnosis":"Healthy"}', 1),
        ('on002718', 'Parkinson Rest', '10.82901/nemar.on002718', 'CC-BY-4.0', '1.0.0', 'eeg', 0, '10-20', 250, 55, 78, '{"channels":["Fp1","Fp2"],"diagnosis":"Parkinson"}', 1);
    `);

    app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.env = { DB: createTestD1(sqlite) } as unknown as Bindings;
      await next();
    });
    app.route("/events", eventSearchRoutes);
    app.route("/channels", channelSearchRoutes);
    app.route("/subjects", subjectSearchRoutes);
    app.route("/cohorts", cohortRoutes);
  });

  afterAll(() => {
    sqlite.close();
  });

  test("GET /events/search filters by hed", async () => {
    const res = await app.fetch(new Request("http://localhost/events/search?hed=Visual-presentation"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<{ dataset_id: string }>; total: number };
    expect(body.total).toBe(1);
    expect(body.results[0]?.dataset_id).toBe("nm000103");
  });

  test("GET /channels/search filters by channels_include and sampling_frequency", async () => {
    const res = await app.fetch(
      new Request("http://localhost/channels/search?channels_include=C3,C4,Cz&sampling_frequency=500.."),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<{ dataset_id: string }>; total: number };
    expect(body.total).toBe(1);
    expect(body.results[0]?.dataset_id).toBe("nm000103");
  });

  test("GET /subjects/search filters by age range and diagnosis", async () => {
    const res = await app.fetch(
      new Request("http://localhost/subjects/search?min_age=60&diagnosis=Parkinson"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<{ dataset_id: string }>; total: number };
    expect(body.total).toBe(1);
    expect(body.results[0]?.dataset_id).toBe("on002718");
  });

  test("POST /cohorts returns reproducible cohort with citations", async () => {
    const res = await app.fetch(
      new Request("http://localhost/cohorts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "pd-cohort", min_age: 50 }),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      cohort_id: string;
      dataset_count: number;
      citations: Array<{ id: string; doi: string }>;
    };
    expect(body.cohort_id.startsWith("cohort_")).toBe(true);
    expect(body.dataset_count).toBe(1);
    expect(body.citations[0]?.id).toBe("on002718");
  });
});
