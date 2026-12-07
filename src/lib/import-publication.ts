/**
 * How an import's finalize hands its publication to the server (ADR 0156, which supersedes ADR
 * 0089's wait for the identifier screen).
 *
 * Finalize never approves a mirror. It requests publication, records the importer's own holds on
 * the request, and exits: the server publishes the import when its data is verified, its BIDS
 * validation is green and its identifier screen is clear or acknowledged
 * (`backend/src/services/import-release.ts`). Waiting here was bounded by the job's timeout, and
 * a verdict that arrived after it was approved by nobody.
 *
 * **A request in force is success.** A request the server recorded (a fresh one, one an earlier
 * run left open, one blocked while BIDS validation runs) is what finalize is for, so each of these
 * answers is a success: the server continues from it. A 5xx is not taken at its word either: in
 * November 2026 five finalize runs got HTTP 500 for a request the server had recorded, so a 5xx is
 * logged (its status and body) and followed by a status read, and a request in force there is a
 * success too.
 *
 * **The importer's own holds are written on the request.** The screen cannot see that a forward fix
 * left originals in the pushed history, or that the staging manifest has no scrub record, so for
 * those the request is denied with a fixed reason (`IMPORTER_HOLD_REASONS`) before the server could
 * release it; publishing then takes a person's new request, which re-runs the screen.
 */

import { ApiError } from "./api/errors.js";
import { denyPublication, getPublishStatus, requestPublication } from "./api/publish.js";
import type { ImportPrivacyRecord } from "./s3-server-copy.js";

/** The outcome of finalize's publication step, as one fixed word. */
export type ImportPublicationOutcome =
  /** A request is in force; the server publishes the import when every gate clears. */
  | "requested"
  /** The dataset was public before this run (a data re-copy); nothing was requested. */
  | "already-published"
  /** The importer held the publication itself; the request was denied with the reason. */
  | "review";

/** Why an outcome is `review`. Fixed words. */
export type ImportPublicationReason =
  /** The import's scrub changed content git tracks, whose original the pushed history still holds. */
  | "history-holds-originals"
  /** The staging manifest has no scrub record (an older prepare), so whether the scrub ran is unknown. */
  | "no-scrub-record";

export interface PublicationDecision {
  outcome: ImportPublicationOutcome;
  reason?: ImportPublicationReason;
  /** For `requested`: the status the request is in (`requested`, `approving`, `blocked`). */
  requestStatus?: string;
  /** For a `blocked` request: why, as the server words it. */
  blockReason?: string;
}

/**
 * What the importer writes on a request it holds itself (ADR 0089), through the deny route: fixed
 * words a person reads in the denial mail and the request's record. The screen cannot see these
 * holds, so a request left open would show only its verdict, and a clean verdict would be released.
 */
export const IMPORTER_HOLD_REASONS: Record<ImportPublicationReason, string> = {
  "history-holds-originals":
    "Held by the importer (ADR 0089): its identifier scrub changed files git tracks, and the pushed history still holds their original content. Rewrite the history with ADR 0085's tools, or request publication again to publish the history as it is.",
  "no-scrub-record":
    "Held by the importer (ADR 0089): the import's staging manifest has no valid record of the identifier scrub, so whether it ran is unknown. Re-run the import's prepare phase, or check the dataset and request publication again.",
};

/** Attempts at recording a hold before finalize gives up and fails loudly. */
const HOLD_ATTEMPTS = 3;
/** Attempts at the request when the server answers 5xx and shows no request in force. */
export const REQUEST_ATTEMPTS = 3;
/** The pause between those attempts, and between hold attempts. */
const RETRY_MS = 10_000;

/** The statuses of a request in force (`OPEN_REQUEST_STATUSES_SQL` on the server). */
const IN_FORCE = new Set(["requested", "approving", "blocked"]);

/** The backend's 409 body for a dataset that is already public (routes/datasets/publication.ts). */
const ALREADY_PUBLISHED = "Dataset is already published";
/** The backend's 409 body for a dataset with an open request. */
const REQUEST_EXISTS = "A publication request already exists";

export interface RequestOptions {
  sleep?: (ms: number) => Promise<void>;
  retryMs?: number;
  /** Where a 5xx is logged; the finalize log by default. Fixed words, the status and the body. */
  log?: (line: string) => void;
}

/** The privacy record is one this finalize understands, and says exactly whether history holds. */
function isPrivacyRecord(x: unknown): x is ImportPrivacyRecord {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  return r.version === 1 && typeof r.historyHoldsOriginals === "boolean";
}

/** A server or network failure: the answer says nothing about whether the request was recorded. */
function isServerFailure(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.statusCode >= 500 || err.statusCode === 0);
}

