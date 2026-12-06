/**
 * The heartbeat ledger's Worker half (the ADR "Every scheduled job reports to one heartbeat ledger"):
 * `beat` reports a job to `job_heartbeats` when it settles and hands the job's own outcome back
 * unchanged, and `heartbeatHandlers` writes each tick's row and its trigger's heartbeat and completes
 * the row once every job has settled, with the invocation's D1 totals.
 *
 * Driven the way the entry point composes it, `guardD1Handlers(heartbeatHandlers(handlers))`, over a
 * real D1 (bun:sqlite with every migration applied, behind `realD1`) whose `scheduled` calls `beat` on
 * real statements. The ledger rows are read back from that database. A ledger fault is injected with
 * `interceptingD1`, which throws D1's own error text ahead of the real statement; the clock is injected,
 * so no assertion waits on time.
 *
 * MUTATIONS (each fails a case below): count a batch as one statement in the guard (case 2); make `beat`
 * return a fresh promise that resolves `undefined` on a rejection (case 1's catch); write the tick's end
 * without waiting for its beats (case 3); drop the catch around a job's upsert (case 4's one line); store
 * the error's message in `last_error` (case 1).
 *
 * CI TIER: unit-pure. A D1 in memory; no request leaves loopback.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { __setD1GuardTimingForTests, guardD1, guardD1Handlers } from "../src/lib/d1-guard";
import type { NonFetchHandlers } from "../src/middleware/server-errors";
import {
  type HeartbeatOutcome,
  type JobHeartbeatRow,
  type ScheduledTickRunRow,
  UPSERT_HEARTBEAT_SQL,
  beat,
  errorDetail,
  errorWord,
  heartbeatHandlers,
  ledgerTime,
} from "../src/services/heartbeat";
import type { Bindings } from "../src/types/bindings";
import { freshDb, interceptingD1, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";

const HALF_HOUR = "*/30 * * * *";
const START = Date.parse("2026-12-04T10:30:00Z");

let db: Database;
let clockMs: number;
let waits: Promise<unknown>[];

const now = () => new Date(clockMs);

const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    waits.push(p);
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

beforeEach(() => {
  db = freshDb();
  clockMs = START;
  waits = [];
  // A ledger fault here is never transient, but a sleep must never wait on the clock if one were.
  __setD1GuardTimingForTests({ sleep: async () => {}, random: () => 0 });
});

afterAll(() => {
  __setD1GuardTimingForTests();
});

function event(cron: string): ScheduledEvent {
  return { cron, scheduledTime: clockMs } as unknown as ScheduledEvent;
}

function envOf(DB: D1Database): Bindings {
  return { DB, ENVIRONMENT: "development" } as unknown as Bindings;
}

/** The entry point's composition around a handlers object whose `scheduled` is `scheduled`. */
function entry(scheduled: NonFetchHandlers["scheduled"]) {
  return guardD1Handlers(
    heartbeatHandlers(
      {
        fetch: () => new Response(null),
        queue: async () => {},
        email: async () => {},
        scheduled,
      },
      { now },
    ),
  );
}

/** Awaits every `waitUntil` job, the ones registered while waiting included. */
async function drain(): Promise<void> {
  for (let done = 0; done < waits.length; ) {
    const batch = waits.slice(done);
    done = waits.length;
    await Promise.all(batch);
  }
}

