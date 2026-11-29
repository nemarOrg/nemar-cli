/**
 * The metadata completeness check's dispatch, claim and result (ADR 0146, epic #2524 phase 1a.2).
 *
 * The Worker never reads a dataset's files for this. It dispatches `run-metadata-quality` on
 * `nemarDatasets/.github` for one (dataset, version), with the commit of the version's tag (ADR 0143)
 * and a one-shot callback token; the workflow claims the run, runs the checker from nemar-cli `main`
 * over that commit as git data, and posts the document back. The result route checks it and stores it
 * append-only in `dataset_quality_records` (services/quality-records.ts).
 *
 * THREE TRIGGERS, NO CRON. A new version row (`hook:version`, from `/manifest-ready`), a Zarr conversion
 * that brings the reader's facts for a commit already checked without them (`hook:reader`, from
 * `/zarr-ready`), and an administrator's catalog run (`catalog`, or `admin` for one named dataset,
 * `POST /admin/datasets/metadata-quality-sweep`). Nothing is scheduled; `DEV_CRON_ALLOWLIST` is untouched.
 *
 * THE OWNER'S SWITCH. `METADATA_QUALITY_DISPATCH` must be exactly "1" or nothing is dispatched, and a
 * hook returns before any I/O. It is absent from wrangler-sccn.toml on purpose
 * (backend/test/metadata-quality-switch-flag.test.ts) and set by the owner once the workflow is deployed.
 *
 * BOUNDS. One run in flight per dataset (a nonce younger than the report deadline); a backoff after
 * consecutive failures of the same version (never of a newer one); at most
 * {@link METADATA_QUALITY_DAILY_CAP} datasets dispatched per UTC day across every trigger; at most
 * {@link METADATA_QUALITY_SLICE_MAX} per administrator call. A new version a hook could not dispatch at
 * once (another version in flight, or the cap) is queued, and the catalog run takes it first. The
 * reserved fixture band (`nm0999xx`, `xx0999xx`) is dispatched only when an administrator names the id.
 *
 * The attempt lives in `datasets.sweep_stamps` (`$.metadata_quality_*`, services/sweep-stamps.ts); this
 * module is the only writer of those paths. Every log line is ids, versions, fixed words and statuses:
 * never a token, a nonce, a document byte or a path.
 */

import { toVersionTag } from "../../../shared/contract/version.js";
import { metadataElements } from "../../../shared/metadata-quality/index.js";
import { METADATA_CHECKER } from "../../../shared/metadata-quality/version.js";
import type { Bindings } from "../types/bindings.js";
import { isReservedFixtureId, isValidDatasetId } from "./datasetId.js";
import { getDatasetsAuth } from "./github-auth.js";
import { signMetadataQualityCallbackToken } from "./github/callback-tokens.js";
import {
  MetadataQualityDispatchRejected,
  approvalDispatchEnvironment,
  errorClassName,
  triggerMetadataQualityRun,
} from "./github/dispatch.js";
import { VALIDATOR_VERSION } from "./github/shared.js";
import { QUALITY_DATASET_GATE_SQL } from "./quality-documents.js";
import { compareVersions } from "./quality-records.js";
import {
  METADATA_QUALITY_ATTEMPTED_AT_PATH,
  METADATA_QUALITY_ATTEMPT_COMMIT_PATH,
  METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH,
  METADATA_QUALITY_ATTEMPT_VERSION_PATH,
  METADATA_QUALITY_CLAIMED_AT_PATH,
  METADATA_QUALITY_DAY_PATH,
  METADATA_QUALITY_ERROR_PATH,
  METADATA_QUALITY_FAILURES_PATH,
  METADATA_QUALITY_NONCE_PATH,
  METADATA_QUALITY_QUEUED_VERSION_PATH,
  METADATA_QUALITY_VALIDATOR_PIN_PATH,
} from "./sweep-stamps.js";
import { versionTagCommit } from "./zarr-source-check.js";

const LOG = "[metadata-quality]";

// --- The numbers --------------------------------------------------------------------------------------

/** Datasets dispatched per UTC day, at most, across every trigger. */
export const METADATA_QUALITY_DAILY_CAP = 300;

/** Datasets one administrator call takes, at most, and by default. */
export const METADATA_QUALITY_SLICE_MAX = 25;
export const METADATA_QUALITY_SLICE_DEFAULT = 10;

/**
 * An attempt this young with its nonce still set is in flight. The workflow's job times out at 65
 * minutes; an older attempt with no result counts as unreported, and the next dispatch replaces it and
 * counts the failure (there is no watchdog cron).
 */
export const METADATA_QUALITY_REPORT_DEADLINE_MINUTES = 80;

/**
 * Hours a dataset waits after an attempt, by its count of consecutive failures (1, 2, ... 5 and more).
 * The backoff is per version: it holds back a retry of the version whose attempts failed, never the
 * check of a newer one (a dispatch for another version also resets the count).
 */
export const METADATA_QUALITY_BACKOFF_HOURS: readonly number[] = [6, 12, 24, 48, 96];

