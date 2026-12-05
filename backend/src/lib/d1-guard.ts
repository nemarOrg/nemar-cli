/**
 * One D1 guard at the binding (#1508, epic #2757). The decision is recorded in the ADR "A transient
 * backend condition answers 503 with Retry-After"; this comment is the module's contract.
 *
 * WHAT IS TRANSIENT. `classifyD1Error` reads the error's `message` (case-sensitive substring) and names
 * one of three causes, or none:
 *
 *   export      `Currently processing a long-running export` (a D1 export, our nightly backup's
 *               included, holds the database while it runs)
 *   reset       `D1 DB reset because its code was updated`,
 *               `Internal error while starting up D1 DB storage caused object to be reset`,
 *               `Internal error in D1 DB storage caused object to be reset`,
 *               `D1 DB storage operation exceeded timeout which caused object to be reset`,
 *               `Network connection lost`, `Replica disconnected from primary`,
 *               `Cannot resolve D1 DB due to transient issue on remote node`
 *   overloaded  `D1 DB is overloaded`
 *
 * Anything else (an SQL error, a constraint, a size limit, a CPU or memory reset, a type error) is not
 * transient: the guard passes it through untouched and records nothing.
 *
 * WHAT IS RETRIED. Only a statement D1 itself would retry: one `isReadOnlySql` accepts (a single
 * `SELECT`, `EXPLAIN` or `WITH` statement naming no write word), or a `batch` of nothing but such
 * statements, and only for `export` and the `reset` texts except the storage timeout (that one is our own
 * slow query, and Cloudflare calls a retry of it conditional). `overloaded` is never retried. A write
 * (`run` of anything else, `exec`, a batch holding one write) is never retried: Cloudflare documents
 * neither the export text nor that a refused write did not run.
 *
 * THE SCHEDULE. A request (`fetch`) and a service-binding call (RPC) retry a statement after 250 ms and
 * 1,000 ms; a `queue`, `scheduled` or `email` invocation after 200, 600 and 1,500 ms. Each sleep gets up
 * to 20% added jitter, and every sleep of an invocation comes out of one budget (1,500 ms for a request
 * or RPC, 10,000 ms for a handler): a retry happens only while what is left covers its sleep. Jobs a
 * request or handler hands to `waitUntil` share its budget. Every retry is one more D1 query counted
 * against `D1_QUERIES_PER_INVOCATION` (`lib/invocation-budget.ts`), and a handler's 10 s of sleep can
 * buy dozens of them, out of the same allowance its jobs already share (#2776).
 *
 * WHAT A CLIENT SEES. A statement that still fails is rethrown UNCHANGED, so every route's own catch and
 * fallback runs as before, and the invocation is marked unavailable with its cause (`export` over
 * `reset` over `overloaded`). `guardD1Requests` then replaces a 500 or a 401 (cookie and session auth
 * swallow a D1 error and answer 401) with a fresh 503: `Retry-After` 10 for `export` and `reset`, 30 for
 * `overloaded`, `Cache-Control: no-store`, a JSON body, and from the old response only its
 * `Access-Control-*`, `Vary` and `X-Request-Id` headers. A 502, 503 or 504 keeps its own answer and gets
 * the reason when it has none; every other status is left as it is. The reason (`d1-export`, `d1-reset`,
 * `d1-overloaded`) reaches the error record (`middleware/server-errors.ts`). There is no `mode` field, so
 * the CLI never reads this 503 as the maintenance mode. A throw that escapes every error handler in a
 * request that ended unavailable (Hono rethrows a thrown value that is not an `Error`) becomes the same
 * 503, keeping the allowlisted headers the request had set.
 *
 * IDENTITY. The guarded `DB` is one object per raw binding per isolate: three caches are keyed by the
 * identity of `env.DB` (`jwksMemo`, `queueCaches`, `refreshStates`). The guarded env is a new object per
 * invocation that carries every binding of the original and that one guarded `DB`; the original env is
 * never changed.
 *
 * COUNTS (#2776, the ADR "Every scheduled job reports to one heartbeat ledger"). Every attempt D1 is
 * handed is counted, a retried one again (D1 ran it): `first`, `all`, `raw`, `run` and `exec` add one
 * call and one statement, a `batch` adds one call and as many statements as it holds. The counts go to
 * the invocation's totals (`currentD1Counts`) and to every `countD1` scope open around the call, so a
 * nested scope's calls are also its outer scopes'. Counting changes no retry, conversion or result, and
 * a call outside any invocation still counts in the scopes open around it.
 *
 * Logging: one `console.warn` per invocation that ends unavailable, naming the cause and the number of
 * retries, never the SQL or its bindings.
 *
 * RESIDUALS, stated so nobody assumes more:
 *  - a D1 failure that a middleware swallows (the rate limiter, cookie auth, `/notices`) followed by an
 *    unrelated 500 or 401 in the same request is labeled a D1 failure;
 *  - a read that D1 executed but whose answer was lost is run again (harmless for a read);
 *  - a write is never retried, so a write refused by an export fails even when a retry would have worked;
 *  - `overloaded` and the storage-timeout reset are not retried;
 *  - a tool call on the mcp host that still fails is answered by the MCP SDK as a JSON-RPC result with
 *    status 200, which is not converted (the host does get the retries);
 *  - an export takes many short locks (one table at a time), so a request may succeed between them, and
 *    one that runs only into the first may still fail;
 *  - a call made outside any guarded invocation (a stray promise, a test that uses the binding directly)
 *    is passed through with no retry and no record;
 *  - a promise shared across requests (the in-flight refresh in `routes/compute/read.ts`, for one) runs
 *    in the state of the request that created it, so a second request that awaits it gets neither its
 *    retries nor the conversion;
 *  - a route that swallows a D1 failure and answers a 404 or an empty 200 gets no 503 and no record;
 *  - under workerd, what was measured is the platform fact the guard stands on (an `AsyncLocalStorage`
 *    store reaches an awaited nested call and a `ctx.waitUntil` job after a timer, with the deployed
 *    compatibility settings; held by a test in `d1-guard.test.ts`) and that the bundled Worker loads the
 *    module and serves every RPC method through `guardD1Rpc` (`private-site-rpc-entry.test.ts`). A
 *    retried read and a 503 conversion inside workerd are untested there: its D1 cannot be made to
 *    return a transient text, so they are proven under Bun only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { Context, Next } from "hono";
import {
  type D1UnavailableReason,
  ERROR_REASON_HEADER,
  type NonFetchHandlers,
} from "../middleware/server-errors";
import type { Bindings, Variables } from "../types/bindings";

/** Why D1 refused a statement, when the refusal is transient. */
export type D1Cause = "export" | "reset" | "overloaded";

