/**
 * The Worker half of the heartbeat ledger (the ADR "Every scheduled job reports to one heartbeat
 * ledger"; migration 0181 holds the tables and says what each column means).
 *
 * `heartbeatHandlers(handlers)` wraps `scheduled` only (queue, email and fetch pass through) and sits
 * INSIDE `guardD1Handlers`, so the D1 guard's per-invocation state and counts are in place:
 *  1. before the handler, one `batch` writes the tick's row in `scheduled_tick_runs` and, when the
 *     registry knows the trigger, the trigger's own heartbeat (`tick-30m`, `tick-daily`) as `ok`;
 *  2. the handler runs inside the tick's `AsyncLocalStorage` (cron, env, clock, the beats it starts);
 *  3. after the handler returns (or throws), one `ctx.waitUntil` waits for every beat to settle, beats
 *     started meanwhile included, and completes the tick row with `finished_at`, `jobs`, `jobs_failed`
 *     and the invocation's D1 totals (the ledger's own statements among them, all but this last one).
 * A handler's throw is rethrown unchanged once the `waitUntil` is registered.
 *
 * `beat(id, work)` is how a job reports. It returns `work()`'s own promise, so it settles exactly as the
 * job does: the same value, the same rejection object, and every `.then` and `.catch` a caller chains
 * runs as before. A synchronous throw in `work` becomes a rejection. Inside a tick it runs `work` in a D1
 * counting scope and, when the job settles, upserts the job's row in ONE statement: `ok` on a value
 * (`last_ok_at`, `consecutive_failures` back to 0), `failed` on a rejection (`last_failed_at`, one more
 * consecutive failure, `last_error` the error's class name cut to 64 characters, never its message).
 * Outside a tick (an admin route, a test) `beat` runs the work and writes nothing.
 *
 * A ledger write that fails is logged once, with the job id (or the tick's cron) and the error's class
 * name, and changes no job's outcome and no handler's. A job that never settles writes no row and leaves
 * its tick row unfinished; read against the registry it becomes late, which is the point.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { currentD1Counts, trackD1 } from "../lib/d1-guard";
import type { NonFetchHandlers } from "../middleware/server-errors";
import type { Bindings } from "../types/bindings";
import { tickEntryForCron } from "./heartbeat-registry";

/**
 * One run's outcome into `job_heartbeats`, in one statement. Binds: job id, source, started, finished,
 * outcome, error word (NULL for `ok`), D1 calls, D1 statements. Every outcome but `ok` counts as a failure;
 * `last_ok_at`, `last_failed_at` and `last_error` keep their values through runs of the other kind.
 */
export const UPSERT_HEARTBEAT_SQL = `INSERT INTO job_heartbeats (
    job_id, source, first_seen_at, last_started_at, last_finished_at, last_outcome,
    last_ok_at, last_failed_at, consecutive_failures, last_error,
    last_d1_calls, last_d1_statements, updated_at)
  VALUES (?1, ?2, ?3, ?3, ?4, ?5,
    CASE WHEN ?5 = 'ok' THEN ?4 END, CASE WHEN ?5 <> 'ok' THEN ?4 END,
    CASE WHEN ?5 = 'ok' THEN 0 ELSE 1 END, ?6, ?7, ?8, ?4)
  ON CONFLICT (job_id) DO UPDATE SET
    last_started_at = excluded.last_started_at,
    last_finished_at = excluded.last_finished_at,
    last_outcome = excluded.last_outcome,
    last_ok_at = COALESCE(excluded.last_ok_at, job_heartbeats.last_ok_at),
    last_failed_at = COALESCE(excluded.last_failed_at, job_heartbeats.last_failed_at),
    consecutive_failures = CASE WHEN excluded.last_outcome = 'ok' THEN 0
      ELSE job_heartbeats.consecutive_failures + 1 END,
    last_error = COALESCE(excluded.last_error, job_heartbeats.last_error),
    last_d1_calls = excluded.last_d1_calls,
    last_d1_statements = excluded.last_d1_statements,
    updated_at = excluded.updated_at`;

/** A tick's row at its start. Binds: cron, started. */
export const INSERT_TICK_RUN_SQL =
  "INSERT INTO scheduled_tick_runs (cron, started_at) VALUES (?1, ?2) RETURNING id";

/** A tick's row at its end. Binds: finished, jobs, failed jobs, D1 calls, D1 statements, row id. */
export const FINISH_TICK_RUN_SQL = `UPDATE scheduled_tick_runs
  SET finished_at = ?1, jobs = ?2, jobs_failed = ?3, d1_calls = ?4, d1_statements = ?5
  WHERE id = ?6`;

/** What the ledger stores for a cron it cannot store as given (none: a test's event, or a bad value). */
const UNKNOWN_CRON = "unknown";

/** A time in the form `datetime()` writes: `YYYY-MM-DD HH:MM:SS`, UTC. */
export function ledgerTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * The `last_error` word for a rejection: the error's `name` with anything outside `[A-Za-z0-9_.:-]`
 * dropped, cut to 64 characters; `unnamed` when that leaves nothing, `non-error` for a thrown value that
 * carries no string name. Never the message.
 */
