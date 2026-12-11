import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { recordingRoutes } from "../src/routes/recordings";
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

describe("GET /recordings and GET /recordings/count", () => {
  let sqlite: Database;
  let app: Hono<{ Bindings: Bindings; Variables: Variables }>;

  beforeAll(() => {
    sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE datasets (
        id TEXT PRIMARY KEY,
        is_public INTEGER NOT NULL DEFAULT 1,
        current_version TEXT
      );
      INSERT INTO datasets (id, is_public, current_version) VALUES
        ('on002718', 1, '1.0.0'),
        ('nm000104', 1, '1.0.0'),
        ('nm000999', 0, '1.0.0');
    `);

    const objects = new Map<string, string>([
      [
        "on002718/version/v1.0.0-records.json",
        JSON.stringify({
          records: [
            {
              dataset: "on002718",
              bids_relpath: "sub-012/eeg/sub-012_task-RestingState_eeg.set",
              datatype: "eeg",
              file_extension: ".set",
              entities: { subject: "012", task: "RestingState" },
              signal_summary: { sampling_frequency: 500, n_channels: 64, duration_seconds: 120 },
            },
            {
              dataset: "on002718",
              bids_relpath: "sub-013/eeg/sub-013_task-Oddball_eeg.set",
              datatype: "eeg",
              file_extension: ".set",
              entities: { subject: "013", task: "Oddball" },
              signal_summary: { sampling_frequency: 250, n_channels: 32, duration_seconds: 90 },
            },
          ],
        }),
      ],
      [
        "nm000104/version/v1.0.0-records.json",
        JSON.stringify({
          records: [
            {
              dataset: "nm000104",
              bids_relpath: "sub-001/eeg/sub-001_task-RestingState_eeg.bdf",
              datatype: "eeg",
              file_extension: ".bdf",
              entities: { subject: "001", task: "RestingState" },
              signal_summary: { sampling_frequency: 512, n_channels: 128, duration_seconds: 300 },
            },
          ],
        }),
      ],
    ]);

    const bucket = {
      async get(key: string) {
        const body = objects.get(key);
        if (!body) return null;
        return {
          async json() {
            return JSON.parse(body);
          },
          async text() {
            return body;
          },
        };
      },
    };

    app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.env = { DB: createTestD1(sqlite), DATA_BUCKET: bucket } as unknown as Bindings;
      await next();
    });
    app.route("/recordings", recordingRoutes);
  });

  afterAll(() => {
    sqlite.close();
  });

  test("filters by task, sampling_frequency, and nchans", async () => {
    const res = await app.fetch(
      new Request(
        "http://localhost/recordings?task=RestingState&sampling_frequency=500..1000&nchans=64..",
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recordings: Array<{ dataset: string }>; total: number };
    expect(body.total).toBe(2);
    expect(body.recordings.map((r) => r.dataset).sort()).toEqual(["nm000104", "on002718"]);
  });

  test("filters by dataset and subject and supports /count", async () => {
    const res = await app.fetch(
      new Request("http://localhost/recordings/count?dataset=on002718&subject=012"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number };
    expect(body.count).toBe(1);
  });

  test("paginates with limit and offset", async () => {
    const res = await app.fetch(new Request("http://localhost/recordings?limit=1&offset=1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recordings: unknown[]; total: number; limit: number; offset: number };
    expect(body.total).toBe(3);
    expect(body.recordings).toHaveLength(1);
    expect(body.limit).toBe(1);
    expect(body.offset).toBe(1);
  });
});