/** Each transient text, its cause, and whether a read refused with it is retried. */
const TRANSIENT_TEXTS: ReadonlyArray<{ text: string; cause: D1Cause; retried: boolean }> = [
  { text: "Currently processing a long-running export", cause: "export", retried: true },
  {
    text: "D1 DB storage operation exceeded timeout which caused object to be reset",
    cause: "reset",
    retried: false,
  },
  { text: "D1 DB reset because its code was updated", cause: "reset", retried: true },
  {
    text: "Internal error while starting up D1 DB storage caused object to be reset",
    cause: "reset",
    retried: true,
  },
  {
    text: "Internal error in D1 DB storage caused object to be reset",
    cause: "reset",
    retried: true,
  },
  { text: "Network connection lost", cause: "reset", retried: true },
  { text: "Replica disconnected from primary", cause: "reset", retried: true },
  {
    text: "Cannot resolve D1 DB due to transient issue on remote node",
    cause: "reset",
    retried: true,
  },
  { text: "D1 DB is overloaded", cause: "overloaded", retried: false },
];

function transientEntryOf(err: unknown): (typeof TRANSIENT_TEXTS)[number] | null {
  let message: unknown;
  try {
    // A thrown value's `message` can be a getter that throws; reading it must never replace the error.
    message =
      typeof err === "object" && err !== null ? (err as { message?: unknown }).message : err;
  } catch {
    return null;
  }
  if (typeof message !== "string") return null;
  return TRANSIENT_TEXTS.find((entry) => message.includes(entry.text)) ?? null;
}

