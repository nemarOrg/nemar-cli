/**
 * Unsampled failure records (#2634, part of #2633; step S1E of the cf-cost plan, section 2.1).
 *
 * Production samples Workers Logs at 0.2, and head sampling keeps or drops a whole invocation, so four
 * failures in five leave no log line at all. This module writes one Analytics Engine data point, to the
 * dataset bound as `ANALYTICS_ERRORS` (`nemar_api_errors` in production, `nemar_api_errors_dev` on
 * staging), for each of:
 *
 *  - every response with a status at or above 500, on every host (api, data, zarr and mcp), written by
 *    `recordServerErrors`, the FIRST middleware on the entry point's `app`, so it sees each host fork's
 *    response;
 *  - a request whose handling throws past every error handler: one point with status 500, then the
 *    error is rethrown;
 *  - a throw from the queue, email or scheduled handler, written by `recordHandlerFailures`, which wraps
 *    all three on the entry point's default export: one point with status 500, then the error is rethrown.
 *
 * POINT LAYOUT. A contract with whoever reads the dataset; change it only together with them.
 *
 *   index1  = the dataset id when there is one, else `<host kind>:<status>` (`api:503`, `queue:500`)
 *   blob1   = host kind: `api`, `data`, `zarr` or `mcp` (`resolveHostRoute` on the request URL's
 *             hostname, never the Host header), or `queue`, `email` or `scheduled` for a handler
 *   blob2   = the request method; empty for a handler
 *   blob3   = `redactSecretPaths(url.pathname)` cut to 512 characters, never the query string; for a
 *             handler, the queue name, `email`, or the cron expression
 *   blob4   = the ray id (the `cf-ray` request header), or empty
 *   blob5   = the colo (`request.cf.colo`), or empty
 *   blob6   = the dataset id, or empty: the first path segment on the data host, or the segment after
 *             `/data/` or `/datasets/` on the api host (with or without `/nemar`), when
 *             `isValidDatasetId` accepts it; zarr, mcp and the handlers carry none
 *   blob7   = the reason, one of the bounded vocabulary below
 *   double1 = the status (500 for a throw)
 *   double2 = how many failures the cap suppressed before this point (normally 0)
 *
 * Nothing else is written: no IP address, no query string, no other header, no body.
 *
 * THE INDEX is the dataset id because Analytics Engine samples writes per index value under load, and a
 * low-cardinality index (one host) would be sampled hardest. Readers therefore always weight by
 * `_sample_interval`.
 *
 * REASONS travel from where the failure is known to this middleware in an internal response header,
 * `x-nemar-error-reason`, which the middleware ALWAYS removes before the response leaves (rebuilding the
 * `Response` when its headers are immutable). A header value outside the vocabulary is recorded as
 * `unclassified`, so the blob stays bounded whatever a response carries.
 *
 *   annex-head-403     the plain annex object's HEAD answered 403 (#2656)
 *   annex-head-status  the plain annex object's HEAD answered another status that is neither 200 nor 404
 *   annex-fetch-error  an S3 request for the object or its chunks threw, or the plain object's GET
 *                      answered a status other than 200 or no body
 *   annex-mismatch     a size disagreed: the manifest against the annex key, or the plain object's
 *                      HEAD or GET against the manifest
 *   annex-chunks       the chunked fallback could not serve: no chunk prefix, an incomplete or oversized
 *                      chunk set or listing, a spent chunk-request budget, or a bad first chunk answer
 *   annex-missing      neither the plain object nor any chunk exists (`delivery.kind === "missing"`)
 *   maintenance        the maintenance mode refused the request (`respond503`)
 *   exception:<name>   an exception, with the error's `name` when it matches
 *                      `^[A-Za-z][A-Za-z0-9]{0,39}$`, else `exception:Error` (from `api.onError`, from
 *                      Hono's own error handler on `app`, from this middleware's catch, and from the
 *                      handler wrappers)
 *   unclassified       a 5xx no code labeled
 *
 * THE CAP. Each isolate writes at most 120 points per clock minute, across every kind. Past it, the
 * failures are counted instead of written, and the next point written in a later minute carries that
 * count in `double2`, after which the count starts again. It bounds an incident like nm000254's (8k 503s
 * an hour would otherwise be about 5.8M points a month, against the 10M a month the account includes
 * across every dataset) and the maintenance mode, which answers every request with 503. The count of
 * failures is then
 *
 *   SUM(_sample_interval * (1 + double2))
 *
 * which is exact while Analytics Engine keeps every point and approximate when it samples: a kept point's
 * `_sample_interval` says how many written points it stands for, and their carried counts need not equal
 * its own. The cap is per isolate, so the Worker as a whole writes up to 120 points a minute for each
 * isolate that is failing, and a count still held when an isolate is evicted is lost.
 *
 * RESIDUALS, stated so nobody assumes more:
 *  - a job a handler hands to `waitUntil` with its own `.catch` is not recorded (most of the scheduled
 *    handler's jobs do so: their failures reach only the sampled logs);
 *  - a stream that fails after its status was sent (a 200 or 206 whose body errors) is not a 5xx here;
 *  - a failure inside this module is swallowed: recording must never change a response.
 *
 * Writing never throws: a missing binding writes nothing, and a throw from `writeDataPoint` is ignored.
 * nemar-observability does not read this dataset yet.
 */

