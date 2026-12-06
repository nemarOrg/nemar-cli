import { afterAll, beforeAll, expect, test } from "bun:test";
import worker from "../src/index";
import type { Bindings } from "../src/types/bindings";
import { COMPUTE_KEYS, seedComputeUsers } from "./helpers/compute-app";
import { freshDb, realD1 } from "./helpers/d1";

const db = freshDb();
const env = { DB: realD1(db), ENVIRONMENT: "test" } as Bindings;
const ctx = {
  waitUntil: (promise: Promise<unknown>) => {
    void promise.catch(() => {});
  },
  passThroughOnException: () => {},
} as ExecutionContext;

beforeAll(async () => {
  await seedComputeUsers(db);
  db.run(`INSERT INTO job_heartbeats
    (job_id, source, first_seen_at, last_ok_at, last_outcome, updated_at)
    VALUES ('tick-30m', 'worker', '2020-01-01 00:00:00', '2020-01-01 00:00:00',
            'ok', '2020-01-01 00:00:00')`);
  db.run(`INSERT INTO credential_states VALUES
    ('fixture-private-label', 'ci', 'expiring', '2026-12-02 08:17:00', '2026-11-27 03:00:00')`);
  // Identical starts exercise the id tie-breaker at the 48-row boundary.
  db.run(`WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < 50)
    INSERT INTO scheduled_tick_runs (id, cron, started_at)
    SELECT id, '*/30 * * * *', '2026-11-29 03:00:00' FROM n`);
});

afterAll(() => db.close());

function readLedger(key?: string): Promise<Response> {
  return worker.fetch(
    new Request("http://127.0.0.1/admin/heartbeats", {
      headers: key ? { authorization: `Bearer ${key}` } : {},
    }),
    env,
    ctx,
  );
}

test("an admin gets the evaluated ledger, 48 latest ticks, and private credential details", async () => {
  const res = await readLedger(COMPUTE_KEYS.admin);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const body = await res.json();
  expect(body).toMatchObject({
    generated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    jobs: expect.arrayContaining([
      expect.objectContaining({
        id: "tick-30m",
        source: "worker",
        everyMinutes: 30,
        wired: true,
        row: expect.objectContaining({ job_id: "tick-30m", last_outcome: "ok" }),
        status: "late",
      }),
      expect.objectContaining({ id: "tick-daily", row: null, status: "unreadable" }),
    ]),
    credentials: [
      {
        label: "fixture-private-label",
        source: "ci",
        state: "expiring",
        expires_at: "2026-12-02 08:17:00",
        checked_at: "2026-11-27 03:00:00",
      },
    ],
  });
  expect(body.ticks.map((tick: { id: number }) => tick.id)).toEqual(
    Array.from({ length: 48 }, (_, i) => 50 - i),
  );
});

test("an owner can read the ledger", async () => {
  expect((await readLedger(COMPUTE_KEYS.owner)).status).toBe(200);
});

test("a member cannot read any ledger details", async () => {
  const res = await readLedger(COMPUTE_KEYS.member);
  expect(res.status).toBe(403);
  expect(await res.text()).not.toContain("fixture-private-label");
});

test("a request without a key receives 401", async () => {
  expect((await readLedger()).status).toBe(401);
});

test("a trigger that fires every minute does not crowd the others out: 48 newest ticks of each, newest first (MUTATION: one LIMIT 48 over all)", async () => {
  // 60 ticks of the every-minute trigger, all newer than every other row.
  db.run(`WITH RECURSIVE n(id) AS (SELECT 101 UNION ALL SELECT id + 1 FROM n WHERE id < 160)
    INSERT INTO scheduled_tick_runs (id, cron, started_at)
    SELECT id, '* * * * *', datetime('2026-12-05 00:00:00', '+' || (id - 100) || ' minutes') FROM n`);
  try {
    const body = (await (await readLedger(COMPUTE_KEYS.admin)).json()) as {
      ticks: Array<Record<string, unknown> & { id: number; cron: string }>;
    };
    const ids = (cron: string) => body.ticks.filter((t) => t.cron === cron).map((t) => t.id);
    expect(ids("* * * * *")).toEqual(Array.from({ length: 48 }, (_, i) => 160 - i));
    expect(ids("*/30 * * * *")).toEqual(Array.from({ length: 48 }, (_, i) => 50 - i));
    // Newest first over the whole list, so every tick of the newer trigger comes before the older one's.
    expect(body.ticks.map((t) => t.id)).toEqual([...ids("* * * * *"), ...ids("*/30 * * * *")]);
    // The columns of a tick row and no other.
    expect(Object.keys(body.ticks[0] ?? {}).sort()).toEqual(
      [
        "cron",
        "d1_calls",
        "d1_statements",
        "finished_at",
        "id",
        "jobs",
        "jobs_failed",
        "started_at",
      ].sort(),
    );
  } finally {
    db.run("DELETE FROM scheduled_tick_runs WHERE cron = '* * * * *'");
  }
});