/** The transient cause a D1 error names, or null when it is not transient. */
export function classifyD1Error(err: unknown): D1Cause | null {
  return transientEntryOf(err)?.cause ?? null;
}

/** The reason the error record carries for each cause. */
const D1_REASON: Readonly<Record<D1Cause, D1UnavailableReason>> = {
  export: "d1-export",
  reset: "d1-reset",
  overloaded: "d1-overloaded",
};

/** The `Retry-After` seconds of the 503, per cause. */
const D1_RETRY_AFTER_SECONDS: Readonly<Record<D1Cause, number>> = {
  export: 10,
  reset: 10,
  overloaded: 30,
};

/** The `Retry-After` seconds the guard answers for `cause`, for a route that builds its own 503. */
export function d1RetryAfterSeconds(cause: D1Cause): number {
  return D1_RETRY_AFTER_SECONDS[cause];
}

const READ_STARTS: ReadonlySet<string> = new Set(["SELECT", "EXPLAIN", "WITH"]);
const WRITE_WORDS: ReadonlySet<string> = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "UPSERT",
  "CREATE",
  "DROP",
  "ALTER",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
]);

const isSpace = (ch: string) =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
const isWordStart = (ch: string) => /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) > 127;
const isWordPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch) || ch.charCodeAt(0) > 127;

/** The index just past the quoted run opened at `start` (a doubled quote escapes itself), or -1. */
function closeQuote(sql: string, start: number, quote: string): number {
  let i = start + 1;
  for (;;) {
    const end = sql.indexOf(quote, i);
    if (end === -1) return -1;
    if (sql[end + 1] === quote) {
      i = end + 2;
      continue;
    }
    return end + 1;
  }
}

/**
 * True only for one statement that D1 itself treats as read-only: after comments, it starts with
 * `SELECT`, `EXPLAIN` or `WITH`, holds no second statement, and names none of the write words outside
 * string literals, quoted identifiers and comments. When in doubt (an unterminated literal or comment,
 * a leading parenthesis, anything unrecognized), false.
 */
export function isReadOnlySql(sql: string): boolean {
  let first: string | null = null;
  let ended = false;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i] as string;
    if (ch === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i + 2);
      i = eol === -1 ? n : eol + 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    if (isSpace(ch)) {
      i++;
      continue;
    }
    // Anything but whitespace or a comment after a `;` is a second statement.
    if (ended) return false;
    if (ch === ";") {
      if (first === null) return false;
      ended = true;
      i++;
      continue;
    }
    if (isWordStart(ch)) {
      let j = i + 1;
      while (j < n && isWordPart(sql[j] as string)) j++;
      const word = sql.slice(i, j).toUpperCase();
      if (first === null) {
        if (!READ_STARTS.has(word)) return false;
        first = word;
      }
      if (WRITE_WORDS.has(word)) return false;
      i = j;
      continue;
    }
    // The statement must start with its keyword, not a parenthesis or a literal.
    if (first === null) return false;
    if (ch === "'" || ch === '"' || ch === "`") {
      i = closeQuote(sql, i, ch);
      if (i === -1) return false;
      continue;
    }
    if (ch === "[") {
      const end = sql.indexOf("]", i + 1);
      if (end === -1) return false;
      i = end + 1;
      continue;
    }
    i++;
  }
  return first !== null;
}

/** One invocation's retry schedule and sleep budget. */
type D1RetryPolicy = Readonly<{ delaysMs: readonly number[]; budgetMs: number }>;