/**
 * A result is accepted for this long after its run claimed the attempt, and refused (`result_late`)
 * after: the workflow's job timeout (65 minutes) plus 15 minutes for its posting tries and clock skew.
 * A result that late is not one this run is still sending.
 */
export const METADATA_QUALITY_RESULT_DEADLINE_MINUTES = 80;

/** How long a dispatch waits for GitHub. */
export const METADATA_QUALITY_DISPATCH_TIMEOUT_MS = 10_000;

/** How long the presigned GET of the reader's index that the claim hands the job stays good. */
export const METADATA_QUALITY_INDEX_URL_SECONDS = 900;

/** A dataset version the check runs on: the bare `X.Y.Z` of `dataset_versions` and of the record's key. */
export const METADATA_QUALITY_VERSION_RE = /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/;

export type MetadataQualityTrigger = "hook:version" | "hook:reader" | "catalog" | "admin";

/**
 * What a dispatch came to, each a fixed word (the answer and the log): `dispatched` (GitHub accepted),
 * `dispatch_unconfirmed` (the answer was lost: the attempt stays pending), or why nothing was sent.
 * `not_stamped` is the conditional stamp matching no row for a reason the re-read after it could not
 * name (the read before it had passed).
 */
export const METADATA_QUALITY_DISPATCH_OUTCOMES = [
  "dispatched",
  "dispatch_unconfirmed",
  "disabled",
  "fixture_band",
  "not_eligible",
  "in_flight",
  "backoff",
  "cap_reached",
  "not_stamped",
  "dispatch_unconfigured",
  "version_tag_absent",
  "source_commit_deferred",
  "dispatch_failed",
] as const;
export type MetadataQualityDispatchOutcome = (typeof METADATA_QUALITY_DISPATCH_OUTCOMES)[number];

/** True only when the owner's switch is exactly "1". */
export function metadataQualityDispatchEnabled(env: Pick<Bindings, "METADATA_QUALITY_DISPATCH">) {
  return env.METADATA_QUALITY_DISPATCH === "1";
}

/** The metadata element ids of the inventory the checker produces, in inventory order. */
export function metadataItemIds(): string[] {
  return metadataElements().map((e) => e.id);
}

// --- SQL ----------------------------------------------------------------------------------------------

const stamp = (path: string, alias = "d") =>
  `json_extract(${alias ? `${alias}.` : ""}sweep_stamps, '${path}')`;

/** The stamps are an object, or not there yet (`json_set` on anything else writes nothing). */
const writableSql = (alias = "d") => {
  const a = alias ? `${alias}.` : "";
  return `(${a}sweep_stamps IS NULL OR json_type(${a}sweep_stamps) = 'object')`;
};

/**
 * A run in flight: a nonce, dispatched within the deadline (a time in the future is not one this wrote).
 * NULL-safe (always 0 or 1), so a nonce without a time never holds a dataset forever.
 */
const inFlightSql = (alias = "d") =>
  `COALESCE(${stamp(METADATA_QUALITY_NONCE_PATH, alias)} IS NOT NULL
     AND ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH, alias)} >= datetime('now', '-${METADATA_QUALITY_REPORT_DEADLINE_MINUTES} minutes')
     AND ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH, alias)} <= datetime('now', '+5 minutes'), 0)`;

/**
 * Waiting out a backoff for `version` (an SQL expression): failures on record, the last attempt younger
 * than their window, and that attempt of the same version; a newer version is never held back (0 or 1).
 */
const backoffSql = (version: string, alias = "d") => {
  const failures = `COALESCE(${stamp(METADATA_QUALITY_FAILURES_PATH, alias)}, 0)`;
  const last = METADATA_QUALITY_BACKOFF_HOURS.length - 1;
  const arms = METADATA_QUALITY_BACKOFF_HOURS.slice(0, last)
    .map((h, i) => `WHEN ${failures} <= ${i + 1} THEN '-${h} hours'`)
    .join(" ");
  const window = `CASE ${arms} ELSE '-${METADATA_QUALITY_BACKOFF_HOURS[last]} hours' END`;
  return `COALESCE(${failures} >= 1
     AND ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH, alias)} > datetime('now', ${window})
     AND ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH, alias)} <= datetime('now', '+5 minutes')
     AND ${stamp(METADATA_QUALITY_ATTEMPT_VERSION_PATH, alias)} = ${version}, 0)`;
};

/** Datasets other than `self` (a column) dispatched today. */
const othersTodaySql = (self: string) => `(SELECT COUNT(*) FROM datasets x
     WHERE ${stamp(METADATA_QUALITY_DAY_PATH, "x")} = date('now') AND x.dataset_id <> ${self})`;

/** The reserved fixture band, which only an administrator naming the id reaches. */
const FIXTURE_BAND_SQL = (alias = "d") =>
  `(${alias}.dataset_id GLOB 'nm0999[0-9][0-9]' OR ${alias}.dataset_id GLOB 'xx0999[0-9][0-9]')`;

/** The dataset's latest version, by the newest `dataset_versions` row. */
const LATEST_VERSION_SQL = `(SELECT dv.version FROM dataset_versions dv
      WHERE dv.dataset_id = d.dataset_id ORDER BY dv.created_at DESC, dv.id DESC LIMIT 1)`;