/** Lets every pending microtask and timer run once, so an unguarded write would have landed. */
async function settleLoop(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function heartbeat(id: string): JobHeartbeatRow | null {
  return db
    .query<JobHeartbeatRow, [string]>("SELECT * FROM job_heartbeats WHERE job_id = ?")
    .get(id);
}

function heartbeatIds(): string[] {
  return db
    .query<{ job_id: string }, []>("SELECT job_id FROM job_heartbeats ORDER BY job_id")
    .all()
    .map((r) => r.job_id);
}

function ticks(): ScheduledTickRunRow[] {
  return db.query<ScheduledTickRunRow, []>("SELECT * FROM scheduled_tick_runs ORDER BY id").all();
}

describe("a tick through guardD1Handlers(heartbeatHandlers(handlers))", () => {
  test("(1) one job resolves and one rejects with a TypeError: ok and failed rows, the tick counts both, each job's own chain sees its own outcome", async () => {
    const boom = new TypeError("secret detail that must never reach the ledger");
    let caught: unknown;
    let value: unknown;
    const handlers = entry(async (_e, env, c) => {
      c.waitUntil(
        beat("auto-import", async () => {
          await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
          return 42;
        }).then((v) => {
          value = v;
        }),
      );
      c.waitUntil(
        beat("pr-review-sweep", async () => {
          await env.DB.prepare("SELECT 1").first();
          clockMs += 2_000;
          throw boom;
        }).catch((err) => {
          caught = err;
        }),
      );
    });
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await drain();

    expect(value).toBe(42);
    expect(caught).toBe(boom);

    const ok = heartbeat("auto-import");
    expect(ok).toMatchObject({
      source: "worker",
      last_outcome: "ok",
      last_started_at: "2026-12-04 10:30:00",
      last_ok_at: ok?.last_finished_at,
      last_failed_at: null,
      consecutive_failures: 0,
      last_error: null,
    });
    const failed = heartbeat("pr-review-sweep");
    expect(failed).toMatchObject({
      source: "worker",
      last_outcome: "failed",
      last_ok_at: null,
      last_failed_at: "2026-12-04 10:30:02",
      consecutive_failures: 1,
      last_error: "TypeError",
    });
    expect(JSON.stringify(db.query("SELECT * FROM job_heartbeats").all())).not.toContain("secret");

    const [row] = ticks();
    expect(ticks()).toHaveLength(1);
    expect(row).toMatchObject({ cron: HALF_HOUR, jobs: 2, jobs_failed: 1 });
    expect(row?.started_at).toBe("2026-12-04 10:30:00");
    expect(row?.finished_at).toBe("2026-12-04 10:30:02");
    expect(heartbeat("tick-30m")).toMatchObject({ last_outcome: "ok", consecutive_failures: 0 });
  });

  test("(1') a second failure counts on, a success resets the count and keeps the last failure's word and time", async () => {
    let fail = true;
    const handlers = entry(async () => {
      ctx.waitUntil(
        beat("compute-reaper", async () => {
          if (fail) throw new RangeError("x");
          return "ok";
        }).catch(() => {}),
      );
    });
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    clockMs += 30 * 60_000;
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeat("compute-reaper")).toMatchObject({
      first_seen_at: "2026-12-04 10:30:00",
      consecutive_failures: 2,
      last_error: "RangeError",
      last_failed_at: "2026-12-04 11:00:00",
    });
    fail = false;
    clockMs += 30 * 60_000;
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeat("compute-reaper")).toMatchObject({
      first_seen_at: "2026-12-04 10:30:00",
      last_outcome: "ok",
      consecutive_failures: 0,
      last_ok_at: "2026-12-04 11:30:00",
      last_failed_at: "2026-12-04 11:00:00",
      last_error: "RangeError",
    });
    expect(ticks().map((t) => [t.jobs, t.jobs_failed])).toEqual([
      [1, 1],
      [1, 1],
      [1, 0],
    ]);
  });

  test("(2) three `first` calls and a batch of four: the job's row has 4 calls and 7 statements, and the tick's totals hold the ledger's own", async () => {
    const handlers = entry(async (_e, env, c) => {
      c.waitUntil(
        beat("auto-import", async () => {
          for (let i = 0; i < 3; i++) await env.DB.prepare("SELECT 1 AS one").first();
          const q = env.DB.prepare("SELECT 2 AS two");
          await env.DB.batch([q, q, q, q]);
        }),
      );
    });
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeat("auto-import")).toMatchObject({ last_d1_calls: 4, last_d1_statements: 7 });
    // The tick's start (one batch: its row and `tick-30m`, 2 statements), the job (4 and 7) and the job's
    // upsert (1 and 1). The end's own update is the one statement not in the totals it writes.
    expect(ticks()[0]).toMatchObject({ d1_calls: 1 + 4 + 1, d1_statements: 2 + 7 + 1 });
  });

  test("(3) a job that never settles: the tick row and tick-30m exist, the job has no row, and the tick's end waits for it", async () => {
    let release: (value: string) => void = () => {};
    const held = new Promise<string>((resolve) => {
      release = resolve;
    });
    const handlers = entry(async (_e, _env, c) => {
      c.waitUntil(beat("compute-reaper", () => held));
      c.waitUntil(beat("oidc-logout", async () => "done"));
    });
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await settleLoop();

    expect(heartbeatIds()).toEqual(["oidc-logout", "tick-30m"]);
    expect(ticks()).toEqual([
      {
        id: 1,
        cron: HALF_HOUR,
        started_at: "2026-12-04 10:30:00",
        finished_at: null,
        jobs: null,
        jobs_failed: null,
        d1_calls: null,
        d1_statements: null,
      },
    ]);

    clockMs += 60_000;
    release("late");
    await drain();
    expect(heartbeat("compute-reaper")).toMatchObject({
      last_outcome: "ok",
      last_finished_at: "2026-12-04 10:31:00",
    });
    expect(ticks()[0]).toMatchObject({
      finished_at: "2026-12-04 10:31:00",
      jobs: 2,
      jobs_failed: 0,
    });
  });

  test("(4) the job's ledger upsert fails: the job still resolves with its value, and one line names the job and the error class", async () => {
    // D1's own text for a statement it could not run; not a transient one, so the guard passes it on.
    const DB = interceptingD1(realD1(db), (sql, binds) => {
      if (sql === UPSERT_HEARTBEAT_SQL && binds[0] === "auto-import") {
        throw new Error("D1_ERROR: no such table: job_heartbeats: SQLITE_ERROR");
      }
    });
    let value: unknown;
    const lines = await logged(async () => {
      const handlers = entry(async (_e, _env, c) => {
        c.waitUntil(
          beat("auto-import", async () => 7).then((v) => {
            value = v;
          }),
        );
      });
      await handlers.scheduled(event(HALF_HOUR), envOf(DB), ctx);
      await drain();
    });
    expect(value).toBe(7);
    expect(lines).toEqual(["[heartbeat] ledger write failed job=auto-import error=Error"]);
    expect(heartbeat("auto-import")).toBeNull();
    // The tick itself is unaffected: its row is completed and counts the job as ok.
    expect(ticks()[0]).toMatchObject({ jobs: 1, jobs_failed: 0 });
  });

  test("(5) beat outside a tick runs the work, returns its value, and writes nothing", async () => {
    const DB = guardD1(realD1(db));
    const value = await beat("auto-import", async () => {
      await DB.prepare("SELECT 1").first();
      return "ran";
    });
    expect(value).toBe("ran");
    const thrown = new SyntaxError("sync");
    await expect(
      beat("auto-import", () => {
        throw thrown;
      }),
    ).rejects.toBe(thrown);
    expect(heartbeatIds()).toEqual([]);
    expect(ticks()).toEqual([]);
  });
});