/** A request (`fetch`) or a service-binding call. */
export const REQUEST_RETRY_POLICY: D1RetryPolicy = Object.freeze({
  delaysMs: Object.freeze([250, 1_000]),
  budgetMs: 1_500,
});
/** A `queue`, `scheduled` or `email` invocation. */
export const HANDLER_RETRY_POLICY: D1RetryPolicy = Object.freeze({
  delaysMs: Object.freeze([200, 600, 1_500]),
  budgetMs: 10_000,
});
/** The most jitter added to a sleep, as a fraction of it. */
const D1_RETRY_JITTER = 0.2;

/** What one invocation has spent and seen. */
interface D1GuardState {
  /** Sleep still allowed, in milliseconds. */
  budgetMs: number;
  /** The cause of the first (by precedence) transient failure that left the guard, or null. */
  unavailable: D1Cause | null;
  /** True when a statement that failed transiently was not a read. */
  nonRead: boolean;
  /** Retries made. */
  retries: number;
  /** D1 calls handed to the binding, a retried attempt counted again. */
  calls: number;
  /** Statements in those calls: one per statement call, a batch's length per batch. */
  statements: number;
}

interface InvocationState extends D1GuardState {
  delaysMs: readonly number[];
  /** The invocation's own work has finished (its `waitUntil` jobs may still run). */
  ended: boolean;
  logged: boolean;
}

const invocation = new AsyncLocalStorage<InvocationState>();

/** D1 calls and the statements they carried. */
export interface D1Counts {
  calls: number;
  statements: number;
}

/** The `countD1` scopes open around the current call, outermost first. */
const scopes = new AsyncLocalStorage<readonly D1Counts[]>();

/** Adds one attempt to the invocation's totals and to every open scope. */
function tally(statements: number): void {
  const state = invocation.getStore();
  if (state) {
    state.calls += 1;
    state.statements += statements;
  }
  for (const counter of scopes.getStore() ?? []) {
    counter.calls += 1;
    counter.statements += statements;
  }
}

/**
 * Runs `work` in one more counting scope and hands back its outcome as a promise (a synchronous throw
 * becomes a rejection; a native promise `work` returns is returned as it is) beside the scope's live
 * counts, which keep growing while calls made inside `work` keep running.
 */
export function trackD1<T>(work: () => T | Promise<T>): {
  result: Promise<T>;
  counts: Readonly<D1Counts>;
} {
  const counts: D1Counts = { calls: 0, statements: 0 };
  const result = scopes.run([...(scopes.getStore() ?? []), counts], () => {
    try {
      return Promise.resolve(work());
    } catch (err) {
      return Promise.reject(err);
    }
  });
  return { result, counts };
}

/** `work`'s value with the D1 calls and statements made inside it; rejects as `work` does. */
export async function countD1<T>(
  work: () => T | Promise<T>,
): Promise<{ value: T; calls: number; statements: number }> {
  const { result, counts } = trackD1(work);
  const value = await result;
  return { value, calls: counts.calls, statements: counts.statements };
}

/** The current invocation's D1 totals so far, or null outside any guarded invocation. */
export function currentD1Counts(): D1Counts | null {
  const state = invocation.getStore();
  return state ? { calls: state.calls, statements: state.statements } : null;
}

/** How the guard sleeps and draws jitter; replaced only by tests, so none waits on the clock. */
interface D1GuardTiming {
  sleep(ms: number): Promise<void>;
  random(): number;
}

const REAL_TIMING: D1GuardTiming = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
};

let timing: D1GuardTiming = REAL_TIMING;

/** Replaces the sleep and the jitter source (a test's), or restores the real ones with no argument. */
export function __setD1GuardTimingForTests(replacement?: Partial<D1GuardTiming>): void {
  timing = replacement ? { ...REAL_TIMING, ...replacement } : REAL_TIMING;
}

const PRECEDENCE: Readonly<Record<D1Cause, number>> = { export: 3, reset: 2, overloaded: 1 };

function logUnavailable(state: InvocationState): void {
  if (state.logged || state.unavailable === null) return;
  state.logged = true;
  console.warn(`[d1-guard] unavailable cause=${state.unavailable} retries=${state.retries}`);
}