/** Everything a dispatch decides on, in one read. Bind: dataset id, version. */
export const METADATA_QUALITY_ELIGIBILITY_SQL = `SELECT d.status, d.ezid_status,
          ${writableSql()} AS writable,
          EXISTS (SELECT 1 FROM dataset_versions dv
                   WHERE dv.dataset_id = d.dataset_id AND dv.version = ?2) AS has_version,
          ${inFlightSql()} AS in_flight,
          ${stamp(METADATA_QUALITY_ATTEMPT_VERSION_PATH)} AS attempt_version,
          ${stamp(METADATA_QUALITY_QUEUED_VERSION_PATH)} AS queued_version,
          ${backoffSql("?2")} AS backoff,
          ${othersTodaySql("d.dataset_id")} AS others_today
     FROM datasets d WHERE d.dataset_id = ?1`;

/** How many datasets were dispatched today. */
export const METADATA_QUALITY_TODAY_SQL = `SELECT COUNT(*) AS n FROM datasets
    WHERE ${stamp(METADATA_QUALITY_DAY_PATH, "")} = date('now')`;

/**
 * The tag's commit could not be had, so nothing was dispatched: GitHub could not answer
 * (`source_commit_deferred`) or the repository has no such tag (`version_tag_absent`). The attempt is
 * stamped with the word and no nonce, so the catalog run moves past the dataset (it orders never
 * attempted first, then the oldest attempt) instead of putting it at the front of every run; no failure
 * is counted (neither is a fault of a run). Bind: word, dataset id.
 */
const NOTE_SQL = `UPDATE datasets
      SET sweep_stamps = json_set(COALESCE(sweep_stamps, '{}'),
            '${METADATA_QUALITY_ATTEMPTED_AT_PATH}', datetime('now'),
            '${METADATA_QUALITY_ERROR_PATH}', ?)
    WHERE dataset_id = ? AND ${writableSql("")} AND NOT ${inFlightSql("")}`;

/**
 * A new version that could not be dispatched now (another version's run in flight, or the daily cap):
 * it is recorded, and the catalog run takes datasets with a queued version first. Cleared by the stamp
 * of an attempt for that version or a later one, and by a record of that version or a later one landing.
 * Bind: version, dataset id.
 */
const QUEUE_SQL = `UPDATE datasets
      SET sweep_stamps = json_set(COALESCE(sweep_stamps, '{}'),
            '${METADATA_QUALITY_QUEUED_VERSION_PATH}', ?)
    WHERE dataset_id = ? AND ${writableSql("")}`;

/**
 * Stamp the attempt: a fresh nonce, the version and commit it is for, the time and the day; the claim
 * and the last error cleared, and the queued version cleared when it is ?5 (the caller passes the queued
 * version it read when this attempt's version is at or above it, else NULL, so a version queued after
 * that read is kept). The failures: a pending attempt of the same version it replaces (unreported) is
 * counted; an attempt for another version starts the count again at 0. The one conditional write,
 * re-checking the dataset, the run in flight and the daily cap, so two concurrent dispatches stamp at
 * most one attempt. The validator pin this Worker holds is stamped as the attempt's (?6), and the stored
 * pin is cleared: only this attempt's stored result sets it again (CLOSE_STORED_SQL), so a pin bump
 * re-checks a dataset once per stored run. Bind: ?1 nonce, ?2 version, ?3 commit, ?4 dataset id, ?5 queued version to clear,
 * ?6 validator pin.
 */
export const METADATA_QUALITY_STAMP_SQL = `UPDATE datasets
      SET sweep_stamps = json_remove(
            json_set(COALESCE(sweep_stamps, '{}'),
              '${METADATA_QUALITY_FAILURES_PATH}',
                CASE WHEN COALESCE(${stamp(METADATA_QUALITY_ATTEMPT_VERSION_PATH, "")}, '') <> ?2 THEN 0
                     ELSE COALESCE(${stamp(METADATA_QUALITY_FAILURES_PATH, "")}, 0)
                          + CASE WHEN ${stamp(METADATA_QUALITY_NONCE_PATH, "")} IS NOT NULL THEN 1 ELSE 0 END
                END,
              '${METADATA_QUALITY_NONCE_PATH}', ?1,
              '${METADATA_QUALITY_ATTEMPT_VERSION_PATH}', ?2,
              '${METADATA_QUALITY_ATTEMPT_COMMIT_PATH}', ?3,
              '${METADATA_QUALITY_ATTEMPTED_AT_PATH}', datetime('now'),
              '${METADATA_QUALITY_DAY_PATH}', date('now'),
              '${METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH}', ?6),
            '${METADATA_QUALITY_CLAIMED_AT_PATH}',
            '${METADATA_QUALITY_VALIDATOR_PIN_PATH}',
            '${METADATA_QUALITY_ERROR_PATH}',
            CASE WHEN ?5 IS NOT NULL AND ${stamp(METADATA_QUALITY_QUEUED_VERSION_PATH, "")} = ?5
                 THEN '${METADATA_QUALITY_QUEUED_VERSION_PATH}' ELSE '$.metadata_quality_none' END)
    WHERE dataset_id = ?4
      AND status = 'active'
      AND ${writableSql("")}
      AND NOT ${inFlightSql("")}
      AND ${othersTodaySql("datasets.dataset_id")} < ${METADATA_QUALITY_DAILY_CAP}`;