import type { Context, Next } from "hono";
import { isValidDatasetId } from "../services/datasetId";
import { resolveHostRoute } from "../services/host-routing";
import type { Bindings, Variables } from "../types/bindings";
import { redactSecretPaths } from "./access-log";

/** The internal response header that carries a failure's reason to `recordServerErrors`. */
export const ERROR_REASON_HEADER = "x-nemar-error-reason";

/** Why annex delivery could not serve (`AnnexDelivery`'s `unavailable` returns carry one). */
export type AnnexUnavailableCode =
  | "annex-head-403"
  | "annex-head-status"
  | "annex-fetch-error"
  | "annex-mismatch"
  | "annex-chunks";

export type ErrorReason =
  | AnnexUnavailableCode
  | "annex-missing"
  | "maintenance"
  | `exception:${string}`
  | "unclassified";

/** Where a failure happened: a request host, or one of the three non-fetch handlers. */
export type FailureKind = "api" | "data" | "zarr" | "mcp" | "queue" | "email" | "scheduled";

/** Points written per isolate per clock minute; failures past it are counted, not written. */
export const ERROR_POINTS_PER_MINUTE = 120;

/** The longest path written, in UTF-16 code units. */
export const ERROR_PATH_MAX = 512;

const FIXED_REASONS: ReadonlySet<string> = new Set<ErrorReason>([
  "annex-head-403",
  "annex-head-status",
  "annex-fetch-error",
  "annex-mismatch",
  "annex-chunks",
  "annex-missing",
  "maintenance",
  "unclassified",
]);

const EXCEPTION_NAME_RE = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const EXCEPTION_REASON_RE = /^exception:[A-Za-z][A-Za-z0-9]{0,39}$/;

/** `exception:<name>` for a thrown value: its `name` when that is a plain identifier, else `Error`. */
export function exceptionReason(err: unknown): ErrorReason {
  const name =
    typeof err === "object" && err !== null ? (err as { name?: unknown }).name : undefined;
  return `exception:${typeof name === "string" && EXCEPTION_NAME_RE.test(name) ? name : "Error"}`;
}

/** `response` with its reason set for `recordServerErrors`, which removes it before it leaves. */
export function withErrorReason(response: Response, reason: ErrorReason): Response {
  response.headers.set(ERROR_REASON_HEADER, reason);
  return response;
}

function isErrorReason(value: string): value is ErrorReason {
  return FIXED_REASONS.has(value) || EXCEPTION_REASON_RE.test(value);
}

/** The dataset id a request path names, by the rule in the module comment, or empty. */
export function datasetIdOfPath(kind: FailureKind, pathname: string): string {
  let candidate: string | undefined;
  if (kind === "data") {
    candidate = pathname.split("/")[1];
  } else if (kind === "api") {
    candidate = /^(?:\/nemar)?\/(?:data|datasets)\/([^/]+)/.exec(pathname)?.[1];
  }
  return candidate !== undefined && isValidDatasetId(candidate) ? candidate : "";
}

export interface FailureRecord {
  kind: FailureKind;
  method: string;
  path: string;
  ray: string;
  colo: string;
  datasetId: string;
  reason: ErrorReason;
  status: number;
}

/** The data point for one failure, in the module comment's layout. Pure. */
export function buildErrorDataPoint(
  record: FailureRecord,
  suppressed: number,
): AnalyticsEngineDataPoint {
  return {
    indexes: [record.datasetId || `${record.kind}:${record.status}`],
    blobs: [
      record.kind,
      record.method,
      record.path.slice(0, ERROR_PATH_MAX),
      record.ray,
      record.colo,
      record.datasetId,
      record.reason,
    ],
    doubles: [record.status, suppressed],
  };
}

/** The per-isolate cap's state: the clock minute it counts, points written in it, failures held. */
const cap = { minute: Number.NaN, written: 0, suppressed: 0 };

/** Clears the cap, so each test starts from an empty minute. */
export function __resetServerErrorCapForTests(): void {
  cap.minute = Number.NaN;
  cap.written = 0;
  cap.suppressed = 0;
}

/**
 * Writes one point for `record`, under the cap. Never throws, and does nothing without the binding
 * (nothing is counted either: there is nowhere to report the count).
 */