function markUnavailable(state: InvocationState, cause: D1Cause, read: boolean): void {
  if (state.unavailable === null || PRECEDENCE[cause] > PRECEDENCE[state.unavailable]) {
    state.unavailable = cause;
  }
  if (!read) state.nonRead = true;
  // A `waitUntil` job that fails after its invocation ended is logged here, once.
  if (state.ended) logUnavailable(state);
}

async function retryAfter<T>(
  state: InvocationState,
  failure: unknown,
  isRead: () => boolean,
  invoke: () => Promise<T>,
): Promise<T> {
  let error = failure;
  let next = 0;
  for (;;) {
    const entry = transientEntryOf(error);
    if (entry === null) throw error;
    const read = isRead();
    const delay = read && entry.retried ? state.delaysMs[next] : undefined;
    if (delay !== undefined) {
      // Whole milliseconds, so the largest jitter on the full schedule fills the budget exactly
      // (250 * 1.2 + 1,000 * 1.2 = 1,500) instead of overrunning it by a rounding error.
      const ms = Math.round(delay * (1 + D1_RETRY_JITTER * timing.random()));
      if (ms <= state.budgetMs) {
        state.budgetMs -= ms;
        state.retries += 1;
        next += 1;
        await timing.sleep(ms);
        try {
          return await invoke();
        } catch (again) {
          error = again;
          continue;
        }
      }
    }
    markUnavailable(state, entry.cause, read);
    throw error;
  }
}

/** Runs one D1 call under the current invocation's state, if there is one. */
function guardedCall<T>(isRead: () => boolean, invoke: () => Promise<T>): Promise<T> {
  const state = invocation.getStore();
  if (!state) return invoke();
  let first: Promise<T>;
  try {
    first = Promise.resolve(invoke());
  } catch (err) {
    // D1 rejects rather than throws; a synchronous throw is passed on as it came, after noting it.
    const cause = classifyD1Error(err);
    if (cause !== null) markUnavailable(state, cause, isRead());
    throw err;
  }
  return first.then(undefined, (err: unknown) => retryAfter(state, err, isRead, invoke));
}

/** A guarded statement's original, for `batch`. */
const originals = new WeakMap<object, object>();
/** Whether a guarded statement is a read, decided on first need. */
const readOf = new WeakMap<object, () => boolean>();

const STATEMENT_RUNNERS: ReadonlySet<string | symbol> = new Set(["first", "all", "raw", "run"]);

function guardStatement(statement: object, isRead: () => boolean): object {
  const guarded: object = new Proxy(statement, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== "function") return value;
      if (STATEMENT_RUNNERS.has(prop)) {
        return (...args: unknown[]) =>
          guardedCall(isRead, () => {
            tally(1);
            return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          });
      }
      if (prop === "bind") {
        return (...args: unknown[]) => {
          const bound = (value as (...a: unknown[]) => unknown).apply(target, args);
          // A binding may answer `bind` with the statement itself (the bun:sqlite test binding does).
          return bound === target ? guarded : guardStatement(bound as object, isRead);
        };
      }
      return value.bind(target);
    },
  });
  originals.set(guarded, statement);
  readOf.set(guarded, isRead);
  return guarded;
}

function memoizedReadCheck(sql: unknown): () => boolean {
  let answer: boolean | undefined;
  return () => {
    answer ??= typeof sql === "string" && isReadOnlySql(sql);
    return answer;
  };
}