/**
 * GitHub refused the dispatch: the nonce is dropped, the word recorded, and the failure counted when the
 * bound flag is 1 (a credential GitHub refuses outright is not the dataset's fault). Compare-and-set on
 * the nonce. Bind: count flag, dataset id, nonce.
 */
const DISPATCH_FAILED_SQL = `UPDATE datasets
      SET sweep_stamps = json_remove(
            json_set(sweep_stamps,
              '${METADATA_QUALITY_ERROR_PATH}', 'dispatch_failed',
              '${METADATA_QUALITY_FAILURES_PATH}', COALESCE(${stamp(METADATA_QUALITY_FAILURES_PATH, "")}, 0) + ?),
            '${METADATA_QUALITY_NONCE_PATH}',
            '${METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH}',
            '${METADATA_QUALITY_VALIDATOR_PIN_PATH}')
    WHERE dataset_id = ? AND ${stamp(METADATA_QUALITY_NONCE_PATH, "")} = ?`;

/** The live attempt of a dataset, for the callback routes. Bind: dataset id. */
export const METADATA_QUALITY_ATTEMPT_SQL = `SELECT ${stamp(METADATA_QUALITY_NONCE_PATH)} AS nonce,
          ${stamp(METADATA_QUALITY_ATTEMPT_VERSION_PATH)} AS version,
          ${stamp(METADATA_QUALITY_ATTEMPT_COMMIT_PATH)} AS attempt_commit,
          ${stamp(METADATA_QUALITY_CLAIMED_AT_PATH)} AS claimed_at,
          COALESCE(${stamp(METADATA_QUALITY_CLAIMED_AT_PATH)}
            < datetime('now', '-${METADATA_QUALITY_RESULT_DEADLINE_MINUTES} minutes'), 0) AS late,
          ${stamp(METADATA_QUALITY_QUEUED_VERSION_PATH)} AS queued_version,
          d.zarr_source_commit
     FROM datasets d
    WHERE d.dataset_id = ? AND ${stamp(METADATA_QUALITY_NONCE_PATH)} IS NOT NULL`;

/** Take the claim: once per attempt, within the deadline. Bind: dataset id, nonce. */
const CLAIM_SQL = `UPDATE datasets
      SET sweep_stamps = json_set(sweep_stamps, '${METADATA_QUALITY_CLAIMED_AT_PATH}', datetime('now'))
    WHERE dataset_id = ?
      AND ${stamp(METADATA_QUALITY_NONCE_PATH, "")} = ?
      AND ${stamp(METADATA_QUALITY_CLAIMED_AT_PATH, "")} IS NULL
      AND ${inFlightSql("")}`;

/**
 * A result landed (a record stored, or its duplicate): the attempt is closed and the failures and the
 * last error are cleared, the attempt's validator pin becomes the stored pin, and the queued version too when it is ?3 (the caller passes the queued version
 * it read when the record's version is at or above it, else NULL). Compare-and-set on the nonce.
 * Bind: ?1 dataset id, ?2 nonce, ?3 queued version to clear.
 */
const CLOSE_STORED_SQL = `UPDATE datasets
      SET sweep_stamps = json_remove(
            json_set(sweep_stamps, '${METADATA_QUALITY_VALIDATOR_PIN_PATH}',
              ${stamp(METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH, "")}),
            '${METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH}',
            '${METADATA_QUALITY_NONCE_PATH}',
            '${METADATA_QUALITY_ERROR_PATH}',
            '${METADATA_QUALITY_FAILURES_PATH}',
            CASE WHEN ?3 IS NOT NULL AND ${stamp(METADATA_QUALITY_QUEUED_VERSION_PATH, "")} = ?3
                 THEN '${METADATA_QUALITY_QUEUED_VERSION_PATH}' ELSE '$.metadata_quality_none' END)
    WHERE dataset_id = ?1 AND ${stamp(METADATA_QUALITY_NONCE_PATH, "")} = ?2`;

/**
 * The run reported an error, or its report was refused: the word recorded, the failure counted, the
 * nonce and both validator pins dropped (a failed run does not use up the pin's re-check); nothing
 * stored. Compare-and-set on the nonce. Bind: word, dataset id, nonce.
 */
const CLOSE_FAILED_SQL = `UPDATE datasets
      SET sweep_stamps = json_remove(
            json_set(sweep_stamps,
              '${METADATA_QUALITY_ERROR_PATH}', ?,
              '${METADATA_QUALITY_FAILURES_PATH}', COALESCE(${stamp(METADATA_QUALITY_FAILURES_PATH, "")}, 0) + 1),
            '${METADATA_QUALITY_NONCE_PATH}',
            '${METADATA_QUALITY_ATTEMPT_VALIDATOR_PIN_PATH}',
            '${METADATA_QUALITY_VALIDATOR_PIN_PATH}')
    WHERE dataset_id = ? AND ${stamp(METADATA_QUALITY_NONCE_PATH, "")} = ?`;