/** The body of a failed answer, for the log: the parsed body, or the message when there was none. */
function bodyOf(err: ApiError): string {
  if (err.rawBody !== undefined) {
    try {
      return JSON.stringify(err.rawBody);
    } catch {
      // Fall through to the message.
    }
  }
  return JSON.stringify({ message: err.message });
}

/**
 * Request publication and return once a request is in force. Throws when none is, after
 * {@link REQUEST_ATTEMPTS} attempts for a server failure, or at once for a refusal.
 */
export async function requestImportPublication(
  nemarId: string,
  opts: RequestOptions = {},
): Promise<PublicationDecision> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = opts.log ?? ((line: string) => console.error(line));
  let lastFailure: unknown;
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt++) {
    try {
      await requestPublication(nemarId);
      return { outcome: "requested", requestStatus: "requested" };
    } catch (err) {
      if (err instanceof ApiError && err.message === ALREADY_PUBLISHED) {
        return { outcome: "already-published" };
      }
      if (err instanceof ApiError && err.statusCode === 409 && err.message === REQUEST_EXISTS) {
        const status = (err.rawBody as { status?: unknown } | undefined)?.status;
        return {
          outcome: "requested",
          requestStatus: typeof status === "string" ? status : "requested",
        };
      }
      // Recorded and held: BIDS validation still running, or failed. The server re-checks a
      // pending one on its 30-minute tick and holds a failed one with its cause.
      if (err instanceof ApiError && err.statusCode === 422 && err.blockReason) {
        return { outcome: "requested", requestStatus: "blocked", blockReason: err.blockReason };
      }
      if (!isServerFailure(err)) throw err;
      lastFailure = err;
      // Logged whole, so the next one can be traced: the server's error record (`nemar_api_errors`)
      // is keyed by the time, the route and the dataset.
      log(
        `Request publication answered HTTP ${err.statusCode} at ${new Date().toISOString()} (attempt ${attempt}/${REQUEST_ATTEMPTS}, cf-ray ${err.responseHeaders?.get("cf-ray") ?? "none"}): ${bodyOf(err)}`,
      );
    }
    // A 5xx says nothing about whether the request was recorded: the status says.
    try {
      const status = await getPublishStatus(nemarId);
      if (IN_FORCE.has(status.status)) {
        log(`A request is in force after that answer (status ${status.status}); continuing.`);
        return {
          outcome: "requested",
          requestStatus: status.status,
          ...(status.status === "blocked" && status.block_reason
            ? { blockReason: status.block_reason }
            : {}),
        };
      }
    } catch (err) {
      const words = err instanceof ApiError ? `HTTP ${err.statusCode}` : "no answer";
      log(`The publication status could not be read after that answer (${words}).`);
    }
    if (attempt < REQUEST_ATTEMPTS) await sleep(opts.retryMs ?? RETRY_MS);
  }
  throw lastFailure;
}

/**
 * Write the importer's own hold on the request in force, when the staging manifest says there is
 * one. Returns `review` with the reason when it held, null when there is no hold. Throws when a
 * hold could not be written: a request left open would be released on a clean verdict.
 */
export async function recordImporterHold(
  nemarId: string,
  privacy: ImportPrivacyRecord | undefined,
  opts: { sleep?: (ms: number) => Promise<void>; retryMs?: number } = {},
): Promise<PublicationDecision | null> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const hold: ImportPublicationReason | null = !isPrivacyRecord(privacy)
    ? "no-scrub-record"
    : privacy.historyHoldsOriginals
      ? "history-holds-originals"
      : null;
  if (hold === null) return null;
  for (let attempt = 1; ; attempt++) {
    try {
      await denyPublication(nemarId, IMPORTER_HOLD_REASONS[hold]);
      return { outcome: "review", reason: hold };
    } catch {
      if (attempt >= HOLD_ATTEMPTS) {
        throw new Error(
          `could not record the importer's hold (${hold}) on the publication request after ${HOLD_ATTEMPTS} attempts; deny it by hand before the server releases it`,
        );
      }
      await sleep(opts.retryMs ?? RETRY_MS);
    }
  }
}

/** The fixed sentence the finalize log prints for a decision. Counts and words only: the log is public. */
export function describePublicationDecision(id: string, d: PublicationDecision): string {
  switch (d.outcome) {
    case "requested":
      return d.requestStatus === "blocked"
        ? `Publication requested and held (${d.blockReason ?? "blocked"}); the server publishes it when every gate clears.`
        : "Publication requested; the server publishes it when every gate clears.";
    case "already-published":
      return `${id} was already published; publication not requested (data re-copy only)`;
    case "review":
      return `Import held (${d.reason}); the publication request was denied with that reason. An admin decides: nemar admin dataset publish list`;
  }
}