/** `prepare`, `batch`, `exec` and `withSession` guarded on a database or one of its sessions. */
function guardPreparer<T extends object>(target: T): T {
  return new Proxy(target, {
    get(inner, prop) {
      const value = Reflect.get(inner, prop);
      if (typeof value !== "function") return value;
      const call = (...args: unknown[]) =>
        (value as (...a: unknown[]) => unknown).apply(inner, args);
      if (prop === "prepare") {
        return (sql: unknown, ...rest: unknown[]) =>
          guardStatement(call(sql, ...rest) as object, memoizedReadCheck(sql));
      }
      if (prop === "batch") {
        return (statements: unknown[], ...rest: unknown[]) => {
          // Anything but an array goes to the binding unchanged, to be refused there as it would be.
          if (!Array.isArray(statements)) {
            return guardedCall(
              () => false,
              () => {
                tally(0);
                return call(statements, ...rest) as Promise<unknown>;
              },
            );
          }
          const list = statements;
          const raw = list.map((s) =>
            typeof s === "object" && s !== null ? (originals.get(s) ?? s) : s,
          );
          const isRead = () =>
            list.length > 0 &&
            list.every((s) => typeof s === "object" && s !== null && readOf.get(s)?.() === true);
          return guardedCall(isRead, () => {
            tally(raw.length);
            return call(raw, ...rest) as Promise<unknown>;
          });
        };
      }
      if (prop === "exec") {
        return (...args: unknown[]) =>
          guardedCall(
            () => false,
            () => {
              tally(1);
              return call(...args) as Promise<unknown>;
            },
          );
      }
      if (prop === "withSession") {
        return (...args: unknown[]) => guardPreparer(call(...args) as object);
      }
      return value.bind(inner);
    },
  });
}

const guardedOf = new WeakMap<object, D1Database>();
const guardedSet = new WeakSet<object>();

/** The guarded `DB` for a raw binding: the same object every time for the same binding. */
export function guardD1(db: D1Database): D1Database {
  if (guardedSet.has(db)) return db;
  let guarded = guardedOf.get(db);
  if (!guarded) {
    guarded = guardPreparer(db);
    guardedOf.set(db, guarded);
    guardedSet.add(guarded);
  }
  return guarded;
}

/** A new env with every binding of `env` and the guarded `DB`; `env` itself is never changed. */
export function guardD1Env<E extends { DB?: D1Database }>(env: E): E {
  const db = env?.DB;
  if (typeof db !== "object" || db === null) return env;
  const guarded = guardD1(db);
  return guarded === db ? env : { ...env, DB: guarded };
}

function newState(policy: D1RetryPolicy): InvocationState {
  return {
    budgetMs: policy.budgetMs,
    unavailable: null,
    nonRead: false,
    retries: 0,
    calls: 0,
    statements: 0,
    delaysMs: policy.delaysMs,
    ended: false,
    logged: false,
  };
}

async function runInvocation<T>(policy: D1RetryPolicy, work: () => Promise<T>): Promise<T> {
  const state = newState(policy);
  try {
    return await invocation.run(state, work);
  } finally {
    state.ended = true;
    logUnavailable(state);
  }
}

/** A service-binding method's work, run in its own state with the request schedule and a guarded env. */
export function guardD1Rpc<T>(env: Bindings, work: (env: Bindings) => Promise<T>): Promise<T> {
  return runInvocation(REQUEST_RETRY_POLICY, () => work(guardD1Env(env)));
}

/**
 * `handlers` with its queue, email and scheduled handlers each run in its own state with the handler
 * schedule and a guarded env. No response to convert: a handler only gains the retries of its reads.
 * `fetch` is passed through (`guardD1Requests` covers it).
 */
export function guardD1Handlers<T extends NonFetchHandlers>(handlers: T): T {
  return {
    ...handlers,
    queue: (batch: MessageBatch<unknown>, env: Bindings, ctx: ExecutionContext) =>
      runInvocation(HANDLER_RETRY_POLICY, () => handlers.queue(batch, guardD1Env(env), ctx)),
    email: (message: ForwardableEmailMessage, env: Bindings, ctx?: ExecutionContext) =>
      runInvocation(HANDLER_RETRY_POLICY, () => handlers.email(message, guardD1Env(env), ctx)),
    scheduled: (event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) =>
      runInvocation(HANDLER_RETRY_POLICY, () => handlers.scheduled(event, guardD1Env(env), ctx)),
  };
}