/**
 * The catalog run's candidates: datasets passing the projection's gate, outside the reserved fixture
 * band, not in flight and not waiting out a backoff of their latest version, whose latest version has no
 * `metadataQuality` record at the current checker version, or whose latest version's newest
 * `conformance` record names another validator version than the pinned one and whose last STORED run
 * was not already at this pin (phase 1a.3: a pin bump makes the catalog run re-check once, at the cap's
 * pace; a stored run that comes back at another version, or whose validator fails, waits for the next
 * pin; a failed or unreported attempt keeps no pin, so the per-version backoff governs its retry); a queued version first, then never
 * attempted, then the oldest attempt. Bind: checker version, limit, validator version.
 */
export const METADATA_QUALITY_CANDIDATES_SQL = `SELECT d.dataset_id, ${LATEST_VERSION_SQL} AS version
     FROM datasets d
    WHERE ${QUALITY_DATASET_GATE_SQL}
      AND NOT ${FIXTURE_BAND_SQL()}
      AND ${writableSql()}
      AND NOT ${inFlightSql()}
      AND NOT ${backoffSql(LATEST_VERSION_SQL)}
      AND ${LATEST_VERSION_SQL} IS NOT NULL
      AND (NOT EXISTS (SELECT 1 FROM dataset_quality_records r
            WHERE r.dataset_id = d.dataset_id AND r.namespace = 'metadataQuality'
              AND r.dataset_version = ${LATEST_VERSION_SQL} AND r.checker_version = ?1)
        OR COALESCE((SELECT json_extract(r.document, '$.provenance.validator.version')
              FROM dataset_quality_records r
             WHERE r.dataset_id = d.dataset_id AND r.namespace = 'conformance'
               AND r.dataset_version = ${LATEST_VERSION_SQL}
             ORDER BY r.id DESC LIMIT 1) <> ?3, 0)
            AND COALESCE(${stamp(METADATA_QUALITY_VALIDATOR_PIN_PATH)}, '') <> ?3)
    ORDER BY ${stamp(METADATA_QUALITY_QUEUED_VERSION_PATH)} IS NULL,
             ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH)} IS NOT NULL,
             ${stamp(METADATA_QUALITY_ATTEMPTED_AT_PATH)},
             d.dataset_id
    LIMIT ?2`;

/** One named dataset's latest version, for an administrator's run of it. Bind: dataset id. */
const NAMED_LATEST_SQL = `SELECT d.dataset_id, ${LATEST_VERSION_SQL} AS version
     FROM datasets d WHERE d.dataset_id = ?`;

/**
 * Whether a Zarr conversion brings facts the latest record lacks: the newest `metadataQuality` record of
 * the latest version at the current checker version, its commit and whether it relied on a reader.
 * Bind: dataset id, checker version.
 */
const READER_DUE_SQL = `SELECT lv.version AS version, r.source_commit AS source_commit,
          json_type(r.facts, '$.reader') AS reader_type
     FROM (SELECT version FROM dataset_versions WHERE dataset_id = ?1
            ORDER BY created_at DESC, id DESC LIMIT 1) lv
     JOIN dataset_quality_records r
       ON r.dataset_id = ?1 AND r.namespace = 'metadataQuality'
      AND r.dataset_version = lv.version AND r.checker_version = ?2
    ORDER BY r.id DESC LIMIT 1`;

// --- The dispatch -------------------------------------------------------------------------------------

interface EligibilityRow {
  status: string | null;
  ezid_status: string | null;
  writable: number;
  has_version: number;
  in_flight: number;
  attempt_version: string | null;
  queued_version: string | null;
  backoff: number;
  others_today: number;
}

/**
 * The queued version a check of `version` satisfies (`version` is at or above it), to be cleared; else
 * null.
 */
function queuedSatisfiedBy(queued: string | null | undefined, version: string): string | null {
  return typeof queued === "string" && compareVersions(version, queued) >= 0 ? queued : null;
}

/** A row that cannot be dispatched for what it is (not for what is going on with it). */
function ineligible(row: EligibilityRow | null): boolean {
  return (
    row === null ||
    row.status !== "active" ||
    row.has_version !== 1 ||
    row.ezid_status === "unavailable" ||
    row.writable !== 1
  );
}

/** 32 random bytes as hex: the attempt's nonce. */
function freshNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A GitHub token for the central repository, or null when the Worker cannot produce one. */
async function dispatchToken(env: Bindings): Promise<string | null> {
  try {
    const auth = getDatasetsAuth(env);
    const token = auth.kind === "app" ? await auth.getToken() : auth.token;
    return token || null;
  } catch (err) {
    console.error(`${LOG} no GitHub credential (${errorClassName(err)})`);
    return null;
  }
}