export function recordFailure(
  env: Pick<Bindings, "ANALYTICS_ERRORS">,
  record: FailureRecord,
): void {
  const dataset = env.ANALYTICS_ERRORS;
  if (!dataset) return;
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== cap.minute) {
    cap.minute = minute;
    cap.written = 0;
  }
  if (cap.written >= ERROR_POINTS_PER_MINUTE) {
    cap.suppressed += 1;
    return;
  }
  cap.written += 1;
  const carried = cap.suppressed;
  cap.suppressed = 0;
  try {
    dataset.writeDataPoint(buildErrorDataPoint(record, carried));
  } catch {
    // Ignored by design: telemetry must not break a response or a handler. The carried count is kept
    // for the next point.
    cap.suppressed += carried;
  }
}

type ServerErrorContext = Context<{ Bindings: Bindings; Variables: Variables }>;

function recordRequestFailure(c: ServerErrorContext, status: number, reason: ErrorReason): void {
  try {
    const request = c.req.raw;
    const url = new URL(request.url);
    const kind = resolveHostRoute(url.hostname, c.env);
    const colo = (request.cf as { colo?: unknown } | undefined)?.colo;
    recordFailure(c.env, {
      kind,
      method: request.method,
      path: redactSecretPaths(url.pathname),
      ray: request.headers.get("cf-ray") ?? "",
      colo: typeof colo === "string" ? colo : "",
      datasetId: datasetIdOfPath(kind, url.pathname),
      reason,
      status,
    });
  } catch {
    // Recording must never change a response.
  }
}

/** Removes the internal reason header from `c.res`, rebuilding the response if its headers are immutable. */
function stripReasonHeader(c: ServerErrorContext): void {
  try {
    c.res.headers.delete(ERROR_REASON_HEADER);
  } catch {
    // A fetched or redirect `Response` has immutable headers in workerd: copy it, then drop the header.
    const rebuilt = new Response(c.res.body, c.res);
    rebuilt.headers.delete(ERROR_REASON_HEADER);
    // Hono's `res` setter copies the previous response's headers onto the new one, the reason among
    // them, unless the previous response is cleared first.
    c.res = undefined;
    c.res = rebuilt;
  }
}

/**
 * The entry point's first middleware: one point for every response at or above 500 and for every throw
 * that escapes the stack (recorded as a 500, then rethrown), and the reason header removed from every
 * response.
 */
export async function recordServerErrors(c: ServerErrorContext, next: Next): Promise<void> {
  try {
    await next();
  } catch (err) {
    recordRequestFailure(c, 500, exceptionReason(err));
    throw err;
  }
  const header = c.res.headers.get(ERROR_REASON_HEADER);
  if (c.res.status >= 500) {
    let reason: ErrorReason = "unclassified";
    if (header !== null) reason = isErrorReason(header) ? header : "unclassified";
    else if (c.error) reason = exceptionReason(c.error);
    recordRequestFailure(c, c.res.status, reason);
  }
  if (header !== null) stripReasonHeader(c);
}

/** The three non-fetch handlers, in the shape the entry point's default export declares them. */
export interface NonFetchHandlers {
  queue(batch: MessageBatch<unknown>, env: Bindings, ctx: ExecutionContext): Promise<void>;
  email(message: ForwardableEmailMessage, env: Bindings, ctx?: ExecutionContext): Promise<void>;
  scheduled(event: ScheduledEvent, env: Bindings, ctx: ExecutionContext): Promise<void>;
}

async function recordThrowOf(
  env: Bindings,
  kind: "queue" | "email" | "scheduled",
  path: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    recordFailure(env, {
      kind,
      method: "",
      path,
      ray: "",
      colo: "",
      datasetId: "",
      reason: exceptionReason(err),
      status: 500,
    });
    throw err;
  }
}

/**
 * `handlers` with its queue, email and scheduled handlers wrapped: each awaits the original inside
 * `try`, and a throw writes one point (status 500, the exception's reason) and is rethrown, so the
 * platform's retry and failure reporting are unchanged. Everything else (`fetch`) is passed through.
 */
export function recordHandlerFailures<T extends NonFetchHandlers>(handlers: T): T {
  return {
    ...handlers,
    queue: (batch: MessageBatch<unknown>, env: Bindings, ctx: ExecutionContext) =>
      recordThrowOf(env, "queue", batch.queue, () => handlers.queue(batch, env, ctx)),
    email: (message: ForwardableEmailMessage, env: Bindings, ctx?: ExecutionContext) =>
      recordThrowOf(env, "email", "email", () => handlers.email(message, env, ctx)),
    scheduled: (event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) =>
      recordThrowOf(env, "scheduled", event.cron, () => handlers.scheduled(event, env, ctx)),
  };
}