/** The message of the 503, per cause and whether a write was among the failures. */
function d1UnavailableMessage(cause: D1Cause, nonRead: boolean): string {
  if (nonRead && cause === "reset") {
    return "The database was briefly unavailable, and the change may or may not have been saved. Check before retrying.";
  }
  return `The database is briefly unavailable. Retry after ${D1_RETRY_AFTER_SECONDS[cause]} seconds.`;
}

/** The headers a converted response keeps from the one it replaces. */
function isKeptHeader(name: string): boolean {
  return name.startsWith("access-control-") || name === "vary" || name === "x-request-id";
}

/** The 503 for `cause`, built fresh, carrying only the allowed headers of `replaced`. */
function unavailableResponse(cause: D1Cause, nonRead: boolean, replaced: Response): Response {
  const seconds = D1_RETRY_AFTER_SECONDS[cause];
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Retry-After": String(seconds),
  });
  for (const [name, value] of replaced.headers) {
    if (isKeptHeader(name)) headers.append(name, value);
  }
  return new Response(
    JSON.stringify({
      error: "Service Unavailable",
      message: d1UnavailableMessage(cause, nonRead),
      retry_after: seconds,
    }),
    { status: 503, headers },
  );
}

type GuardContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/** Sets the reason on `c.res`, rebuilding the response when its headers are immutable. */
function labelResponse(c: GuardContext, reason: D1UnavailableReason): void {
  try {
    c.res.headers.set(ERROR_REASON_HEADER, reason);
    return;
  } catch {
    // A fetched `Response` has immutable headers in workerd: copy it below.
  }
  const rebuilt = new Response(c.res.body, c.res);
  rebuilt.headers.set(ERROR_REASON_HEADER, reason);
  c.res = undefined;
  c.res = rebuilt;
}

/** Replaces `c.res` with the 503 and labels it for `recordServerErrors`. */
async function replaceWithUnavailable(c: GuardContext, state: D1GuardState, cause: D1Cause) {
  const replaced = c.res;
  const fresh = unavailableResponse(cause, state.nonRead, replaced);
  try {
    await replaced.body?.cancel();
  } catch {
    // A body already read or locked has nothing left to release.
  }
  // Hono's `res` setter copies the previous response's headers onto the new one (the previous value
  // wins) unless the previous response is cleared first.
  c.res = undefined;
  c.res = fresh;
  c.res.headers.set(ERROR_REASON_HEADER, D1_REASON[cause]);
}

/**
 * The entry point's second middleware, directly after `recordServerErrors` and before the host fork:
 * every host's handlers see the guarded env and run in the request's state, and a request that ends
 * unavailable answers as the module comment says.
 */
export async function guardD1Requests(c: GuardContext, next: Next): Promise<void> {
  const state = newState(REQUEST_RETRY_POLICY);
  c.env = guardD1Env(c.env);
  let thrown: { error: unknown } | null = null;
  try {
    await invocation.run(state, () => next());
  } catch (error) {
    thrown = { error };
  }
  state.ended = true;
  const cause = state.unavailable;
  if (cause === null) {
    if (thrown) throw thrown.error;
    return;
  }
  logUnavailable(state);
  if (thrown) {
    // A throw that escaped every error handler, in a request that ran into a transient D1 refusal. What
    // the request had set so far (the CORS answer among it) is `c.res`, of which the allowlist is kept.
    const replaced = c.res;
    try {
      await replaced.body?.cancel();
    } catch {
      // A body already read or locked has nothing left to release.
    }
    c.res = undefined;
    c.res = unavailableResponse(cause, state.nonRead, replaced);
    c.res.headers.set(ERROR_REASON_HEADER, D1_REASON[cause]);
    return;
  }
  const status = c.res.status;
  if (status === 500 || status === 401) {
    await replaceWithUnavailable(c, state, cause);
  } else if (
    (status === 502 || status === 503 || status === 504) &&
    !c.res.headers.has(ERROR_REASON_HEADER)
  ) {
    labelResponse(c, D1_REASON[cause]);
  }
}