/**
 * Dispatch the check of one dataset version, in this order, each step's word being the answer:
 * the switch (`disabled`, before any I/O); the id (`not_eligible`) and the fixture band unless an
 * administrator named it (`fixture_band`); the dataset (active, the version among its versions, not
 * tombstoned, stamps writable: else `not_eligible`); a run in flight (`in_flight`); the backoff of this
 * version unless named (`backoff`; a newer version is never held back by an older one's failures); the
 * daily cap (`cap_reached`); the secret and a GitHub token (`dispatch_unconfigured`); the commit of the
 * version's tag (`version_tag_absent` and the fault `source_commit_deferred` stamp the attempt with
 * their word and no nonce); the one conditional stamp (when it matches no row, a re-read names why:
 * `not_eligible`, `in_flight`, `cap_reached`, else `not_stamped`); then the signed token and the
 * dispatch (`dispatched`; `dispatch_failed` when GitHub refuses it, which drops the nonce;
 * `dispatch_unconfirmed` when the answer was lost, which keeps the attempt pending).
 *
 * A version hook (`hook:version`) that meets another version's run in flight, or the daily cap, queues
 * its version (`$.metadata_quality_queued_version`), so the catalog run takes the dataset first; the
 * answer is still the word that stopped it. Never throws for a dataset's own reasons; a database fault
 * throws.
 */
export async function dispatchMetadataQuality(
  env: Bindings,
  datasetId: string,
  version: string,
  trigger: MetadataQualityTrigger,
  options: { named?: boolean } = {},
): Promise<MetadataQualityDispatchOutcome> {
  if (!metadataQualityDispatchEnabled(env)) return "disabled";
  if (!isValidDatasetId(datasetId) || !METADATA_QUALITY_VERSION_RE.test(version)) {
    return "not_eligible";
  }
  const named = options.named === true;
  if (isReservedFixtureId(datasetId) && !named) return "fixture_band";

  const db = env.DB;
  const read = () =>
    db.prepare(METADATA_QUALITY_ELIGIBILITY_SQL).bind(datasetId, version).first<EligibilityRow>();
  const row = await read();
  if (row === null || ineligible(row)) return "not_eligible";
  const queue = async (word: "in_flight" | "cap_reached") => {
    await db.prepare(QUEUE_SQL).bind(version, datasetId).run();
    console.log(`${LOG} ${trigger} ${datasetId}@${version}: ${word}, queued for the catalog run`);
  };
  // Another version's run in flight, or the cap, stops a dispatch; a version hook's version is then
  // queued. The same rule after the first read and after a stamp that matched no row.
  const inFlight = async (r: EligibilityRow) => {
    if (r.in_flight !== 1) return false;
    if (trigger === "hook:version" && r.attempt_version !== version) await queue("in_flight");
    return true;
  };
  const capped = async (r: EligibilityRow) => {
    if (r.others_today < METADATA_QUALITY_DAILY_CAP) return false;
    if (trigger === "hook:version") await queue("cap_reached");
    return true;
  };
  if (await inFlight(row)) return "in_flight";
  if (row.backoff === 1 && !named) return "backoff";
  if (await capped(row)) return "cap_reached";

  const secret = env.PRESCREEN_CALLBACK_SECRET;
  if (!secret) return "dispatch_unconfigured";
  const pat = await dispatchToken(env);
  if (pat === null) return "dispatch_unconfigured";

  const tagged = await versionTagCommit(env, datasetId, toVersionTag(version));
  if (!tagged.ok) {
    const word = tagged.reason === "tag_absent" ? "version_tag_absent" : "source_commit_deferred";
    await db.prepare(NOTE_SQL).bind(word, datasetId).run();
    console.warn(`${LOG} ${trigger} ${datasetId}@${version}: ${word} (${tagged.reason})`);
    return word;
  }

  const nonce = freshNonce();
  const stamped = await db
    .prepare(METADATA_QUALITY_STAMP_SQL)
    .bind(
      nonce,
      version,
      tagged.commit,
      datasetId,
      queuedSatisfiedBy(row.queued_version, version),
      VALIDATOR_VERSION,
    )
    .run();
  if ((stamped.meta.changes ?? 0) !== 1) {
    // Something changed between the read and the write: read again to say what.
    const now = await read();
    if (now === null || ineligible(now)) return "not_eligible";
    if (await inFlight(now)) return "in_flight";
    if (await capped(now)) return "cap_reached";
    return "not_stamped";
  }

  try {
    const callbackToken = await signMetadataQualityCallbackToken(
      { datasetId, version, commit: tagged.commit, nonce },
      secret,
    );
    await triggerMetadataQualityRun(
      {
        datasetId,
        version,
        commit: tagged.commit,
        callbackToken,
        environment: approvalDispatchEnvironment(env),
      },
      pat,
      METADATA_QUALITY_DISPATCH_TIMEOUT_MS,
    );
  } catch (err) {
    if (err instanceof MetadataQualityDispatchRejected && err.definitelyNotSent) {
      // 401, 403 and 404 are the credential's or the central repository's, not this dataset's.
      const systemic = [401, 403, 404].includes(err.httpStatus);
      await db
        .prepare(DISPATCH_FAILED_SQL)
        .bind(systemic ? 0 : 1, datasetId, nonce)
        .run();
      console.error(
        `${LOG} ${trigger} ${datasetId}@${version}: dispatch_failed (HTTP ${err.httpStatus})`,
      );
      return "dispatch_failed";
    }
    // GitHub may have accepted it and lost only the answer: the attempt stays pending with its nonce,
    // so a run that did start can still report, and the next dispatch after the deadline replaces it.
    console.warn(
      `${LOG} ${trigger} ${datasetId}@${version}: dispatch_unconfirmed (${errorClassName(err)})`,
    );
    return "dispatch_unconfirmed";
  }
  console.log(`${LOG} ${trigger} ${datasetId}@${version}: dispatched`);
  return "dispatched";
}

