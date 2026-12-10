import { expect, test } from "bun:test";
import worker from "../src/index";
import { hashApiKey } from "../src/services/token";
import type { Bindings } from "../src/types/bindings";
import { COMPUTE_KEYS } from "./helpers/compute-app";
import { seedUser } from "./helpers/compute-seed";
import { miniflareD1ForFile } from "./helpers/miniflare-d1";

const kept = miniflareD1ForFile({
  async seed(db) {
    for (const role of ["admin", "owner", "member"] as const) {
      const key = COMPUTE_KEYS[role];
      const id = await seedUser(db, { role });
      await db
        .prepare("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)")
        .bind(id, await hashApiKey(key), key.slice(0, 8))
        .run();
    }
    await db.batch([
      db.prepare(`INSERT INTO job_heartbeats
        (job_id, source, first_seen_at, last_ok_at, last_outcome, updated_at)
        VALUES ('tick-30m', 'worker', '2020-01-01 00:00:00', '2020-01-01 00:00:00',
                'ok', '2020-01-01 00:00:00')`),
      db.prepare(`INSERT INTO credential_states VALUES
        ('fixture-private-label', 'ci', 'expiring', '2026-12-02 08:17:00', '2026-11-27 03:00:00'),
        ('fixture-other-label', 'host', 'expiring', '2026-12-09 00:00:00', '2026-11-27 03:00:00'),
        ('fixture-worker-label', 'worker', 'no_expiry', NULL, '2026-11-27 03:00:00')`),
      // Identical starts exercise the id tie-breaker at the 48-row boundary.
      db.prepare(`WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < 50)
        INSERT INTO scheduled_tick_runs (id, cron, started_at)
        SELECT id, '*/30 * * * *', '2026-11-29 03:00:00' FROM n`),
      db.prepare(`UPDATE scheduled_tick_runs
        SET cron = '0 3 * * *', finished_at = '2026-11-29 03:00:10',
            jobs = 8, jobs_failed = 0, d1_calls = 21, d1_statements = 34
        WHERE id = 50`),
    ]);
  },
});
const ctx = {
  waitUntil: (promise: Promise<unknown>) => {
    void promise.catch(() => {});
  },
  passThroughOnException: () => {},
} as ExecutionContext;

function readLedger(key?: string): Promise<Response> {
  return worker.fetch(
    new Request("http://127.0.0.1/admin/heartbeats", {
      headers: key ? { authorization: `Bearer ${key}` } : {},
    }),
    { DB: kept.d1, ENVIRONMENT: "test" } as Bindings,
    ctx,
  );
}

test("an admin gets the evaluated jobs, latest ticks with D1 counts, and credential states", async () => {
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
        row: expect.objectContaining({
          job_id: "tick-30m",
          last_ok_at: "2020-01-01 00:00:00",
          last_outcome: "ok",
        }),
        status: "late",
      }),
      expect.objectContaining({ id: "tick-daily", row: null, status: "unreadable" }),
    ]),
    credentials: expect.arrayContaining([
      {
        label: "fixture-private-label",
        source: "ci",
        state: "expiring",
        expires_at: "2026-12-02 08:17:00",
        checked_at: "2026-11-27 03:00:00",
      },
    ]),
    credential_counts: { ok: 0, expiring: 2, expired: 0, rejected: 0, no_expiry: 1 },
  });
  expect(body.ticks[0]).toMatchObject({
    cron: "0 3 * * *",
    started_at: "2026-11-29 03:00:00",
    d1_calls: 21,
    d1_statements: 34,
  });
  expect(body.ticks[1]).toMatchObject({ d1_calls: null, d1_statements: null });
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
  expect(await res.text()).not.toMatch(/fixture-private-label|credential_counts/);
});

test("a request without a key receives 401", async () => {
  expect((await readLedger()).status).toBe(401);
});