export function errorWord(err: unknown): string {
  let name: unknown;
  try {
    // A `name` getter can throw; reading it must never replace the outcome.
    name = typeof err === "object" && err !== null ? (err as { name?: unknown }).name : undefined;
  } catch {
    name = undefined;
  }
  if (typeof name !== "string") return "non-error";
  const word = name.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 64);
  return word === "" ? "unnamed" : word;
}

interface TickState {
  db: D1Database;
  now: () => Date;
  /** One per beat started in the tick: resolves to true when the job failed, once its row is written. */
  pending: Promise<boolean>[];
}

const tick = new AsyncLocalStorage<TickState>();

function logLedgerFailure(subject: string, err: unknown): void {
  console.error(`[heartbeat] ledger write failed ${subject} error=${errorWord(err)}`);
}

async function recordRun(
  state: TickState,
  id: string,
  startedAt: string,
  failure: string | null,
  counts: { calls: number; statements: number },
): Promise<boolean> {
  const finishedAt = ledgerTime(state.now());
  try {
    await state.db
      .prepare(UPSERT_HEARTBEAT_SQL)
      .bind(
        id,
        "worker",
        startedAt,
        finishedAt,
        failure === null ? "ok" : "failed",
        failure,
        counts.calls,
        counts.statements,
      )
      .run();
  } catch (err) {
    logLedgerFailure(`job=${id}`, err);
  }
  return failure !== null;
}

/**
 * Runs one scheduled job and reports it to the ledger when it settles; returns the job's own promise.
 * Outside a tick it only runs the job.
 */
export function beat<T>(id: string, work: () => T | Promise<T>): Promise<T> {
  const state = tick.getStore();
  if (!state) {
    try {
      return Promise.resolve(work());
    } catch (err) {
      return Promise.reject(err);
    }
  }
  const startedAt = ledgerTime(state.now());
  const { result, counts } = trackD1(work);
  state.pending.push(
    result.then(
      () => recordRun(state, id, startedAt, null, counts),
      (err: unknown) => recordRun(state, id, startedAt, errorWord(err), counts),
    ),
  );
  return result;
}

/** Writes the tick's row and its trigger's heartbeat; the row's id, or null when it was not written. */
async function startTick(db: D1Database, cron: string, startedAt: string): Promise<number | null> {
  try {
    const statements = [db.prepare(INSERT_TICK_RUN_SQL).bind(cron, startedAt)];
    const entry = tickEntryForCron(cron);
    if (entry) {
      statements.push(
        db
          .prepare(UPSERT_HEARTBEAT_SQL)
          .bind(entry.id, "worker", startedAt, startedAt, "ok", null, null, null),
      );
    }
    const [inserted] = await db.batch<{ id: number }>(statements);
    const id = inserted?.results?.[0]?.id;
    return typeof id === "number" ? id : null;
  } catch (err) {
    logLedgerFailure(`tick=${cron}`, err);
    return null;
  }
}

/** Waits for every beat of the tick, beats started meanwhile included, then completes its row. */
async function finishTick(state: TickState, cron: string, rowId: number | null): Promise<void> {
  let jobs = 0;
  let failed = 0;
  while (jobs < state.pending.length) {
    const batch = state.pending.slice(jobs);
    jobs = state.pending.length;
    for (const outcome of await Promise.allSettled(batch)) {
      if (outcome.status === "fulfilled" && outcome.value) failed += 1;
    }
  }
  if (rowId === null) return;
  const counts = currentD1Counts();
  try {
    await state.db
      .prepare(FINISH_TICK_RUN_SQL)
      .bind(
        ledgerTime(state.now()),
        jobs,
        failed,
        counts?.calls ?? null,
        counts?.statements ?? null,
        rowId,
      )
      .run();
  } catch (err) {
    logLedgerFailure(`tick=${cron}`, err);
  }
}

function cronOf(event: ScheduledEvent): string {
  const cron = event?.cron;
  return typeof cron === "string" && cron.length > 0 && cron.length <= 64 ? cron : UNKNOWN_CRON;
}

/** `handlers` with `scheduled` reporting to the ledger as the module comment says; the rest unchanged. */
export function heartbeatHandlers<T extends NonFetchHandlers>(
  handlers: T,
  options: { now?: () => Date } = {},
): T {
  const now = options.now ?? (() => new Date());
  return {
    ...handlers,
    scheduled: async (event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) => {
      const cron = cronOf(event);
      const state: TickState = { db: env.DB, now, pending: [] };
      const rowId = await startTick(state.db, cron, ledgerTime(now()));
      let thrown: { error: unknown } | null = null;
      try {
        await tick.run(state, () => handlers.scheduled(event, env, ctx));
      } catch (error) {
        thrown = { error };
      }
      ctx.waitUntil(finishTick(state, cron, rowId));
      if (thrown) throw thrown.error;
    },
  };
}