/** Fire-and-forget work for the runtime: `waitUntil` when there is one, else left to run unawaited. */
type WaitUntil = ((work: Promise<unknown>) => void) | undefined;

/**
 * The version hook (`/manifest-ready`, after the version row lands). It must NEVER fail, block or delay
 * the flow that calls it: with the switch off it returns before any I/O; an id of the reserved fixture
 * band returns too (an administrator names those); the work goes to `waitUntil` and is never awaited by
 * the caller; and every failure, a synchronous one included, is caught and logged.
 */
export function scheduleMetadataQualityRun(
  env: Bindings,
  waitUntil: WaitUntil,
  datasetId: string,
  version: string,
  trigger: "hook:version",
): void {
  try {
    if (!metadataQualityDispatchEnabled(env)) return;
    if (!isValidDatasetId(datasetId) || isReservedFixtureId(datasetId)) return;
    const work = dispatchMetadataQuality(env, datasetId, version, trigger)
      .then((outcome) => {
        if (outcome !== "dispatched") {
          console.log(`${LOG} ${trigger} ${datasetId}@${version}: ${outcome}`);
        }
      })
      .catch((err) =>
        console.error(`${LOG} ${trigger} ${datasetId}@${version} failed (${errorClassName(err)})`),
      );
    waitUntil?.(work);
  } catch (err) {
    console.error(`${LOG} could not schedule ${trigger} for ${datasetId} (${errorClassName(err)})`);
  }
}

/**
 * The reader hook (`/zarr-ready`, after a conversion's state is written with its commit). A record of the
 * latest version at the current checker version that was computed without the reader's facts, for the
 * commit the conversion just read, is checked again: the same commit with the reader's index is a new
 * input, so it adds a record rather than duplicating one. The same never-fail rules as
 * {@link scheduleMetadataQualityRun}; the decision reads the database inside the deferred work.
 */
export function scheduleMetadataQualityReaderRun(
  env: Bindings,
  waitUntil: WaitUntil,
  datasetId: string,
  zarrCommit: string | null | undefined,
): void {
  try {
    if (!metadataQualityDispatchEnabled(env)) return;
    if (typeof zarrCommit !== "string" || !/^[0-9a-f]{40}$/.test(zarrCommit)) return;
    if (!isValidDatasetId(datasetId) || isReservedFixtureId(datasetId)) return;
    const work = (async () => {
      const due = await env.DB.prepare(READER_DUE_SQL)
        .bind(datasetId, METADATA_CHECKER.version)
        .first<{ version: string; source_commit: string; reader_type: string | null }>();
      if (
        due === null ||
        due.source_commit !== zarrCommit ||
        (due.reader_type !== null && due.reader_type !== "null")
      ) {
        return;
      }
      const outcome = await dispatchMetadataQuality(env, datasetId, due.version, "hook:reader");
      if (outcome !== "dispatched") {
        console.log(`${LOG} hook:reader ${datasetId}@${due.version}: ${outcome}`);
      }
    })().catch((err) =>
      console.error(`${LOG} hook:reader ${datasetId} failed (${errorClassName(err)})`),
    );
    waitUntil?.(work);
  } catch (err) {
    console.error(
      `${LOG} could not schedule hook:reader for ${datasetId} (${errorClassName(err)})`,
    );
  }
}

// --- The administrator's catalog run ------------------------------------------------------------------

export interface MetadataQualitySweepResult {
  apply: boolean;
  dispatch_enabled: boolean;
  checker_version: string;
  cap: number;
  /** Datasets that may still be dispatched today. */
  cap_left: number;
  candidates: { dataset_id: string; version: string | null }[];
  /** Applied only: what each candidate's dispatch came to. */
  results: {
    dataset_id: string;
    version: string | null;
    outcome: MetadataQualityDispatchOutcome;
  }[];
}

/**
 * One administrator call (`POST /admin/datasets/metadata-quality-sweep`): the next `limit` catalog
 * candidates, or the one dataset named by `datasetId` (its latest version; the fixture band and the
 * backoff are then allowed, a run in flight and the cap are not). A dry run answers the candidates and
 * the cap left and writes nothing; `apply` dispatches each in turn and stops at the first answer that
 * would be every later one's too (`disabled`, `dispatch_unconfigured`, `cap_reached`).
 */