describe("the tick's edges", () => {
  test("beat hands back the job's own promise, and a synchronous throw is a failed run", async () => {
    const own = Promise.resolve("mine");
    let returned: Promise<string> | undefined;
    const sync = new EvalError("sync");
    let caught: unknown;
    const handlers = entry(async (_e, _env, c) => {
      returned = beat("auto-import", () => own);
      c.waitUntil(returned);
      c.waitUntil(
        beat("oidc-logout", () => {
          throw sync;
        }).catch((err) => {
          caught = err;
        }),
      );
    });
    await handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx);
    await drain();
    expect(returned).toBe(own);
    expect(caught).toBe(sync);
    expect(heartbeat("oidc-logout")).toMatchObject({
      last_outcome: "failed",
      last_error: "EvalError",
    });
  });

  test("the daily trigger writes tick-daily, on either environment's cron", async () => {
    const handlers = entry(async () => {});
    await handlers.scheduled(event("0 4 * * *"), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeatIds()).toEqual(["tick-daily"]);
    expect(ticks()[0]).toMatchObject({ cron: "0 4 * * *", jobs: 0, jobs_failed: 0 });
  });

  test("a trigger the registry does not know writes its tick row and no heartbeat", async () => {
    const handlers = entry(async () => {});
    await handlers.scheduled(event("15 * * * *"), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeatIds()).toEqual([]);
    expect(ticks().map((t) => [t.cron, t.jobs])).toEqual([["15 * * * *", 0]]);
  });

  test("a handler's throw is rethrown unchanged after its tick row is written, and its started jobs still count", async () => {
    const thrown = new Error("handler");
    const handlers = entry(async (_e, _env, c) => {
      c.waitUntil(beat("auto-import", async () => 1));
      throw thrown;
    });
    await expect(handlers.scheduled(event(HALF_HOUR), envOf(realD1(db)), ctx)).rejects.toBe(thrown);
    await drain();
    expect(ticks()[0]).toMatchObject({ jobs: 1, jobs_failed: 0 });
    expect(heartbeat("tick-30m")?.last_outcome).toBe("ok");
  });

  test("a beat started from a job after the handler returned is waited for and counted", async () => {
    const handlers = entry(async (_e, _env, c) => {
      c.waitUntil(
        beat("neurobagel-reconcile", async () => {
          await settleLoop();
          c.waitUntil(beat("neurobagel-verification", async () => "nested"));
        }),
      );
    });
    await handlers.scheduled(event("0 3 * * *"), envOf(realD1(db)), ctx);
    await drain();
    expect(heartbeatIds()).toEqual([
      "neurobagel-reconcile",
      "neurobagel-verification",
      "tick-daily",
    ]);
    expect(ticks()[0]).toMatchObject({ jobs: 2, jobs_failed: 0 });
  });

  test("the tick's start failing changes nothing for the handler or its jobs", async () => {
    const DB = interceptingD1(
      realD1(db),
      () => {},
      () => {
        throw new Error("D1_ERROR: no such table: scheduled_tick_runs: SQLITE_ERROR");
      },
    );
    let ran = false;
    const lines = await logged(async () => {
      const handlers = entry(async (_e, _env, c) => {
        c.waitUntil(
          beat("auto-import", async () => {
            ran = true;
          }),
        );
      });
      await handlers.scheduled(event(HALF_HOUR), envOf(DB), ctx);
      await drain();
    });
    expect(ran).toBe(true);
    expect(lines).toEqual([`[heartbeat] ledger write failed tick=${HALF_HOUR} error=Error`]);
    expect(ticks()).toEqual([]);
    expect(heartbeatIds()).toEqual(["auto-import"]);
  });

  test("a tick start that never settles delays no job: the jobs run and report, and the tick's end waits for the start", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The start's batch waits on the test; every other statement runs at once.
    const DB = interceptingD1(
      realD1(db),
      () => {},
      () => held,
    );
    let ran = false;
    const handlers = entry(async (_e, _env, c) => {
      c.waitUntil(
        beat("auto-import", async () => {
          ran = true;
        }),
      );
    });
    const running = handlers.scheduled(event(HALF_HOUR), envOf(DB), ctx);
    await settleLoop();
    expect(ran).toBe(true);
    expect(heartbeat("auto-import")?.last_outcome).toBe("ok");
    expect(ticks()).toEqual([]);
    await running;
    release();
    await drain();
    expect(ticks()).toHaveLength(1);
    expect(ticks()[0]).toMatchObject({ jobs: 1, jobs_failed: 0 });
    expect(heartbeat("tick-30m")?.last_outcome).toBe("ok");
  });

  test("a rejecting job whose upsert also fails: the caller's catch gets the same object, one line, and the tick counts the failure", async () => {
    const DB = interceptingD1(realD1(db), (sql, binds) => {
      if (sql === UPSERT_HEARTBEAT_SQL && binds[0] === "pr-review-sweep") {
        throw new Error("D1_ERROR: no such table: job_heartbeats: SQLITE_ERROR");
      }
    });
    const boom = new TypeError("job");
    let caught: unknown;
    const lines = await logged(async () => {
      const handlers = entry(async (_e, _env, c) => {
        c.waitUntil(
          beat("pr-review-sweep", async () => {
            throw boom;
          }).catch((err) => {
            caught = err;
          }),
        );
      });
      await handlers.scheduled(event(HALF_HOUR), envOf(DB), ctx);
      await drain();
    });
    expect(caught).toBe(boom);
    expect(lines).toEqual(["[heartbeat] ledger write failed job=pr-review-sweep error=Error"]);
    expect(heartbeat("pr-review-sweep")).toBeNull();
    expect(ticks()[0]).toMatchObject({ jobs: 1, jobs_failed: 1 });
  });

  test("a cron the ledger's CHECK would refuse is stored as unknown, and the tick still writes", async () => {
    const handlers = entry(async (_e, _env, c) => {
      c.waitUntil(beat("auto-import", async () => 1));
    });
    for (const cron of ["0 3 * * * ; DROP", "x".repeat(65), ""]) {
      await handlers.scheduled(event(cron), envOf(realD1(db)), ctx);
    }
    await drain();
    expect(ticks().map((t) => [t.cron, t.jobs])).toEqual([
      ["unknown", 1],
      ["unknown", 1],
      ["unknown", 1],
    ]);
    const outcome: HeartbeatOutcome | null | undefined = heartbeat("auto-import")?.last_outcome;
    expect(outcome).toBe("ok");
  });

  test("queue, email and fetch pass through untouched", () => {
    const inner = {
      fetch: () => new Response(null),
      queue: async () => {},
      email: async () => {},
      scheduled: async () => {},
    };
    const wrapped = heartbeatHandlers(inner);
    expect(wrapped.queue).toBe(inner.queue);
    expect(wrapped.email).toBe(inner.email);
    expect(wrapped.fetch).toBe(inner.fetch);
    expect(wrapped.scheduled).not.toBe(inner.scheduled);
  });
});