export async function runMetadataQualitySweep(
  env: Bindings,
  options: { limit?: number; datasetId?: string; apply?: boolean },
): Promise<MetadataQualitySweepResult> {
  const limit = Math.min(
    METADATA_QUALITY_SLICE_MAX,
    Math.max(1, Math.trunc(options.limit ?? METADATA_QUALITY_SLICE_DEFAULT)),
  );
  const db = env.DB;
  const today = await db.prepare(METADATA_QUALITY_TODAY_SQL).first<{ n: number }>();
  let candidates: { dataset_id: string; version: string | null }[];
  if (options.datasetId !== undefined) {
    const named = await db
      .prepare(NAMED_LATEST_SQL)
      .bind(options.datasetId)
      .first<{ dataset_id: string; version: string | null }>();
    candidates = named === null ? [] : [named];
  } else {
    candidates = (
      await db
        .prepare(METADATA_QUALITY_CANDIDATES_SQL)
        .bind(METADATA_CHECKER.version, limit, VALIDATOR_VERSION)
        .all<{ dataset_id: string; version: string | null }>()
    ).results;
  }
  const result: MetadataQualitySweepResult = {
    apply: options.apply === true,
    dispatch_enabled: metadataQualityDispatchEnabled(env),
    checker_version: METADATA_CHECKER.version,
    cap: METADATA_QUALITY_DAILY_CAP,
    cap_left: Math.max(0, METADATA_QUALITY_DAILY_CAP - (today?.n ?? 0)),
    candidates,
    results: [],
  };
  if (!result.apply) return result;
  for (const c of candidates) {
    const outcome =
      c.version === null
        ? "not_eligible"
        : await dispatchMetadataQuality(
            env,
            c.dataset_id,
            c.version,
            options.datasetId !== undefined ? "admin" : "catalog",
            { named: options.datasetId !== undefined },
          );
    result.results.push({ dataset_id: c.dataset_id, version: c.version, outcome });
    if (
      outcome === "disabled" ||
      outcome === "dispatch_unconfigured" ||
      outcome === "cap_reached"
    ) {
      break;
    }
  }
  return result;
}

// --- The callbacks' reads and writes --------------------------------------------------------------------

/** A dataset's live attempt: what its token was signed over, and whether it was claimed. */
export interface MetadataQualityAttempt {
  nonce: string;
  version: string;
  commit: string;
  claimed: boolean;
  /** Claimed longer ago than {@link METADATA_QUALITY_RESULT_DEADLINE_MINUTES}. */
  late: boolean;
  /** The version a version hook queued, if any (see `METADATA_QUALITY_QUEUED_VERSION_PATH`). */
  queuedVersion: string | null;
  zarrSourceCommit: string | null;
}

/** The live attempt (a nonce on record), or null. A database fault throws. */
export async function pendingMetadataQualityAttempt(
  db: D1Database,
  datasetId: string,
): Promise<MetadataQualityAttempt | null> {
  const row = await db.prepare(METADATA_QUALITY_ATTEMPT_SQL).bind(datasetId).first<{
    nonce: unknown;
    version: unknown;
    attempt_commit: unknown;
    claimed_at: unknown;
    late: number;
    queued_version: unknown;
    zarr_source_commit: string | null;
  }>();
  if (
    row === null ||
    typeof row.nonce !== "string" ||
    typeof row.version !== "string" ||
    typeof row.attempt_commit !== "string"
  ) {
    return null;
  }
  return {
    nonce: row.nonce,
    version: row.version,
    commit: row.attempt_commit,
    claimed: row.claimed_at !== null && row.claimed_at !== undefined,
    late: row.late === 1,
    queuedVersion: typeof row.queued_version === "string" ? row.queued_version : null,
    zarrSourceCommit: row.zarr_source_commit,
  };
}

/** Take the claim of an attempt: `claimed`, `already_claimed`, or `expired` (past the deadline). */
export async function claimMetadataQualityRun(
  db: D1Database,
  datasetId: string,
  nonce: string,
): Promise<"claimed" | "already_claimed" | "expired"> {
  const res = await db.prepare(CLAIM_SQL).bind(datasetId, nonce).run();
  if ((res.meta.changes ?? 0) === 1) return "claimed";
  const attempt = await pendingMetadataQualityAttempt(db, datasetId);
  return attempt?.claimed ? "already_claimed" : "expired";
}

/**
 * The close of an attempt whose record was stored (or was a duplicate), for the store's batch: a queued
 * version the record's version is at or above is cleared with it.
 */
export function closeStoredStatement(
  db: D1Database,
  datasetId: string,
  attempt: Pick<MetadataQualityAttempt, "nonce" | "version" | "queuedVersion">,
): D1PreparedStatement {
  return db
    .prepare(CLOSE_STORED_SQL)
    .bind(datasetId, attempt.nonce, queuedSatisfiedBy(attempt.queuedVersion, attempt.version));
}

/** Close an attempt that stored nothing, with its word; the failure is counted. */
export async function closeFailedAttempt(
  db: D1Database,
  datasetId: string,
  nonce: string,
  word: string,
): Promise<void> {
  await db.prepare(CLOSE_FAILED_SQL).bind(word, datasetId, nonce).run();
}