describe("errorWord and ledgerTime", () => {
  test("the class name, cleaned and cut; fixed words otherwise; never the message", () => {
    expect(errorWord(new TypeError("message"))).toBe("TypeError");
    const odd = new Error("m");
    odd.name = `Weird Name<>${"x".repeat(80)}`;
    expect(errorWord(odd)).toBe(`WeirdName${"x".repeat(55)}`);
    expect(errorWord(odd)).toHaveLength(64);
    const blank = new Error("m");
    blank.name = "  ";
    expect(errorWord(blank)).toBe("unnamed");
    expect(errorWord("a thrown string")).toBe("non-error");
    expect(errorWord(null)).toBe("non-error");
    const hostile = {
      get name(): string {
        throw new Error("getter");
      },
    };
    expect(errorWord(hostile)).toBe("non-error");
  });

  test("errorDetail adds the message for a log line: one line, cut, credentials redacted", () => {
    expect(errorDetail(new TypeError("Invalid redirect value"))).toBe(
      "TypeError: Invalid redirect value",
    );
    expect(errorDetail(new Error("first\n  second\tthird "))).toBe("Error: first second third");
    const long = errorDetail(new Error("m".repeat(500)));
    expect(long).toBe(`Error: ${"m".repeat(200)}`);
    // One case per credential shape; the text around each comes through.
    const detail = (message: string) => errorDetail(new Error(message));
    expect(detail("sent Authorization: Bearer abc.def-123 to it")).toBe(
      "Error: sent Authorization: Bearer [redacted] to it",
    );
    expect(detail("header Basic dXNlcjpwYXNz refused")).toBe(
      "Error: header Basic [redacted] refused",
    );
    expect(detail("header token 0123456789abcdef0123 refused")).toBe(
      "Error: header token [redacted] refused",
    );
    expect(detail("got ghp_abcDEF123 and ghs_zz9")).toBe("Error: got [redacted] and [redacted]");
    expect(detail("got github_pat_11AA_bb here")).toBe("Error: got [redacted] here");
    expect(detail("key x_ghp_abcDEF123 here")).toBe("Error: key x_[redacted] here");
    expect(detail("jwt eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiIxIn0.c2lnbmF0dXJl here")).toBe(
      "Error: jwt [redacted] here",
    );
    expect(detail("fetch https://user:secret@host.example/path failed")).toBe(
      "Error: fetch https://[redacted]@host.example/path failed",
    );
    for (const name of [
      "X-Amz-Signature",
      "X-Amz-Credential",
      "X-Amz-Security-Token",
      "sig",
      "signature",
      "token",
      "access_token",
    ]) {
      expect(detail(`GET https://host.example/o?a=1&${name}=s3cr3t%2Fvalue&b=2 failed`)).toBe(
        `Error: GET https://host.example/o?a=1&${name}=[redacted]&b=2 failed`,
      );
    }
    // A plain message is unchanged, the word "token" in prose included.
    const plain =
      'Invalid redirect value, must be one of "follow" or "manual"; the token response was empty (HTTP 502) at https://api.github.com/repos/o/r/issues?state=open&per_page=100';
    expect(detail(plain)).toBe(`Error: ${plain}`);
    // A credential cut by the length limit is still redacted: redaction runs before the cut.
    expect(errorDetail(new Error(`${"m".repeat(195)} ghp_${"s".repeat(40)}`))).not.toContain(
      "ghp_",
    );
    expect(errorDetail(new Error(""))).toBe("Error");
    expect(errorDetail("a thrown string")).toBe("non-error");
    expect(errorDetail({ name: "Odd", message: 7 })).toBe("Odd");
    const hostile = {
      name: "Hostile",
      get message(): string {
        throw new Error("getter");
      },
    };
    expect(errorDetail(hostile)).toBe("Hostile");
  });

  test("ledgerTime is the form datetime() writes", () => {
    const time = ledgerTime(new Date("2026-12-04T10:30:05.999Z"));
    expect(time).toBe("2026-12-04 10:30:05");
    expect(db.query<{ t: string }, [string]>("SELECT datetime(?) AS t").get(time)?.t).toBe(time);
  });
});
