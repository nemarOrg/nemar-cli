/**
 * The derivative store (portable compute, card V1b; ADR 0123 as amended 2026-11-16; plan D14): a finished
 * pipeline job's product becomes a keyed, retained derivative in a private bucket of its own.
 *
 *   `syncDerivatives`        one bounded pass: free what is due, key the stamps that have no derivative, copy,
 *                            and resolve the decided runs' `stored` checkpoint (`resolveDecidedStored`)
 *   `runComputeDerivativesCron`  the daily call: production only, one `syncDerivatives`
 *   `runComputeDerivativesStoreCron`  the storing pass: production only, in an invocation of its own every minute
 *                            (`DERIVATIVE_STORE_CRON`): the stamp sync, then a keying-and-copy pass
 *   `promoteDerivative`      `canary` to `catalog` (an administrator), `catalog` to `published` (the owner only),
 *                            and every ancestor its `parent_key` chain names to at least that class
 *   `listDerivatives`, `getDerivativeView`   what an administrator reads
 *
 * THE RULES, each one deliberate:
 *  - DARK UNTIL BOUND. With the derivatives binding or its bucket name absent (or the results or records
 *    binding, or the S3 signer, which a copy needs) every entry point answers `derivatives_unavailable` and
 *    writes nothing. No compute switch is read and none is added: the binding is the switch, and the owner
 *    adds it in a reviewed change.
 *  - THE KEY IS THE CONTRACT'S. `derivativeKey` of `shared/contract/derivatives.ts`, from the stamp's own
 *    columns; the input digest of a Zarr input is RECOMPUTED here with `inputDigestV2`, or `inputDigestV3` for
 *    a record that states that scheme (ADR 0123, amendment 2026-12-04), and never the version 1 `inputDigest`,
 *    so nothing is ever keyed under version 1. A version 3 run that left stores unread is keyed, and its row
 *    and description say how many (`unread_stores`, `Partial`): it is a partial derivative. A first derivative stands: a second
 *    job with the same key adds nothing (`ON CONFLICT(key) DO NOTHING`), while that derivative is copying, stored,
 *    `catalog` or `published`. A key whose `canary` row FAILED or EXPIRED is not held for ever (card C2b, ADR 0148
 *    decision 10): a later stamp of it starts the same row again (`RESTORE_KEY_SQL`) once every object of the
 *    old life is deleted, and the stamp that held it before is remembered as a duplicate held by the new one.
 *  - A STAMP IS KEYED ONLY WHEN EVERY CHECK OF THE ADR HOLDS (`keyStamp`, in the ADR's order). One that fails
 *    a check writes no derivative, is counted under its word and is remembered in `compute_derivative_skips`
 *    so it is not read again; one whose records could not be read is left to the next call. A throw from the
 *    shared contract module ends that one stamp as unkeyable and never the sync.
 *  - IMMUTABLE, AND NEVER DELETED BY CODE WHEN PUBLISHED. Objects are copied once under `d/<key>/`, each
 *    checked against its source by size and etag. Only a `canary` or `catalog` row that is due, or whose
 *    dataset was deleted, is expired: its row is marked `expired` first (one guarded statement that never
 *    selects a `published` row), then its objects are deleted in bounded batches, and the row stays. No
 *    code lowers a class, deletes a row or writes a DOI.
 *  - BOUNDED. A call copies at most `maxObjects` objects (each copy is four subrequests: the source's head,
 *    the copy, the target's head and the count in D1), deletes at most `maxDeletes` keys (a budget of its own,
 *    so a large expiry cannot starve copying, and one R2 delete call takes up to 1,000 keys), and examines at
 *    most `DERIVATIVE_STAMPS_PER_CALL` stamps, because an invocation has a fixed subrequest allowance and the
 *    daily tick shares it. The storing pass (`runComputeDerivativesStoreCron`, every minute) has an invocation
 *    of its own and a counted worst case (at most `DERIVATIVE_STORE_SUBREQUEST_CEILING` subrequests and
 *    `DERIVATIVE_STORE_D1_CEILING` D1 statements, counted beside the bounds), so a large product is stored in
 *    hours.
 *    The progress is in D1: `copied` is the copy cursor of a row, a decided stamp leaves the candidate set,
 *    and the rows are finished oldest first, a row of a current recipe version before any other and a refused
 *    row last (`COPYING_ROWS_SQL`).
 *  - A REFUSED COPY IS THE ENDPOINT'S OR THE OBJECT'S (ADR 0148 decision 9, amended 2026-12-05). A refusal
 *    that may be the endpoint's or the key pair's (no HTTP status, 401, 403, 408, 429, 500 and above, a target
 *    the binding cannot see, a throw) stops the pass, counts no turn and never fails a row; the row says since
 *    when and by what (`retry_since`, `retry_cause`). Any other status is the object's own: it counts a turn,
 *    and the row ends `copy_failed` only after `DERIVATIVE_MAX_ATTEMPTS` turns over `DERIVATIVE_RETRY_HOURS`
 *    hours with another row stored since. A failed row's objects stand `DERIVATIVE_FAILED_HOLD_DAYS` day.
 *  - A BRIEFLY UNAVAILABLE D1 IS A RETRY-LATER. A throw that `classifyD1Error` names (an export, a reset, an
 *    overload) stops the pass where it is and is counted `later`: no failed turn is counted against a row, no
 *    further stamp or row is started, and one warning line says where (`d1_unavailable`).
 *  - ISOLATION. The bucket is reached by this binding and by a server-side copy only; no address is ever
 *    signed for it. `description` (`derivative.json`) is read back by an administrator through the admin
 *    route, and ONE route returns an object's bytes: the public quality route (`routes/quality.ts`, ADR
 *    0137 decision 7), which serves only a file a validated view of a current public derivative declares,
 *    after the dataset's gate and a fresh digest check.
 *  - NOTHING HERE TOUCHES A DOI, GITHUB OR MAIL. A log line carries ids and fixed words, never a path.
 */

import {
  COMPUTE_RECIPES,
  INPUT_DIGEST_SCHEME_V3,
  RECIPE_PRODUCT_OUTPUT_PREFIX,
  RECIPE_SERVING_INDEX_COMMIT_FLAG,
  RECIPE_SERVING_INDEX_DELTA_PATH_FLAG,
  RECIPE_SERVING_INDEX_FLAG,
  RECIPE_SOURCE_COMMIT_FLAG,
  type RecipeInput,
  findRecipe,
  inputBlockWithStores,
  recipeCheckpointMap,
  recipeImageDigestArg,
  recipeKeysServingIndex,
  recipeQualityPlugins,
  recipeRequiredOutputs,
  statesDigestScheme,
  zarrInputV3Refusal,
} from "../../../shared/compute-recipes.js";
import {
  SERVING_INDEX_CONTAINER_PATH,
  resultsLauncherKey,
  resultsOutputKey,
} from "../../../shared/contract/compute-launch.js";
import { LAUNCHER_FILES, ResultManifestSchema } from "../../../shared/contract/compute.js";
import {
  CANARY_DAYS,
  DerivativeContractError,
  type DerivativeKeyFields,
  type RetentionClass,
  SERVING_INDEX_NONE,
  SERVING_PROFILE_SENTENCE,
  SUPERSEDED_GRACE_DAYS,
  type StoreRowV2,
  type StoreUnreadRow,
  derivativeKey,
  derivativeKeyText,
  inputDigestV2,
  inputDigestV3,
  validateDerivativeKeyFields,
} from "../../../shared/contract/derivatives.js";
import { AUDIT_IF_PREVIOUS_CHANGED_SQL, auditLogParams } from "../db/audit-log.js";
import { type D1Cause, classifyD1Error } from "../lib/d1-guard.js";
import type { Bindings } from "../types/bindings.js";
import { VERSION_DOI_SQL } from "./anonymity.js";
import {
  DERIVATIVE_OBJECT_PREFIX,
  RECORD_READ_MAX_BYTES,
  TABLE_READ_MAX_BYTES,
} from "./compute-derivative-constants.js";
import { readInputStores } from "./compute-input-stores.js";
import {
  PIPELINE_ELIGIBLE_SQL,
  type PipelineEnv,
  VERSION_TAG_SQL,
  pipelineEligibleSql,
} from "./compute-pipeline-eligibility.js";
import { RECONCILE_RUNS_PER_CALL, resolveDecidedStored } from "./compute-pipeline-progress.js";
import { syncPipelineStamps } from "./compute-pipeline.js";
import { OUTPUTS_BODY_CEILING_BYTES } from "./compute-records.js";
import {
  type ComputeS3,
  ComputeS3Error,
  computeS3,
  copyObject,
  objectKeyProblem,
} from "./compute-s3.js";
import { readDoc, readRecordedSpec } from "./compute-verify.js";
import { BEAT_SKIPPED } from "./heartbeat.js";
import { isExactProduction } from "./repull-switches.js";

// --- Words and bounds ---------------------------------------------------------------------------------------

/** What a call copies at most when it is not told: each object is one unit. */
export const DERIVATIVE_DEFAULT_MAX_OBJECTS = 100;

/**
 * The most an administrator may ask one call to copy. A copy makes four subrequests (the source's head, the
 * copy, the target's head and the advance of its count in D1) and a Worker invocation makes at most 10,000
 * subrequests (SUBREQUESTS_PER_INVOCATION in lib/invocation-budget.ts), so 150 copies are 600 and leave room
 * for the keying reads and the deletes; the cap was set against a figure a tenth of that, so it is
 * conservative. The 150 counts in D1 are 150 of the 1,000 D1 queries (D1_QUERIES_PER_INVOCATION).
 */
export const DERIVATIVE_MAX_OBJECTS = 150;

/** The keys one call deletes at most (one R2 delete call takes up to 1,000), whatever `maxObjects` is. */
export const DERIVATIVE_DELETE_KEYS_PER_CALL = 1000;

/**
 * The turns in a row an object's own refusal may cost a copying row before it can end `failed` with
 * `copy_failed`. The count alone never fails a row: a turn is a minute on the storing pass, so the row must
 * also have been refused for `DERIVATIVE_RETRY_HOURS` hours while another row was stored (`FAIL_COPY_SQL`).
 */
export const DERIVATIVE_MAX_ATTEMPTS = 5;

/** How long, in hours, a row must have been refused before `copy_failed` can end it. */
export const DERIVATIVE_RETRY_HOURS = 24;

/**
 * How long, in days, a failed row's objects stand before the daily pass deletes them (`CLEAN_ROWS_SQL`), so a
 * row that was failed wrongly can be recovered inside the hold.
 */
export const DERIVATIVE_FAILED_HOLD_DAYS = 1;

/** The succeeded stamps one call examines at most (about seven reads each, at the worst). */
export const DERIVATIVE_STAMPS_PER_CALL = 20;

/** The cron expression of the storing pass's own invocation: every minute, in production's triggers only. */
export const DERIVATIVE_STORE_CRON = "* * * * *";

/**
 * THE STORING PASS'S BOUNDS (ADR 0148 decision 9, as amended), counted against the allowances of the invocation
 * it has to itself.
 *
 * The allowances. Cloudflare's limits page gives Workers Paid 10,000 subrequests an invocation by default
 * (configurable, up to ten million; Free has 50), and every call to D1, R2 or a fetch counts; D1 takes 1,000
 * queries an invocation on Workers Paid, a batch counting as one. Of time, the same page says that scheduled
 * Workers have a maximum wall time of 15 minutes an invocation, and that a Cron Trigger with an interval under
 * one hour has at most 5 minutes of CPU time, 30 seconds by default (15 minutes of CPU time are for intervals
 * of an hour or more). This Worker sets no `[limits]`, so the defaults apply: 30 seconds of CPU. The pass relies
 * on neither time figure but on its own deadlines: no copy is started after `DERIVATIVE_STORE_OBJECT_DEADLINE_MS`
 * (50 seconds) and a copy is given up after 30, so a pass ends within about 80 seconds of its start, and it
 * spends that time waiting on D1 and R2, which is not CPU time. A pass that outlasts its minute overlaps the
 * next one safely (`ADVANCE_COPIED_SQL`). The pass's branch of `scheduled()` returns before every other job,
 * so it shares none of the allowances.
 *
 * Why it left the 30-minute tick. That tick's jobs share one invocation, and their stated D1 bounds already sum
 * past 1,000 (`lib/invocation-budget.ts`), so the pass could not be raised there: at 50 objects a tick a
 * product of several thousand files took days.
 *
 * What ends a pass. A copy took 0.63 seconds on production on 2026-12-05 (150 objects in 94 seconds), so the
 * object deadline (`DERIVATIVE_STORE_OBJECT_DEADLINE_MS`), not the object cap, ends a pass that has a backlog:
 * 75 to 79 objects, about 4,500 to 4,700 an hour. The cap is the bound the worst case is counted from. Rows are
 * worked on one after another and a row's objects one after another: `copied` is a cursor.
 *
 * The counts. `derivativeStoreWorstCase()` (subrequests) and `derivativeStoreWorstCaseD1()` (D1 statements, a
 * batch at its length, as the D1 guard and the heartbeat ledger count) are held by tests at or under the two
 * ceilings below and checked against measured passes. The D1 ceiling plus the ledger's own four statements is
 * under the 800 at which the ledger's daily check reports a tick (`D1_TICK_STATEMENT_THRESHOLD`). If a count
 * does not fit, a bound is lowered; a ceiling is never raised.
 */
export const DERIVATIVE_STORE_MAX_OBJECTS = 150;

/** The open stamps the storing pass asks the stamp sync to bring up to date at most. */
export const DERIVATIVE_STORE_SYNC_STAMPS = 10;

/** The stamps the storing pass examines for keying at most. */
export const DERIVATIVE_STORE_STAMPS = 10;

/** The copying rows the storing pass works on at most. */
export const DERIVATIVE_STORE_ROWS = 20;

/** No stamp is examined for keying later than this after the storing pass began. */
export const DERIVATIVE_STORE_STAMP_DEADLINE_MS = 20_000;

/** No object is copied (and no further row is started) later than this after the storing pass began. */
export const DERIVATIVE_STORE_OBJECT_DEADLINE_MS = 50_000;

/** What the storing pass may spend at most, in subrequests (`derivativeStoreWorstCase`). */
export const DERIVATIVE_STORE_SUBREQUEST_CEILING = 1500;

/** What the storing pass may spend at most, in D1 statements (`derivativeStoreWorstCaseD1`). */
export const DERIVATIVE_STORE_D1_CEILING = 650;

/** A pending row older than this, in minutes, is said at warning level by every storing pass (`store_backlog`). */
export const DERIVATIVE_BACKLOG_WARN_MINUTES = 360;

/** The bounds a storing pass is counted from. */
export interface DerivativeStoreBounds {
  /** Open stamps handed to the stamp sync. */
  syncStamps: number;
  /** Stamps examined for keying. */
  stamps: number;
  /** Copying rows worked on. */
  rows: number;
  /** Objects copied. */
  objects: number;
}

const STORE_BOUNDS: DerivativeStoreBounds = Object.freeze({
  syncStamps: DERIVATIVE_STORE_SYNC_STAMPS,
  stamps: DERIVATIVE_STORE_STAMPS,
  rows: DERIVATIVE_STORE_ROWS,
  objects: DERIVATIVE_STORE_MAX_OBJECTS,
});

/** The longest checkpoint list the registry holds, current and retired versions: a reconciled run's batch grows with it. */
function longestCheckpointList(): number {
  let longest = 0;
  for (const recipe of COMPUTE_RECIPES) {
    longest = Math.max(longest, recipe.checkpoints.length);
    for (const retired of recipe.retired ?? []) {
      longest = Math.max(longest, retired.checkpoints.length);
    }
  }
  return longest;
}

/**
 * The subrequests of one storing pass at its worst, from its bounds. Each D1 statement or batch, R2 call and
 * server-side copy is one.
 *
 * The stamp sync (`syncPipelineStamps`), which reconciles `RECONCILE_RUNS_PER_CALL` ended runs and as many
 * pending `stored` rows whatever limit it is handed:
 *   its scan, 1;
 *   an open stamp at the dearest, 13: its touch, the account, the job by its key and the link (4), the job's end
 *     (1), the table's and the record's heads and the record (3), the per-store file (2), the hold of a claimed
 *     tuple (1), the move to `succeeded` and, refused by an index, the end as `failed` (2);
 *   the scan of ended runs, 1, and a run, 8: the table (2), its live rows (1), the record (2), the quality
 *     summary (2) and one batch;
 *   the scan of pending `stored` rows, 1, and a row, 2: its counts and one batch.
 * The store's own pass (`syncDerivatives`):
 *   the candidate scan, the copying-row scan and the stored-checkpoint scan, 1 each;
 *   a stamp, 13: its specification (1), recordings table (2), record (2), per-store file (2) and manifest (2)
 *     read, then the insert and the read of the row that holds its key, and at the dearest (no holder) the
 *     dataset read and the skip;
 *   a copying row, 11: its turn and its manifest (3), and its end at the dearest, the description (the record
 *     2, the version 1, the put 1), the store 1, a late object dropped (2) and, when that throws, the
 *     refusal's note (a failure is 1, its statement: the pass deletes nothing; an object's own refusal is 2);
 *   an object, 4: the source's head, the copy, the target's head and the count;
 *   a run's stored checkpoint resolved, up to the stamps and rows of the pass, 2 each.
 * And the read of the backlog, 1.
 */
export function derivativeStoreWorstCase(bounds: DerivativeStoreBounds = STORE_BOUNDS): number {
  const stampSync =
    1 + 13 * bounds.syncStamps + 1 + 8 * RECONCILE_RUNS_PER_CALL + 1 + 2 * RECONCILE_RUNS_PER_CALL;
  const store =
    3 +
    13 * bounds.stamps +
    11 * bounds.rows +
    4 * bounds.objects +
    2 * (bounds.stamps + bounds.rows);
  return stampSync + store + 1;
}

/**
 * The D1 statements of one storing pass at its worst, counted as the D1 guard counts them, a batch at its
 * length: the count the heartbeat ledger records, and so a bound on Cloudflare's queries too (a batch is one
 * query there).
 *
 * The stamp sync: its scan (1); an open stamp, 8 (the touch, the account, the job by its key, the link, the
 * job's end, the hold, the move and the end); the scan of ended runs (1) and a run, its live rows (1) and a
 * batch of the gate, a row for each checkpoint of the longest list the registry holds, the `stored` row and the
 * quality summary; the scan of pending `stored` rows (1) and a row, its counts and a batch of two (3).
 * The store's own pass: the three scans; a stamp, 5 (the insert, the holder read, and the restore's batch of
 * three, which is longer than the dataset read and the skip); a copying row, 5 (its turn, the version read, the
 * store, the late-object read and a refusal's note); an object's count (1); a stored checkpoint resolved,
 * its counts and a batch of two (3). And the read of the backlog, 1.
 */
export function derivativeStoreWorstCaseD1(bounds: DerivativeStoreBounds = STORE_BOUNDS): number {
  const reconciledRun = 1 + (1 + longestCheckpointList() + 1 + 1);
  const stampSync =
    1 +
    8 * bounds.syncStamps +
    1 +
    reconciledRun * RECONCILE_RUNS_PER_CALL +
    1 +
    3 * RECONCILE_RUNS_PER_CALL;
  const store =
    3 + 5 * bounds.stamps + 5 * bounds.rows + bounds.objects + 3 * (bounds.stamps + bounds.rows);
  return stampSync + store + 1;
}

/** The copying rows one call works on at most (the storing pass's bound; every other call asks for fewer). */
export const DERIVATIVE_COPY_ROWS_PER_CALL = DERIVATIVE_STORE_ROWS;

/** The failed or expired rows one call cleans at most. */
export const DERIVATIVE_ROWS_PER_CLEANUP = 10;

/** The description a stored derivative carries, beside its files. */
export const DERIVATIVE_DESCRIPTION_FILE = "derivative.json";

/** The first field of the description, so a reader knows which definition it is. */
export const DERIVATIVE_DESCRIPTION_FORMAT = "nemar.derivative.v1";

/** The audit actions of this store: shape and counts only, never a path. */
export const DERIVATIVE_PROMOTE_AUDIT_ACTION = "compute.derivative.promoted";
export const DERIVATIVE_SYNC_AUDIT_ACTION = "compute.derivatives.sync";

// Declared in the leaf module the progress and quality modules read them from (no import cycle), and
// re-exported here for the callers that always took them from the store.
export { DERIVATIVE_OBJECT_PREFIX, RECORD_READ_MAX_BYTES, TABLE_READ_MAX_BYTES };

/** The most JSON the record's `process` block may be for the description to carry it. */
const PROCESS_BLOCK_MAX_BYTES = 16 * 1024;

/**
 * The failure codes of a recording that a rerun under the same key could differ on (ADR 0123 decision 7): a
 * memory kill, a fault of the recipe's own, the disk, the time budget, and (amendment 2026-12-04) a Zarr read
 * whose retries ran out on the network, a 5xx or a 429 (`read_unavailable`; a permanent read failure is
 * `read_failed`). A deterministic failure (`load_failed`, `ica_degenerate`, `read_failed`, `too_large`, whose
 * limits are fixed by the recipe and not by the memory the job was granted) is keyed.
 */
export const TRANSIENT_RECORDING_CODES: readonly string[] = Object.freeze([
  "out_of_memory",
  "internal_error",
  "disk_error",
  "time_budget",
  "read_unavailable",
]);

/**
 * Why a stamp is not keyed, one fixed word each. The first group is the ADR's (decision 7, as card V1b item 9
 * orders it); the second is what this store itself cannot read or write. `field` of a refusal is logged
 * beside the word, never in it.
 */
export const UNKEYABLE_WORDS = [
  "no_input_digest",
  "spec_unreadable",
  "recording_subset",
  "table_unreadable",
  "transient_failure",
  "record_unreadable",
  "stores_unread",
  "no_stores_content",
  "stores_differ",
  "undigestable",
  "digest_mismatch",
  "key_invalid",
  "manifest_unreadable",
  "derivative_name_taken",
  "recipe_unknown",
  "dataset_gone",
  "serving_index_unattested",
  "digest_scheme_unknown",
  "unread_rows_differ",
  "stores_file_unreadable",
  "stores_file_mismatch",
] as const;

export type UnkeyableWord = (typeof UNKEYABLE_WORDS)[number];

/** What a stamp is remembered as in the skip log: an unkeyable word, or a second stamp of one key. */
export type SkipWord = UnkeyableWord | "duplicate_key";

/** The words a derivative row says it failed with. */
export const DERIVATIVE_FAILURE_WORDS = ["copy_mismatch", "source_missing", "copy_failed"] as const;

export type DerivativeFailure = (typeof DERIVATIVE_FAILURE_WORDS)[number];

export type DerivativeState = "copying" | "stored" | "failed" | "expired";

export interface DerivativeRow {
  key: string;
  dataset_id: string;
  version: string;
  recipe: string;
  recipe_version: string;
  engine: string;
  input: RecipeInput;
  profile: "serving" | "archive";
  input_digest: string;
  /**
   * The ninth field of a version 2 key (ADR 0140): `none` or `sha256:<64 hex>` for a recipe that keys the
   * serving index on the archive input, null for every other row (whose key is version 1).
   */
  serving_index: string | null;
  /**
   * The plugins the row's recipe version runs at its `quality` checkpoint, as a JSON array, recorded when
   * the row is made; null for a row made before the column existed (the quality route serves none of it).
   */
  quality_plugins: string | null;
  image_digest: string;
  job_id: string;
  stamp_id: number;
  state: DerivativeState;
  retention: RetentionClass;
  failure: string | null;
  copied: number;
  object_count: number;
  bytes: number;
  attempts: number;
  last_attempt_at: string | null;
  /**
   * When the current run of refused copies began (migration 0187); null for a row that is not being refused. A
   * copied object and a restored key set it back to null.
   */
  retry_since: string | null;
  /** The fixed word of the last refusal (`RetryCause`); null with `retry_since`. */
  retry_cause: string | null;
  ended_at: string | null;
  created_at: string;
  stored_at: string | null;
  superseded_at: string | null;
  expires_at: string | null;
  doi: string | null;
  /**
   * The key of the derivative this one's run started from (ADR 0148 decision 5, migration 0171), from its
   * stamp; null for a run that started from no parent.
   */
  parent_key: string | null;
  /**
   * How many stores in scope its run did not read (ADR 0123, amendment 2026-12-04, migration 0185): at least 1
   * for a partial derivative, keyed by a version 3 input digest with unread rows; null for every other row.
   */
  unread_stores: number | null;
}

export const DERIVATIVE_COLUMNS = `key, dataset_id, version, recipe, recipe_version, engine, input, profile,
  input_digest, serving_index, quality_plugins, image_digest, job_id, stamp_id, state, retention, failure, copied, object_count, bytes,
  attempts, last_attempt_at, retry_since, retry_cause, ended_at, created_at, stored_at, superseded_at, expires_at, doi,
  parent_key, unread_stores`;

// --- Availability -------------------------------------------------------------------------------------------

const present = (value: string | undefined): value is string =>
  typeof value === "string" && value.trim() !== "";

/**
 * Whether the derivatives bucket is bound and named: what every read entry point needs. The name must not be
 * the records or the results bucket's own (the signer refuses it too): those are presignable, and the results
 * bucket expires its objects.
 */
export function derivativesBound(env: Bindings): boolean {
  const name = env.COMPUTE_DERIVATIVES_BUCKET_NAME;
  return (
    Boolean(env.COMPUTE_DERIVATIVES) &&
    present(name) &&
    name.trim() !== env.COMPUTE_RECORDS_BUCKET_NAME?.trim() &&
    name.trim() !== env.COMPUTE_RESULTS_BUCKET_NAME?.trim()
  );
}

/** What a sync reaches: the three buckets by binding and the signer for the server-side copy. */
interface Stores {
  results: R2Bucket;
  records: R2Bucket;
  derivatives: R2Bucket;
  s3: ComputeS3;
}

/** The stores a sync needs, or null when any is missing (the store is then dark and writes nothing). */
function storesOf(env: Bindings): Stores | null {
  const s3 = computeS3(env);
  if (
    !derivativesBound(env) ||
    !env.COMPUTE_DERIVATIVES ||
    !env.COMPUTE_RESULTS ||
    !env.COMPUTE_RECORDS ||
    !s3 ||
    s3.derivatives === null
  ) {
    return null;
  }
  return {
    results: env.COMPUTE_RESULTS,
    records: env.COMPUTE_RECORDS,
    derivatives: env.COMPUTE_DERIVATIVES,
    s3,
  };
}

// --- The product ----------------------------------------------------------------------------------------------

/** One file of a job's product: where it is in the results bucket, and where it goes under the key. */
export interface ProductFile {
  /** The manifest's path, `product/<relative path>`. */
  source: string;
  /** The path under `d/<key>/`. */
  path: string;
  size: number;
  sha256: string;
}

type ProductRead = { kind: "ok"; files: ProductFile[] } | { kind: "absent" } | { kind: "invalid" };

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The files of a job's product, from the launcher's manifest in the results bucket, sorted by path (the
 * order `copied` counts in). The product is what the manifest lists under `product/`; the manifest names
 * every output of the job and its own job id, which must be this job's. A throw of the bucket is the
 * caller's (a transient fault).
 */
export async function readProductFiles(results: R2Bucket, jobId: string): Promise<ProductRead> {
  const doc = await readDoc(
    results,
    resultsLauncherKey(jobId, LAUNCHER_FILES.manifest),
    ResultManifestSchema,
    OUTPUTS_BODY_CEILING_BYTES,
  );
  if (doc.kind !== "ok") return { kind: doc.kind };
  if (doc.value.job_id !== jobId) return { kind: "invalid" };
  const files: ProductFile[] = [];
  const seen = new Set<string>();
  for (const f of doc.value.files) {
    if (!f.path.startsWith(RECIPE_PRODUCT_OUTPUT_PREFIX)) continue;
    const path = f.path.slice(RECIPE_PRODUCT_OUTPUT_PREFIX.length);
    if (path.length === 0 || seen.has(path)) return { kind: "invalid" };
    seen.add(path);
    files.push({ source: f.path, path, size: f.size, sha256: f.sha256 });
  }
  if (files.length === 0) return { kind: "invalid" };
  files.sort((a, b) => compareCodeUnits(a.path, b.path));
  return { kind: "ok", files };
}

const objectKeyOf = (key: string, path: string): string =>
  `${DERIVATIVE_OBJECT_PREFIX}${key}/${path}`;

const prefixOf = (key: string): string => `${DERIVATIVE_OBJECT_PREFIX}${key}/`;

// --- Keying ----------------------------------------------------------------------------------------------------

/** A succeeded stamp that has a finished job and no derivative, as the scan reads it. */
interface CandidateStamp {
  id: number;
  dataset_id: string;
  version: string;
  recipe: string;
  recipe_version: string;
  engine: string;
  input: RecipeInput;
  job_id: string;
  input_digest: string | null;
  spec_digest: string;
  /** The parent's key the stamp records (migration 0171), null for a run with no parent. */
  parent_key: string | null;
}

type Keying =
  | {
      kind: "keyed";
      fields: DerivativeKeyFields;
      key: string;
      imageDigest: string;
      objectCount: number;
      bytes: number;
      /** The stores a version 3 run left unread, when there are any: a partial derivative. Null otherwise. */
      unreadStores: number | null;
    }
  | { kind: "unkeyable"; word: UnkeyableWord; field?: string }
  | { kind: "later" };

const unkeyable = (word: UnkeyableWord, field?: string): Keying =>
  field === undefined ? { kind: "unkeyable", word } : { kind: "unkeyable", word, field };

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Accept any parsed JSON value: the checks below read only what they name. */
const anyJson = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
};

/** The text of a bucket object, at most `maxBytes`: absent, too large, or the text. A bucket throw is the caller's. */
async function readText(
  bucket: R2Bucket,
  key: string,
  maxBytes: number,
): Promise<{ kind: "ok"; text: string } | { kind: "absent" } | { kind: "invalid" }> {
  const head = await bucket.head(key);
  if (!head) return { kind: "absent" };
  if (head.size > maxBytes) return { kind: "invalid" };
  const object = await bucket.get(key);
  if (!object) return { kind: "absent" };
  return { kind: "ok", text: await object.text() };
}

/** Whether the recordings table has a row with a code a rerun could differ on; null when it cannot be read. */
function tableHasTransientCode(text: string): boolean | null {
  const lines = text.split("\n");
  const header = (lines[0] ?? "").replace(/\r$/, "").split("\t");
  const at = header.indexOf("code");
  if (at < 0) return null;
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/\r$/, "");
    if (line === "") continue;
    const code = line.split("\t")[at];
    if (code !== undefined && TRANSIENT_RECORDING_CODES.includes(code)) return true;
  }
  return false;
}

/** Every value a specification's arguments hand with `flag` (the flag and its value, or `flag=value`). */
function flagValues(args: readonly string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === flag) out.push(args[i + 1] ?? "");
    else if (a.startsWith(`${flag}=`)) out.push(a.slice(flag.length + 1));
  }
  return out;
}

/** Every value a specification's arguments hand as `--source-commit`. */
const handedSourceCommits = (args: readonly string[]): string[] =>
  flagValues(args, RECIPE_SOURCE_COMMIT_FLAG);

/**
 * Decide one stamp, in the order of ADR 0123 decision 7 and card V1b item 9, the first check that fails
 * deciding the word: the stamp states a digest; the spec names no `--recording`; a BIDS stamp's digest is the
 * commit the spec hands as `--source-commit`, when it hands one; no row of the recordings
 * table has a transient code; for a Zarr input the record's `stores_unread` is an empty list, its
 * `stores_content` a non-empty list, the paths of its rows exactly its `stores` (each once), and the
 * RECOMPUTED `inputDigestV2` of those rows equals the record's `input_digest` and the stamp's, or, for a record
 * that states `input_digest_scheme` (version 3), `zarrInputV3Refusal` holds, no unread row has a transient
 * code, and the RECOMPUTED `inputDigestV3` of the read and unread rows equals both; last, the eight
 * key fields are accepted by the contract's validator. Every function of the shared contract module may throw
 * `DerivativeContractError`, and here that is one stamp's `undigestable` or `key_invalid`, never the sync's.
 * A bucket that throws is `later`: nothing is decided from what could not be read.
 */
export async function keyStamp(stores: Stores, stamp: CandidateStamp): Promise<Keying> {
  if (stamp.input_digest === null) return unkeyable("no_input_digest");
  const recipe = findRecipe(stamp.recipe);
  if (recipe === null) return unkeyable("recipe_unknown");
  try {
    // 1. The spec: a subset run would take its full run's key, and the record cannot say it was one.
    const spec = await readRecordedSpec(stores.records, {
      id: stamp.job_id,
      spec_digest: stamp.spec_digest,
    });
    if (spec === null) return unkeyable("spec_unreadable");
    const argv = [...(spec.command ?? []), ...spec.args];
    if (argv.some((a) => a === "--recording" || a.startsWith("--recording="))) {
      return unkeyable("recording_subset");
    }
    const imageDigest = recipeImageDigestArg(spec.args);
    if (imageDigest === null) return unkeyable("spec_unreadable");
    // A recipe that keys the serving index on this input (ADR 0140, ADR 0141): the value is what the
    // dispatcher RECORDED in the specification, never what the record claims. A staged index is keyed by its
    // digest, and the arguments must hand the run that copy (the flag once, at the path the launcher places
    // it); a run with none staged is keyed `none`, and must name no index. Anything else names an index the
    // platform cannot attest (`serving_index_unattested`): it is not keyed, rather than keyed as if it had
    // none and colliding with one that had.
    let servingIndex: string | undefined;
    if (recipeKeysServingIndex(recipe, stamp.input)) {
      const flagged = argv.filter(
        (a) => a === RECIPE_SERVING_INDEX_FLAG || a.startsWith(`${RECIPE_SERVING_INDEX_FLAG}=`),
      ).length;
      const staged = spec.serving_index;
      if (staged !== undefined && "sha256" in staged) {
        const at = spec.args.indexOf(RECIPE_SERVING_INDEX_FLAG);
        if (flagged !== 1 || at < 0 || spec.args[at + 1] !== SERVING_INDEX_CONTAINER_PATH) {
          return unkeyable("serving_index_unattested");
        }
        // An index admitted ahead of its tag (ADR 0144) is handed with the TAG's commit, the one its admission
        // was compared with, and attested with the index's own commit and the recorded number of changed paths;
        // the index's commit is provenance and is not keyed. An index of the tag's own commit is attested by
        // nothing.
        const ahead = staged.ahead_of_tag;
        const attested = flagValues(spec.args, RECIPE_SERVING_INDEX_COMMIT_FLAG);
        const deltaPaths = flagValues(spec.args, RECIPE_SERVING_INDEX_DELTA_PATH_FLAG);
        if (ahead !== undefined) {
          const handed = handedSourceCommits(spec.args);
          if (
            handed.length !== 1 ||
            handed[0] !== ahead.tag_commit ||
            attested.length !== 1 ||
            attested[0] !== ahead.index_commit ||
            deltaPaths.length !== ahead.changed_path_count
          ) {
            return unkeyable("serving_index_unattested");
          }
        } else if (attested.length > 0 || deltaPaths.length > 0) {
          return unkeyable("serving_index_unattested");
        }
        servingIndex = `sha256:${staged.sha256}`;
      } else {
        // No index staged: nothing names one, and nothing attests one.
        if (
          flagged > 0 ||
          flagValues(spec.args, RECIPE_SERVING_INDEX_COMMIT_FLAG).length > 0 ||
          flagValues(spec.args, RECIPE_SERVING_INDEX_DELTA_PATH_FLAG).length > 0
        ) {
          return unkeyable("serving_index_unattested");
        }
        servingIndex = SERVING_INDEX_NONE;
      }
    }
    // A BIDS stamp's `git:` digest is the commit its record states. When the dispatcher handed the run a commit
    // (`--source-commit` in the RECORDED specification, ADR 0143), the digest must be exactly that commit: a
    // record that states another, or a specification that hands two, is `digest_mismatch`, never keyed as if
    // the run had read what it claims. A specification from before the dispatcher handed one is not checked.
    if (stamp.input === "bids") {
      const handed = handedSourceCommits(spec.args);
      if (handed.length > 1 || (handed.length === 1 && stamp.input_digest !== `git:${handed[0]}`)) {
        return unkeyable("digest_mismatch");
      }
    }

    // 2. The recordings table, every row: a rerun under the same key could differ on a transient code.
    const wanted = recipeRequiredOutputs(recipe);
    const table = await readText(
      stores.results,
      resultsOutputKey(stamp.job_id, wanted.table),
      TABLE_READ_MAX_BYTES,
    );
    if (table.kind !== "ok") return unkeyable("table_unreadable");
    const transient = tableHasTransientCode(table.text);
    if (transient === null) return unkeyable("table_unreadable");
    if (transient) return unkeyable("transient_failure");

    // 3. The recipe's own record.
    const recordDoc = await readDoc(
      stores.results,
      resultsOutputKey(stamp.job_id, wanted.record),
      anyJson,
      RECORD_READ_MAX_BYTES,
    );
    if (recordDoc.kind !== "ok") return unkeyable("record_unreadable");
    const nemar = asObject(asObject(asObject(recordDoc.value)?.extensions)?.nemar);

    // 4. A Zarr input: what the run read must be shown whole, and its digest recomputed. A record that states a
    // scheme is version 3 (ADR 0123, amendment 2026-12-04): its unread stores are rows of the digest, so a
    // partial run is keyed, marked with how many stores it lacks. A record that states none is version 2,
    // whose rule is unchanged: any unread store leaves it unkeyed.
    let unreadStores: number | null = null;
    const zarrBlock = stamp.input === "zarr" ? asObject(nemar?.input) : null;
    if (zarrBlock !== null && statesDigestScheme(zarrBlock)) {
      if (zarrBlock.input_digest_scheme !== INPUT_DIGEST_SCHEME_V3) {
        return unkeyable("digest_scheme_unknown");
      }
      // The per-store lists live in their own file, checked against the record before use.
      const storesFile = await readInputStores(stores.results, recipe, stamp.job_id, zarrBlock);
      if (storesFile.kind === "refused") return unkeyable(storesFile.word);
      const v3Block = inputBlockWithStores(zarrBlock, storesFile.lists);
      const refusal = zarrInputV3Refusal(v3Block);
      if (refusal !== null) return unkeyable(refusal);
      // A store a rerun could read is not a fact of the input: a transient code is never keyed.
      const unreadRows = v3Block.stores_unread_rows as Record<string, unknown>[];
      if (
        unreadRows.some(
          (row) => typeof row.code === "string" && TRANSIENT_RECORDING_CODES.includes(row.code),
        )
      ) {
        return unkeyable("transient_failure");
      }
      let digest: string;
      try {
        digest = await inputDigestV3(
          v3Block.stores_content as StoreRowV2[],
          unreadRows as unknown as StoreUnreadRow[],
        );
      } catch (err) {
        if (err instanceof DerivativeContractError) return unkeyable("undigestable", err.field);
        throw err;
      }
      if (zarrBlock.input_digest !== digest || stamp.input_digest !== digest) {
        return unkeyable("digest_mismatch");
      }
      unreadStores = unreadRows.length > 0 ? unreadRows.length : null;
    } else if (stamp.input === "zarr") {
      const block = zarrBlock;
      const unread = block?.stores_unread;
      if (!Array.isArray(unread) || unread.length !== 0) return unkeyable("stores_unread");
      const rows = block?.stores_content;
      if (!Array.isArray(rows) || rows.length === 0) return unkeyable("no_stores_content");
      const paths: string[] = [];
      for (const row of rows) {
        const path = asObject(row)?.path;
        if (typeof path !== "string") return unkeyable("stores_differ");
        paths.push(path);
      }
      const named = block?.stores;
      if (!Array.isArray(named) || named.some((p) => typeof p !== "string")) {
        return unkeyable("stores_differ");
      }
      const wantedPaths = [...(named as string[])].sort(compareCodeUnits);
      const gotPaths = [...paths].sort(compareCodeUnits);
      if (
        wantedPaths.length !== gotPaths.length ||
        wantedPaths.some((p, i) => p !== gotPaths[i]) ||
        new Set(gotPaths).size !== gotPaths.length
      ) {
        return unkeyable("stores_differ");
      }
      let digest: string;
      try {
        digest = await inputDigestV2(rows as StoreRowV2[]);
      } catch (err) {
        if (err instanceof DerivativeContractError) return unkeyable("undigestable", err.field);
        throw err;
      }
      if (block?.input_digest !== digest || stamp.input_digest !== digest) {
        return unkeyable("digest_mismatch");
      }
    }

    // 5. The eight fields, and the key. A BIDS stamp's `git:` digest is the stamp's own and is not recomputed.
    const fields = {
      dataset: stamp.dataset_id,
      version: stamp.version,
      recipe: stamp.recipe,
      recipe_version: stamp.recipe_version,
      engine: stamp.engine,
      input: stamp.input,
      profile: stamp.input === "zarr" ? "serving" : "archive",
      input_digest: stamp.input_digest,
      ...(servingIndex === undefined ? {} : { serving_index: servingIndex }),
    };
    const checked = validateDerivativeKeyFields(fields);
    if (!checked.ok) return unkeyable("key_invalid", checked.field);
    let key: string;
    try {
      key = await derivativeKey(checked.fields);
    } catch (err) {
      if (err instanceof DerivativeContractError) return unkeyable("key_invalid", err.field);
      throw err;
    }

    // 6. The product: what the manifest lists under `product/`, every name one the bucket can hold.
    const product = await readProductFiles(stores.results, stamp.job_id);
    if (product.kind !== "ok") return unkeyable("manifest_unreadable");
    let bytes = 0;
    for (const f of product.files) {
      if (f.path === DERIVATIVE_DESCRIPTION_FILE) return unkeyable("derivative_name_taken");
      if (objectKeyProblem(objectKeyOf(key, f.path)) !== null)
        return unkeyable("manifest_unreadable");
      bytes += f.size;
    }
    if (!Number.isSafeInteger(bytes)) return unkeyable("manifest_unreadable");
    return {
      kind: "keyed",
      fields: checked.fields,
      key,
      imageDigest,
      objectCount: product.files.length,
      bytes,
      unreadStores,
    };
  } catch (err) {
    if (err instanceof DerivativeContractError) return unkeyable("key_invalid", err.field);
    console.error(
      `[compute-derivatives] key_read_failed stamp=${stamp.id} error=${err instanceof Error ? err.name : typeof err}`,
    );
    return { kind: "later" };
  }
}

/**
 * The plugins a recipe version runs at its `quality` checkpoint, as the JSON the row keeps, or null when the
 * registry does not hold that version (the quality route then serves no view of the derivative).
 */
export function qualityPluginsOf(recipe: string, recipeVersion: string): string | null {
  const map = recipeCheckpointMap(recipe, recipeVersion);
  return map === null ? null : JSON.stringify(recipeQualityPlugins({ checkpoints: map }));
}

/**
 * A recipe version's checkpoint map, `[{checkpoint, steps}]` in the registry's order without `stored`, as
 * the JSON the row keeps (migration 0160), or null when the registry does not hold that version. A
 * recording's outcomes are read through it (`quality-processing.ts`), so a derivative made by a version the
 * registry has since moved past is still read with its own version's map.
 */
export function checkpointMapOf(recipe: string, recipeVersion: string): string | null {
  const map = recipeCheckpointMap(recipe, recipeVersion);
  return map === null
    ? null
    : JSON.stringify(map.map((c) => ({ checkpoint: c.checkpoint, steps: [...c.steps] })));
}

// --- Statements ---------------------------------------------------------------------------------------------------

/**
 * The stamps to decide: succeeded, with a finished job, no derivative of their own and no decision in the
 * skip log, not waiting on the cleanup of a failed or expired canary row of their tuple and input digest (whose
 * key a restore would take once its objects are gone, card C2b; such a stamp would only be read and left
 * `later`, and a few of them would fill the tick's window). The match is the key's fields the stamp carries:
 * the profile follows from the input, and the serving index of a recipe that keys it is in the specification,
 * not the stamp, so a stamp of the same tuple and digest with another serving index also waits, for the same
 * bound, which is accepted rather than a read of every candidate's specification. And whose dataset STILL passes the pipeline eligibility predicate (one that was unpublished, withdrawn,
 * made anonymous or tombstoned after its job finished is neither keyed nor copied), oldest first. `?1` the most
 * to read.
 */
const candidateStampsSql = (
  eligible: string,
): string => `SELECT s.id, s.dataset_id, s.version, s.recipe, s.recipe_version, s.engine,
       s.input, s.job_id, s.input_digest, j.spec_digest, s.parent_key
  FROM compute_pipeline_stamps s JOIN compute_jobs j ON j.id = s.job_id
 WHERE s.state = 'succeeded' AND j.state = 'finished'
   AND NOT EXISTS (SELECT 1 FROM compute_derivatives d WHERE d.stamp_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM compute_derivative_skips k WHERE k.stamp_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM compute_derivatives w
     WHERE w.dataset_id = s.dataset_id AND w.version = s.version AND w.recipe = s.recipe
       AND w.input = s.input AND w.state IN ('failed', 'expired')
       AND w.recipe_version = s.recipe_version AND w.engine = s.engine AND w.input_digest = s.input_digest
       AND w.retention = 'canary' AND w.copied > 0)
   AND EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = s.dataset_id AND ${eligible})
 ORDER BY s.id ASC LIMIT ?1`;

/** The production text of the scan; an environment gets its own through {@link derivativeSql}. */
export const CANDIDATE_STAMPS_SQL = candidateStampsSql(PIPELINE_ELIGIBLE_SQL);

/**
 * Make a derivative's row: `?1` key, `?2` dataset, `?3` version, `?4` recipe, `?5` recipe version, `?6` engine,
 * `?7` input, `?8` profile, `?9` input digest, `?10` image digest, `?11` job, `?12` stamp, `?13` file count,
 * `?14` bytes, `?15` the serving index of a version 2 key (null for a version 1 key), `?16` the recipe version's
 * quality plugins as a JSON array, `?17` its checkpoint map (each null when the registry does not hold that
 * version), `?18` the parent's key the stamp records (null for none) and `?19` how many stores the run left
 * unread (null for none: only a partial version 3 run has any). A second job with the same key adds
 * nothing: the first derivative stands (unless that row has failed or expired, `RESTORE_KEY_SQL`). And nothing is made
 * for a dataset that is gone or no longer eligible (a deletion or an unpublish between the scan and the insert): a derivative of a deleted dataset
 * must not outlive the deletion's dating of its rows.
 */
const insertDerivativeSql = (eligible: string): string => `INSERT INTO compute_derivatives
  (key, dataset_id, version, recipe, recipe_version, engine, input, profile, input_digest, image_digest,
   job_id, stamp_id, object_count, bytes, serving_index, quality_plugins, checkpoint_map, parent_key,
   unread_stores)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19
   WHERE EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = ?2 AND ${eligible})
  ON CONFLICT(key) DO NOTHING`;

export const INSERT_DERIVATIVE_SQL = insertDerivativeSql(PIPELINE_ELIGIBLE_SQL);

/**
 * A later run stores again a key whose row has FAILED or EXPIRED (card C2b, ADR 0148 decision 10): the row takes
 * the new stamp's job, stamp and product and starts a new life, `copying` from 0 with no date, no failure and no
 * turns. Only a `canary` row is taken (a `failed` row is always one; an `expired` `catalog` row, superseded or
 * dated by its dataset's deletion, keeps its key held), never a `copying` or `stored` row and never a `catalog`
 * or `published` one, and only once the row's count is 0 (`copied = 0`), so no old object and no late copy can
 * stand under the new life's prefix. The count reaches 0 when the daily pass's cleanup (at most 1,000 keys and
 * 10 rows a pass, oldest row first) lists the prefix empty at a pass a day or more after the row ended: a day at
 * the least, and longer while the cleanup has a backlog or its deletes fail (`RESTORE_WAITING_SQL` says so). `?10` is the stamp the row held when it was read, so two calls cannot both take it. The
 * key, its eight or nine fields and the retention class are unchanged. `?1` key, `?2` job, `?3` stamp, `?4`
 * image digest, `?5` file count, `?6` bytes, `?7` quality plugins, `?8` checkpoint map, `?9` parent key.
 */
/** How long a stamp may wait on a cleanup before the daily pass says so at warning level. */
export const RESTORE_WAIT_WARN_DAYS = 3;

/**
 * The stamps the scan passes over because a canary row of their tuple and input digest is still being cleaned,
 * whose row ended more than `RESTORE_WAIT_WARN_DAYS` days ago (its deletes keep failing, or the cleanup has a
 * backlog): how many, and the oldest wait in days. The daily pass logs it, so a held key is seen, not silent.
 */
export const RESTORE_WAITING_SQL = `SELECT COUNT(*) AS stamps,
       CAST(MAX(julianday('now') - julianday(w.ended_at)) AS INTEGER) AS days
  FROM compute_pipeline_stamps s JOIN compute_derivatives w
    ON w.dataset_id = s.dataset_id AND w.version = s.version AND w.recipe = s.recipe AND w.input = s.input
   AND w.recipe_version = s.recipe_version AND w.engine = s.engine AND w.input_digest = s.input_digest
 WHERE s.state = 'succeeded'
   AND NOT EXISTS (SELECT 1 FROM compute_derivatives d WHERE d.stamp_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM compute_derivative_skips k WHERE k.stamp_id = s.id)
   AND w.state IN ('failed', 'expired') AND w.retention = 'canary' AND w.copied > 0
   AND w.ended_at <= datetime('now', '-${RESTORE_WAIT_WARN_DAYS} days')`;

const restoreKeySql = (eligible: string): string => `UPDATE compute_derivatives
   SET job_id = ?2, stamp_id = ?3, image_digest = ?4, object_count = ?5, bytes = ?6, quality_plugins = ?7,
       checkpoint_map = ?8, parent_key = ?9, state = 'copying', failure = NULL, copied = 0, attempts = 0,
       last_attempt_at = NULL, retry_since = NULL, retry_cause = NULL, ended_at = NULL,
       created_at = datetime('now'), stored_at = NULL, superseded_at = NULL, expires_at = NULL
 WHERE key = ?1 AND stamp_id = ?10 AND state IN ('failed', 'expired') AND retention = 'canary'
   AND copied = 0 AND doi IS NULL
   AND EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = compute_derivatives.dataset_id AND ${eligible})`;

export const RESTORE_KEY_SQL = restoreKeySql(PIPELINE_ELIGIBLE_SQL);

/**
 * After a restore, the stamp that held the row before is remembered as a second stamp of the key, held by the new
 * one, so its run's views read the derivative that now holds the key (`DERIVATIVE_STAMP_OF_SQL`) and the scan
 * never meets it again. Only when the row is now the new stamp's. `?1` key, `?2` new stamp, `?3` old stamp.
 */
export const RESTORE_SKIP_OLD_SQL = `INSERT OR IGNORE INTO compute_derivative_skips (stamp_id, word, held_by)
  SELECT ?3, 'duplicate_key', ?2
   WHERE EXISTS (SELECT 1 FROM compute_derivatives WHERE key = ?1 AND stamp_id = ?2)
     AND NOT EXISTS (SELECT 1 FROM compute_derivatives WHERE stamp_id = ?3)`;

/**
 * After a restore, every earlier duplicate of the key that the old stamp held is held by the new one. `?1` key,
 * `?2` new stamp, `?3` old stamp.
 */
export const RESTORE_REPOINT_SQL = `UPDATE compute_derivative_skips SET held_by = ?2
 WHERE word = 'duplicate_key' AND held_by = ?3
   AND EXISTS (SELECT 1 FROM compute_derivatives WHERE key = ?1 AND stamp_id = ?2)`;

/**
 * Give the rows of one recipe version that have no checkpoint map (made before migration 0160) that
 * version's map: `?1` the map as JSON, `?2` the recipe, `?3` its version. Only a NULL map is written; a
 * recorded one is never replaced.
 */
export const FILL_CHECKPOINT_MAP_SQL = `UPDATE compute_derivatives SET checkpoint_map = ?1
  WHERE checkpoint_map IS NULL AND recipe = ?2 AND recipe_version = ?3`;

/**
 * The stamp whose derivative a run of stamp alias `s` reads (ADR 0118, amendment of 2026-11-30): the run's own, or,
 * for any stamp the store skipped as `duplicate_key` (an administrator's rerun that read what an earlier run read,
 * or any other second stamp of a key), the stamp of the derivative that held its key when the skip was written
 * (`compute_derivative_skips.held_by`, migration 0169). The holder is recorded, not matched: two derivatives of one
 * tuple and input digest can differ in a key field the stamp does not carry (the serving index a run of the archive
 * was handed), so matching the tuple could name either. NULL when there is neither, and for a skip written before
 * 0169 (its holder was not recorded).
 */
export const DERIVATIVE_STAMP_OF_SQL = (s: string): string => `COALESCE(
    (SELECT o.stamp_id FROM compute_derivatives o WHERE o.stamp_id = ${s}.id),
    (SELECT k.held_by FROM compute_derivative_skips k
      WHERE k.stamp_id = ${s}.id AND k.word = 'duplicate_key'))`;

/**
 * Remember a stamp decided without a derivative. `?1` the stamp, `?2` the word, `?3` for `duplicate_key` the stamp
 * of the derivative that holds the key (NULL for every other word). Not for a stamp that has a derivative of its
 * own (a second call made it between the read and here): its row says what became of it.
 */
export const SKIP_STAMP_SQL = `INSERT OR IGNORE INTO compute_derivative_skips (stamp_id, word, held_by)
  SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM compute_derivatives WHERE stamp_id = ?1)`;

/**
 * Mark every row that is due `expired`, in one statement: not a `published` row, ever, and only a row with a
 * date that has passed. The row's objects are deleted afterwards (`CLEAN_ROWS_SQL`); `copied` becomes the
 * number of objects that may stand, an upper bound, and `ended_at` says when.
 */
export const EXPIRE_DUE_SQL = `UPDATE compute_derivatives
   SET state = 'expired', copied = object_count, ended_at = datetime('now')
 WHERE retention <> 'published' AND state IN ('copying', 'stored')
   AND expires_at IS NOT NULL AND expires_at <= datetime('now')`;

/**
 * Rows that are failed or expired and may still have objects under their prefix, oldest first. `?1` the most.
 * An expired row is cleaned at once; a FAILED row's objects stand `DERIVATIVE_FAILED_HOLD_DAYS` day after it
 * ended, so a wrong failure can be recovered inside the hold (a row with no end date, from before the column,
 * is not held). `settled` is 1 once a day has passed since the row ended: only then may an empty listing set
 * `copied` to 0, because a copy that was in flight when the row ended (a copy times out after 30 seconds) can
 * land an object after the first empty listing.
 */
export const CLEAN_ROWS_SQL = `SELECT key, copied,
       (ended_at IS NULL OR ended_at <= datetime('now', '-1 days')) AS settled
  FROM compute_derivatives
 WHERE state IN ('failed', 'expired') AND copied > 0
   AND (state = 'expired' OR ended_at IS NULL
        OR ended_at <= datetime('now', '-${DERIVATIVE_FAILED_HOLD_DAYS} days'))
 ORDER BY created_at ASC, key ASC LIMIT ?1`;

/**
 * The recipe and recipe version pairs the registry holds now, as `COPYING_ROWS_SQL` binds them after its limit:
 * a name and a version for each recipe, in the registry's order.
 */
export const currentRecipePairs = (): string[] =>
  COMPUTE_RECIPES.flatMap((recipe) => [recipe.name, recipe.version]);

/** 0 for a row of one of `pairs` recipe versions, bound from `?2` on, and 1 for every other row. */
const currentFirstSql = (pairs: number): string =>
  pairs < 1
    ? "0"
    : `CASE WHEN ${Array.from(
        { length: pairs },
        (_, i) => `(recipe = ?${2 * i + 2} AND recipe_version = ?${2 * i + 3})`,
      ).join(" OR ")} THEN 0 ELSE 1 END`;

/**
 * Rows still copying that nothing has dated (a dated row is expiring, not copying), in the order they are
 * finished: a row that is not being refused before one that is (`retry_since`), then the rows of the registry's
 * current recipe versions before every other (a version the registry has moved past waits behind the ones a
 * child recipe can start from, and gets a turn only when no current row uses up the pass), then the OLDEST row
 * first, so derivatives become stored one after another and not all at the end of a backlog. Refused rows
 * take turns among themselves, the one tried longest ago first. `?1` the most, then `currentRecipePairs()`.
 */
export const COPYING_ROWS_SQL = `SELECT ${DERIVATIVE_COLUMNS} FROM compute_derivatives
 WHERE state = 'copying' AND expires_at IS NULL
 ORDER BY retry_since IS NOT NULL, ${currentFirstSql(COMPUTE_RECIPES.length)},
          CASE WHEN retry_since IS NULL THEN created_at ELSE last_attempt_at END, key LIMIT ?1`;

/**
 * What the storing pass still has to copy: the copying rows nothing has dated, the objects they lack, and the age
 * of the oldest in minutes (null with no row).
 */
export const STORE_BACKLOG_SQL = `SELECT COUNT(*) AS pending_rows,
       COALESCE(SUM(object_count - copied), 0) AS pending_objects,
       CAST((julianday('now') - julianday(MIN(created_at))) * 1440 AS INTEGER) AS oldest_minutes
  FROM compute_derivatives WHERE state = 'copying' AND expires_at IS NULL`;

/** A row's turn: when the sync last worked on it. `?1` key. */
export const TOUCH_ROW_SQL = `UPDATE compute_derivatives SET last_attempt_at = datetime('now')
 WHERE key = ?1 AND state = 'copying'`;

/**
 * A refusal that may be the endpoint's or the key pair's: the row says since when it has been refused and by
 * what, and NO turn is counted against it. `?1` key, `?2` the cause's word.
 */
export const NOTE_ENDPOINT_REFUSAL_SQL = `UPDATE compute_derivatives
   SET retry_since = COALESCE(retry_since, datetime('now')), retry_cause = ?2
 WHERE key = ?1 AND state = 'copying'`;

/**
 * A refusal that is the object's own: one more turn, dated from now when it is the first of its run (the count
 * stays inside the column's bound). `?1` key, `?2` the cause's word.
 */
export const NOTE_OBJECT_REFUSAL_SQL = `UPDATE compute_derivatives
   SET retry_since = CASE WHEN attempts = 0 OR retry_since IS NULL THEN datetime('now') ELSE retry_since END,
       attempts = MIN(attempts + 1, 1000), retry_cause = ?2
 WHERE key = ?1 AND state = 'copying'`;

/**
 * End a copying row `failed` with `copy_failed`, on an object's own refusal and only when all three hold: this
 * is at least its `DERIVATIVE_MAX_ATTEMPTS`th turn in a row, it has been refused for `DERIVATIVE_RETRY_HOURS`
 * hours, and another row was stored since the refusals began (proof that the store works, so the fault is this
 * row's). Its objects are cleaned after the hold. `?1` key.
 */
export const FAIL_COPY_SQL = `UPDATE compute_derivatives
   SET state = 'failed', failure = 'copy_failed', copied = object_count, ended_at = datetime('now')
 WHERE key = ?1 AND state = 'copying'
   AND attempts + 1 >= ${DERIVATIVE_MAX_ATTEMPTS}
   AND retry_since IS NOT NULL AND retry_since <= datetime('now', '-${DERIVATIVE_RETRY_HOURS} hours')
   AND EXISTS (SELECT 1 FROM compute_derivatives o
                WHERE o.key <> compute_derivatives.key AND o.stored_at > compute_derivatives.retry_since)`;

/**
 * Count one more file copied: only the caller that holds the count, so two syncs cannot both advance it, and
 * never on a row that has been dated (a deletion's dating, or an expiry, ends the copy). Progress sets the
 * failed turns back to 0 and ends the run of refusals.
 */
export const ADVANCE_COPIED_SQL = `UPDATE compute_derivatives
   SET copied = copied + 1, attempts = 0, retry_since = NULL, retry_cause = NULL
 WHERE key = ?1 AND state = 'copying' AND copied = ?2 AND expires_at IS NULL`;

/** End a copying row `failed` with a word; its objects are cleaned after the hold. `?1` key, `?2` word. */
export const FAIL_ROW_SQL = `UPDATE compute_derivatives
   SET state = 'failed', failure = ?2, copied = object_count, ended_at = datetime('now')
 WHERE key = ?1 AND state = 'copying'`;

/**
 * Store a row whose files are all copied and whose description is written, and date its life: `canary`
 * expires `CANARY_DAYS` after it is stored. Both times are one `datetime('now')`.
 */
export const STORE_ROW_SQL = `UPDATE compute_derivatives
   SET state = 'stored', stored_at = datetime('now'),
       expires_at = datetime('now', '+${CANARY_DAYS} days')
 WHERE key = ?1 AND state = 'copying' AND copied = object_count AND expires_at IS NULL`;

/**
 * A promotion needs a derivative that is still LIVE: a row whose date has passed (a canary past its 30 days
 * that the sync has not swept yet, or one a dataset's deletion dated to now) is already going and is never
 * kept by a promotion, and neither is a row whose dataset is gone or no longer passes the pipeline eligibility
 * predicate (unpublished, withdrawn, anonymous, tombstoned). A canary always has a date, so for
 * `catalog` the date must be in the future; `published` is raised from a catalog row, which has none or a
 * future one (a superseded row).
 */
const liveSql = (eligible: string): string =>
  `AND EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = compute_derivatives.dataset_id AND ${eligible})`;

/** `canary` to `catalog`, only a stored canary row that is not yet due. `?1` key. */
const promoteCatalogSql = (
  eligible: string,
): string => `UPDATE compute_derivatives SET retention = 'catalog', expires_at = NULL
 WHERE key = ?1 AND retention = 'canary' AND state = 'stored'
   AND expires_at > datetime('now') ${liveSql(eligible)}`;

export const PROMOTE_CATALOG_SQL = promoteCatalogSql(PIPELINE_ELIGIBLE_SQL);

/**
 * A `catalog` row that a kept row names as its parent is never dated by a supersede (ADR 0148 decision 11): a
 * `published` row, or a `catalog` row not itself superseded, keeps its parents. A parent is let go only once
 * every child that names it is superseded or gone.
 */
const NOT_A_KEPT_PARENT_SQL = `NOT EXISTS (SELECT 1 FROM compute_derivatives k
     WHERE k.parent_key = compute_derivatives.key AND k.state = 'stored'
       AND (k.retention = 'published' OR (k.retention = 'catalog' AND k.superseded_at IS NULL)))`;

/**
 * A later `catalog` row supersedes every other one of its dataset, recipe, input and profile: it is dated
 * `SUPERSEDED_GRACE_DAYS` ahead, once, unless a kept row names it as its parent. It runs right after the
 * promotion's audit row and only if that inserted one, which it does only if the promotion changed a row
 * (`changes()`), so a promotion that matched nothing supersedes nothing. `?1` dataset, `?2` recipe, `?3` input,
 * `?4` profile, `?5` the promoted key.
 */
export const SUPERSEDE_CATALOG_SQL = `UPDATE compute_derivatives
   SET superseded_at = datetime('now'), expires_at = datetime('now', '+${SUPERSEDED_GRACE_DAYS} days')
 WHERE dataset_id = ?1 AND recipe = ?2 AND input = ?3 AND profile = ?4
   AND retention = 'catalog' AND superseded_at IS NULL AND key <> ?5
   AND ${NOT_A_KEPT_PARENT_SQL} AND changes() > 0`;

/**
 * The supersede of an ancestor a promotion raised to `catalog`: the same rule, run at the end of the batch (after
 * the child's own supersede, so an earlier child the promotion dated no longer keeps its parent) and only if the
 * child now stands at `catalog`, which it can only have reached in this batch. `?1` to `?5` as above, `?6` the
 * child's key.
 */
export const SUPERSEDE_ANCESTOR_SQL = `UPDATE compute_derivatives
   SET superseded_at = datetime('now'), expires_at = datetime('now', '+${SUPERSEDED_GRACE_DAYS} days')
 WHERE dataset_id = ?1 AND recipe = ?2 AND input = ?3 AND profile = ?4
   AND retention = 'catalog' AND superseded_at IS NULL AND key <> ?5
   AND ${NOT_A_KEPT_PARENT_SQL}
   AND EXISTS (SELECT 1 FROM compute_derivatives c WHERE c.key = ?6 AND c.retention = 'catalog')`;

/** `catalog` to `published`, only a stored catalog row that is not due; it never expires after this. `?1` key. */
const promotePublishedSql = (
  eligible: string,
): string => `UPDATE compute_derivatives SET retention = 'published', expires_at = NULL
 WHERE key = ?1 AND retention = 'catalog' AND state = 'stored'
   AND (expires_at IS NULL OR expires_at > datetime('now')) ${liveSql(eligible)}`;

export const PROMOTE_PUBLISHED_SQL = promotePublishedSql(PIPELINE_ELIGIBLE_SQL);

/**
 * The four eligibility-bound statements of an environment: production's text, or, in a recognized
 * non-production environment, the one over the widened predicate that lets the compute fixture through.
 * Built per call from the (precomputed) predicate text; the exported constants are production's.
 */
export function derivativeSql(env: PipelineEnv) {
  const eligible = pipelineEligibleSql(env);
  return {
    candidates: candidateStampsSql(eligible),
    insert: insertDerivativeSql(eligible),
    restore: restoreKeySql(eligible),
    promoteCatalog: promoteCatalogSql(eligible),
    promotePublished: promotePublishedSql(eligible),
  };
}

const BY_KEY_SQL = `SELECT ${DERIVATIVE_COLUMNS} FROM compute_derivatives WHERE key = ?1`;

const looksUnique = (err: unknown, column: string): boolean =>
  new RegExp(`UNIQUE constraint failed: compute_derivatives\\.${column}\\b`, "i").test(String(err));

// --- The sync ------------------------------------------------------------------------------------------------------

export interface DerivativeSyncCounts {
  /** Stamps read for keying. */
  examined: number;
  /** Derivative rows made. */
  created: number;
  /** Failed or expired rows a later stamp of their key started again (card C2b). */
  restored: number;
  /** Stamps whose key a first derivative already holds: nothing was added. */
  duplicate: number;
  /** Stamps skipped, by fixed word (`UnkeyableWord`). */
  derivative_unkeyable: Partial<Record<UnkeyableWord, number>>;
  /** Objects copied this call. */
  copied: number;
  /** Rows that became `stored`. */
  stored: number;
  /** Rows that ended `failed`. */
  failed: number;
  /** Rows marked `expired`. */
  expired: number;
  /** Objects deleted this call, expiry and failure together. */
  deleted: number;
  /** Stamps or rows left to the next call because a read or a copy could not be done. */
  later: number;
  /** Stamps or rows whose handling threw (a database fault, say): left as they were. */
  errored: number;
}

export type DerivativeSyncResult =
  | ({ available: true } & DerivativeSyncCounts)
  | { available: false };

const emptyCounts = (): DerivativeSyncCounts => ({
  examined: 0,
  created: 0,
  restored: 0,
  duplicate: 0,
  derivative_unkeyable: {},
  copied: 0,
  stored: 0,
  failed: 0,
  expired: 0,
  deleted: 0,
  later: 0,
  errored: 0,
});

interface Budget {
  left: number;
}

/** The two budgets of a call: objects copied, and keys deleted (a budget of its own, see the header). */
interface Budgets {
  copies: Budget;
  deletes: Budget;
  /**
   * What a row that fails during the pass cleans: every failed or expired row with objects left (`all`, the
   * daily pass), or only its own key (`own`, the storing pass, whose subrequests are counted per row).
   */
  cleanup: "all" | "own";
  /** No stamp is examined for keying once the clock reaches this (epoch milliseconds); none when undefined. */
  stampDeadline: number | undefined;
  /** No object is copied and no row started once the clock reaches this (epoch milliseconds); none when undefined. */
  objectDeadline: number | undefined;
}

/** Why a pass ended before its bounds, beside its counts: never a key of `DerivativeSyncCounts`. */
interface PassEnd {
  /** A deadline of the pass was reached with work left. Not a failure. */
  deadline: boolean;
  /** The transient cause D1 refused a statement with, which stopped the pass; null when none did. */
  d1: D1Cause | null;
  /** The refusal of the endpoint (or a throw) that stopped the copying; null when none did. */
  s3: RetryCause | null;
}

/** The catches of a pass, one fixed word each for the `d1_unavailable` line. */
type PassCatch =
  | "expire"
  | "restore_waiting"
  | "checkpoint_map"
  | "scan"
  | "stamp"
  | "copy_scan"
  | "row"
  | "stamp_sync"
  | "backlog";

const past = (deadline: number | undefined): boolean =>
  deadline !== undefined && Date.now() >= deadline;

/**
 * Whether a throw is D1 briefly unavailable (`classifyD1Error`: an export, a reset or an overload), and if so
 * the pass's stop: counted `later`, never `errored`, said once at warning level with the catch's word, and
 * recorded so the caller starts nothing more. The row or stamp it met is left exactly as it was: the caller
 * sends no failed turn. Nothing is lost by a refused write: if the count's advance was refused the object is
 * copied over itself by the next pass, and if it was applied after all the next pass reads the count one higher.
 * `classifyD1Error` reads the message only, so a bucket's `Network connection lost` stops the pass the same way.
 */
function stoppedByD1(
  err: unknown,
  at: PassCatch,
  counts: DerivativeSyncCounts,
  end: PassEnd,
): boolean {
  const cause = classifyD1Error(err);
  if (cause === null) return false;
  counts.later++;
  end.d1 = cause;
  console.warn(`[compute-derivatives] d1_unavailable cause=${cause} at=${at}`);
  return true;
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * Delete up to the budget's worth of keys under a prefix, in one batch of at most 1,000, and say whether
 * none can be left. A throw is the caller's.
 */
async function deleteSome(
  bucket: R2Bucket,
  prefix: string,
  budget: Budget,
): Promise<{ deleted: number; done: boolean }> {
  const limit = Math.min(1000, budget.left);
  if (limit < 1) return { deleted: 0, done: false };
  const listed = await bucket.list({ prefix, limit });
  const keys = listed.objects.map((o) => o.key);
  if (keys.length === 0) return { deleted: 0, done: true };
  await bucket.delete(keys);
  budget.left -= keys.length;
  return { deleted: keys.length, done: !listed.truncated };
}

/**
 * Delete the objects of failed and expired rows, a bounded number a call, and count each row down. An empty
 * listing sets `copied` to 0 only once a day has passed since the row ended (`settled`): before that the row
 * is listed again by a later sync, because a copy that was in flight when it ended can land after this one.
 */
async function cleanRows(
  stores: Stores,
  db: D1Database,
  budget: Budget,
  counts: DerivativeSyncCounts,
): Promise<void> {
  const rows = (
    await db
      .prepare(CLEAN_ROWS_SQL)
      .bind(DERIVATIVE_ROWS_PER_CLEANUP)
      .all<{ key: string; copied: number; settled: number }>()
  ).results;
  for (const row of rows) {
    if (budget.left < 1) return;
    await cleanRow(stores, db, row, budget, counts);
  }
}

/**
 * Delete one batch of a failed or expired row's objects and count the row down (at most three subrequests: the
 * listing, the delete and the count). `settled` as in {@link cleanRows}.
 */
async function cleanRow(
  stores: Stores,
  db: D1Database,
  row: { key: string; settled: number },
  budget: Budget,
  counts: DerivativeSyncCounts,
): Promise<void> {
  try {
    const { deleted, done } = await deleteSome(stores.derivatives, prefixOf(row.key), budget);
    counts.deleted += deleted;
    if (!done) {
      await db
        .prepare(
          "UPDATE compute_derivatives SET copied = MAX(copied - ?2, 1) WHERE key = ?1 AND state IN ('failed', 'expired')",
        )
        .bind(row.key, deleted)
        .run();
    } else if (row.settled === 1) {
      await db
        .prepare(
          "UPDATE compute_derivatives SET copied = 0 WHERE key = ?1 AND state IN ('failed', 'expired')",
        )
        .bind(row.key)
        .run();
    }
  } catch (err) {
    console.error(
      `[compute-derivatives] clean_failed key=${row.key.slice(0, 12)} error=${errorName(err)}`,
    );
    counts.errored++;
  }
}

/** Remember a stamp decided without a derivative, and count it under its word. */
async function skipStamp(
  db: D1Database,
  stamp: CandidateStamp,
  word: SkipWord,
  counts: DerivativeSyncCounts,
  field?: string,
  heldBy: number | null = null,
): Promise<void> {
  await db.prepare(SKIP_STAMP_SQL).bind(stamp.id, word, heldBy).run();
  if (word === "duplicate_key") {
    counts.duplicate++;
    return;
  }
  counts.derivative_unkeyable[word] = (counts.derivative_unkeyable[word] ?? 0) + 1;
  // The field of the refusal is logged BESIDE the word, never in it, and never a value.
  console.warn(
    `[compute-derivatives] derivative_unkeyable stamp=${stamp.id} dataset=${stamp.dataset_id} word=${word}${
      field === undefined ? "" : ` field=${field}`
    }`,
  );
}

/** The row that holds a key, as the scan reads it after an insert that added nothing. */
interface HeldRow {
  stamp_id: number;
  state: DerivativeState;
  retention: RetentionClass;
  copied: number;
}

/** Whether a row that holds a key may be started again by a later stamp of it (`RESTORE_KEY_SQL`). */
const restorable = (row: HeldRow): boolean =>
  (row.state === "failed" || row.state === "expired") && row.retention === "canary";

/**
 * Decide up to `limit` stamps (at most `DERIVATIVE_STAMPS_PER_CALL`), each in its own try so one bad one cannot
 * hold the rest. No stamp is started after `stampDeadline`, and none after D1 was briefly unavailable.
 */
async function keyNewStamps(
  env: Bindings,
  stores: Stores,
  db: D1Database,
  counts: DerivativeSyncCounts,
  limit: number,
  stampDeadline: number | undefined,
  end: PassEnd,
): Promise<void> {
  const sql = derivativeSql(env);
  const candidates = (await db.prepare(sql.candidates).bind(limit).all<CandidateStamp>()).results;
  for (const stamp of candidates) {
    if (past(stampDeadline)) {
      end.deadline = true;
      return;
    }
    counts.examined++;
    try {
      const decision = await keyStamp(stores, stamp);
      if (decision.kind === "later") {
        counts.later++;
        continue;
      }
      if (decision.kind === "unkeyable") {
        await skipStamp(db, stamp, decision.word, counts, decision.field);
        continue;
      }
      const f = decision.fields;
      let inserted: D1Result;
      try {
        inserted = await db
          .prepare(sql.insert)
          .bind(
            decision.key,
            f.dataset,
            f.version,
            f.recipe,
            f.recipe_version,
            f.engine,
            f.input,
            f.profile,
            f.input_digest,
            decision.imageDigest,
            stamp.job_id,
            stamp.id,
            decision.objectCount,
            decision.bytes,
            f.serving_index ?? null,
            qualityPluginsOf(f.recipe, f.recipe_version),
            checkpointMapOf(f.recipe, f.recipe_version),
            stamp.parent_key,
            decision.unreadStores,
          )
          .run();
      } catch (err) {
        // Another call made this stamp's own row between the read and the insert: it is made, not an error.
        if (!looksUnique(err, "stamp_id")) throw err;
        counts.duplicate++;
        continue;
      }
      if ((inserted.meta?.changes ?? 0) > 0) {
        counts.created++;
        continue;
      }
      // Nothing was added: the key is held by a first derivative, the dataset is gone, or the dataset became
      // ineligible (unpublished or withdrawn) between the scan and this insert. Only the first two are final: an
      // ineligible dataset can become eligible again, so its stamp is left undecided for a later scan, which
      // applies the same eligibility rule and keys it once the dataset qualifies.
      // The holder's stamp is recorded with the skip, so a run's views read the derivative that holds its key.
      const held = await db
        .prepare(
          "SELECT stamp_id, state, retention, copied FROM compute_derivatives WHERE key = ?1",
        )
        .bind(decision.key)
        .first<HeldRow>();
      // A key whose row failed or expired is not held for ever (card C2b): a later stamp of it starts the row
      // again, once its old objects are gone. Until then the stamp is left undecided and met again.
      if (held && restorable(held)) {
        if (held.copied > 0) {
          counts.later++;
          continue;
        }
        const restored = await db.batch([
          db
            .prepare(sql.restore)
            .bind(
              decision.key,
              stamp.job_id,
              stamp.id,
              decision.imageDigest,
              decision.objectCount,
              decision.bytes,
              qualityPluginsOf(f.recipe, f.recipe_version),
              checkpointMapOf(f.recipe, f.recipe_version),
              stamp.parent_key,
              held.stamp_id,
            ),
          db.prepare(RESTORE_SKIP_OLD_SQL).bind(decision.key, stamp.id, held.stamp_id),
          db.prepare(RESTORE_REPOINT_SQL).bind(decision.key, stamp.id, held.stamp_id),
        ]);
        if ((restored[0]?.meta?.changes ?? 0) > 0) {
          counts.restored++;
          console.log(
            `[compute-derivatives] derivative_restored key=${decision.key.slice(0, 12)} dataset=${stamp.dataset_id} was=${held.state}`,
          );
        } else {
          // Another call took the row first, or the dataset became ineligible: decided by a later scan.
          counts.later++;
        }
        continue;
      }
      if (!held) {
        const exists = await db
          .prepare("SELECT 1 AS present FROM datasets WHERE dataset_id = ?1")
          .bind(stamp.dataset_id)
          .first<{ present: number }>();
        if (exists) continue;
      }
      if (held) await skipStamp(db, stamp, "duplicate_key", counts, undefined, held.stamp_id);
      else await skipStamp(db, stamp, "dataset_gone", counts);
    } catch (err) {
      if (stoppedByD1(err, "stamp", counts, end)) return;
      console.error(`[compute-derivatives] stamp_failed stamp=${stamp.id} error=${errorName(err)}`);
      counts.errored++;
    }
  }
}

/**
 * End a copying row `failed` with a word. Its own objects are not deleted here: they stand
 * `DERIVATIVE_FAILED_HOLD_DAYS` day (`CLEAN_ROWS_SQL`). The daily pass and an administrator's sync go on to clean
 * the rows that are due, within what is left of the budget; the storing pass deletes nothing.
 */
async function failRow(
  stores: Stores,
  db: D1Database,
  row: DerivativeRow,
  word: DerivativeFailure,
  budgets: Budgets,
  counts: DerivativeSyncCounts,
): Promise<void> {
  const ended = await db.prepare(FAIL_ROW_SQL).bind(row.key, word).run();
  if ((ended.meta?.changes ?? 0) > 0) {
    counts.failed++;
    console.warn(
      `[compute-derivatives] derivative_failed key=${row.key.slice(0, 12)} dataset=${row.dataset_id} word=${word}`,
    );
  }
  if (budgets.cleanup === "own") return;
  await cleanRows(stores, db, budgets.deletes, counts);
}

/**
 * Why a copy is being tried again, one fixed word: the copy could not be sent or answered no status
 * (`network`), the interface refused it (`http_<status>`), the binding cannot see what the interface accepted
 * (`target_missing`), or the row's handling threw (`threw`).
 */
export type RetryCause = "network" | "threw" | "target_missing" | `http_${number}`;

/**
 * The word of a refused copy that may be the ENDPOINT'S or the key pair's, and null for one that is the
 * object's own. No status (the copy was not sent, timed out, or answered an error in a 2xx body), 401 and 403
 * (a rotated key pair refuses every row), 408, 429 and every status from 500 are the endpoint's.
 */
export const endpointCause = (status: number | undefined): RetryCause | null => {
  if (status === undefined) return "network";
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500
    ? `http_${status}`
    : null;
};

/**
 * A refusal that may be the endpoint's: counted `later`, the pass's copying stops (`end.s3`), and the row
 * stays `copying` with no turn counted, however long the endpoint refuses. It never fails a row.
 */
async function endpointRefused(
  db: D1Database,
  row: DerivativeRow,
  cause: RetryCause,
  counts: DerivativeSyncCounts,
  end: PassEnd,
): Promise<void> {
  counts.later++;
  end.s3 = cause;
  await db.prepare(NOTE_ENDPOINT_REFUSAL_SQL).bind(row.key, cause).run();
}

/**
 * A refusal that is the object's own (any other status): counted `later`, one more turn, and the pass goes on
 * to the next row. The row ends `failed` with `copy_failed` only by `FAIL_COPY_SQL`'s three conditions.
 */
async function objectRefused(
  stores: Stores,
  db: D1Database,
  row: DerivativeRow,
  cause: RetryCause,
  budgets: Budgets,
  counts: DerivativeSyncCounts,
): Promise<void> {
  counts.later++;
  const ended = await db.prepare(FAIL_COPY_SQL).bind(row.key).run();
  if ((ended.meta?.changes ?? 0) === 0) {
    await db.prepare(NOTE_OBJECT_REFUSAL_SQL).bind(row.key, cause).run();
    return;
  }
  counts.failed++;
  console.warn(
    `[compute-derivatives] derivative_failed key=${row.key.slice(0, 12)} dataset=${row.dataset_id} word=copy_failed`,
  );
  if (budgets.cleanup === "all") await cleanRows(stores, db, budgets.deletes, counts);
}

/**
 * A copy that landed after its row ended must not be forgotten: when the count could not be advanced (or the
 * row could not be stored) and the row has meanwhile ended `failed` or `expired`, the object just written is
 * deleted, because the cleanup of that row may already have listed its prefix for the last time.
 */
async function dropLateObject(
  stores: Stores,
  db: D1Database,
  row: DerivativeRow,
  objectKey: string,
): Promise<void> {
  const now = await getDerivative(db, row.key);
  if (now !== null && (now.state === "failed" || now.state === "expired")) {
    await stores.derivatives.delete(objectKey);
  }
}

/** `derivative.json`: what the derivative is, so it never stands without saying what it was made from. */
async function describe(
  stores: Stores,
  db: D1Database,
  row: DerivativeRow,
  files: ProductFile[],
): Promise<string | null> {
  const recipe = findRecipe(row.recipe);
  if (recipe === null) return null;
  const wanted = recipeRequiredOutputs(recipe);
  const recordDoc = await readDoc(
    stores.results,
    resultsOutputKey(row.job_id, wanted.record),
    anyJson,
    RECORD_READ_MAX_BYTES,
  );
  if (recordDoc.kind !== "ok") return null;
  const stated = asObject(asObject(asObject(recordDoc.value)?.extensions)?.nemar)?.process;
  const processBlock =
    asObject(stated) !== null && JSON.stringify(stated).length <= PROCESS_BLOCK_MAX_BYTES
      ? stated
      : null;
  // The version DOI is read through the repository's one rule (`VERSION_DOI_SQL`, which withholds it from an
  // anonymous dataset: its identifier is reserved and does not resolve), never by hand. The description is
  // an administrator's, but a citation that names an unresolvable identifier would be wrong all the same.
  const versionRow = await db
    .prepare(
      `SELECT ${VERSION_DOI_SQL} FROM dataset_versions dv JOIN datasets d ON d.dataset_id = dv.dataset_id
        WHERE dv.dataset_id = ?1 AND ${VERSION_TAG_SQL("dv.version")} = ?2
        ORDER BY dv.id ASC LIMIT 1`,
    )
    .bind(row.dataset_id, row.version)
    .first<{ doi: string | null }>();
  const doi =
    typeof versionRow?.doi === "string" && /^10\.[0-9]{4,9}\/[!-~]{1,200}$/.test(versionRow.doi)
      ? versionRow.doi
      : null;
  const fields: DerivativeKeyFields = {
    dataset: row.dataset_id,
    version: row.version,
    recipe: row.recipe,
    recipe_version: row.recipe_version,
    engine: row.engine,
    input: row.input,
    profile: row.profile,
    input_digest: row.input_digest,
    ...(row.serving_index === null ? {} : { serving_index: row.serving_index }),
  };
  const citation = `Derived from ${row.dataset_id} version ${row.version}${
    doi === null ? "" : ` (DOI ${doi})`
  } by NEMAR's ${row.recipe} ${row.recipe_version}.`;
  const description: Record<string, unknown> = {
    format: DERIVATIVE_DESCRIPTION_FORMAT,
    key_text: derivativeKeyText(fields),
    key: row.key,
    GeneratedBy: {
      recipe: row.recipe,
      recipe_version: row.recipe_version,
      engine: row.engine,
      image_digest: row.image_digest,
      job_id: row.job_id,
      process: processBlock,
    },
    SourceDatasets: [{ id: row.dataset_id, version: row.version, doi }],
    Profile: row.profile,
    ...(row.profile === "serving" ? { Description: SERVING_PROFILE_SENTENCE } : {}),
    Citation: citation,
    // A partial derivative (ADR 0123, amendment 2026-12-04) says so, and how many stores it lacks; which ones
    // and why are in the recipe's record, `stores_unread_rows`.
    ...(row.unread_stores === null ? {} : { Partial: { unread_stores: row.unread_stores } }),
    files: files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })),
  };
  return `${JSON.stringify(description, null, 2)}\n`;
}

/**
 * Copy a copying row's files within the budget, each checked, and store it when all are in and described. No
 * object is started after the budget's object deadline (`end.deadline` then says so).
 */
async function copyRow(
  stores: Stores,
  db: D1Database,
  row: DerivativeRow,
  budgets: Budgets,
  counts: DerivativeSyncCounts,
  end: PassEnd,
): Promise<void> {
  // The row's turn: refused rows are worked on by the longest wait.
  await db.prepare(TOUCH_ROW_SQL).bind(row.key).run();
  const product = await readProductFiles(stores.results, row.job_id);
  if (product.kind !== "ok") return failRow(stores, db, row, "source_missing", budgets, counts);
  const files = product.files;
  if (files.length !== row.object_count) {
    return failRow(stores, db, row, "copy_mismatch", budgets, counts);
  }
  let copied = row.copied;
  while (copied < files.length && budgets.copies.left > 0) {
    if (past(budgets.objectDeadline)) {
      end.deadline = true;
      return;
    }
    const file = files[copied] as ProductFile;
    const sourceKey = resultsOutputKey(row.job_id, file.source);
    const targetKey = objectKeyOf(row.key, file.path);
    const source = await stores.results.head(sourceKey);
    if (!source) return failRow(stores, db, row, "source_missing", budgets, counts);
    // The platform verified the declared sizes when the job ended; a source that no longer says so is not copied.
    if (source.size !== file.size) {
      return failRow(stores, db, row, "copy_mismatch", budgets, counts);
    }
    try {
      await copyObject(
        stores.s3,
        { bucket: "results", key: sourceKey },
        { bucket: "derivatives", key: targetKey },
      );
    } catch (err) {
      // Any other throw, a signing error among them, is the row's catch's (`threw`).
      if (!(err instanceof ComputeS3Error) || err.code !== "copy_failed") throw err;
      // The code and the HTTP status of the refusal: the message holds no key and no secret.
      console.error(
        `[compute-derivatives] copy_failed key=${row.key.slice(0, 12)} code=${err.code}${
          err.status === undefined ? "" : ` status=${err.status}`
        }`,
      );
      const cause = endpointCause(err.status);
      if (cause !== null) return endpointRefused(db, row, cause, counts, end);
      return objectRefused(stores, db, row, `http_${err.status as number}`, budgets, counts);
    }
    budgets.copies.left--;
    const target = await stores.derivatives.head(targetKey);
    if (!target) {
      // A copy the interface accepted that the binding cannot see: the binding and the bucket name do not
      // name one bucket, or the store is slow to show it. That is the endpoint's, not a bad copy: the row is
      // never failed for it, and the pass stops.
      console.error(`[compute-derivatives] target_missing key=${row.key.slice(0, 12)}`);
      return endpointRefused(db, row, "target_missing", counts, end);
    }
    if (target.size !== source.size || target.etag !== source.etag) {
      return failRow(stores, db, row, "copy_mismatch", budgets, counts);
    }
    const advanced = await db.prepare(ADVANCE_COPIED_SQL).bind(row.key, copied).run();
    if ((advanced.meta?.changes ?? 0) === 0) {
      // Another call, or an expiry, or a dataset's deletion, took the row: this call stops on it, and an object
      // it just wrote under a row that has ended is not left behind.
      await dropLateObject(stores, db, row, targetKey);
      return;
    }
    copied++;
    counts.copied++;
  }
  if (copied < files.length) return;
  const text = await describe(stores, db, row, files);
  if (text === null) return failRow(stores, db, row, "source_missing", budgets, counts);
  const descriptionKey = objectKeyOf(row.key, DERIVATIVE_DESCRIPTION_FILE);
  await stores.derivatives.put(descriptionKey, text, {
    httpMetadata: { contentType: "application/json" },
  });
  const stored = await db.prepare(STORE_ROW_SQL).bind(row.key).run();
  if ((stored.meta?.changes ?? 0) > 0) counts.stored++;
  else await dropLateObject(stores, db, row, descriptionKey);
}

export interface DerivativeSyncOptions {
  /** Objects copied at most this call. Default 100, at most `DERIVATIVE_MAX_OBJECTS`. */
  maxObjects?: number;
  /** Keys deleted at most this call, a budget of its own. Default and most `DERIVATIVE_DELETE_KEYS_PER_CALL`. */
  maxDeletes?: number;
  /** Stamps examined at most this call. Default and most `DERIVATIVE_STAMPS_PER_CALL`. */
  maxStamps?: number;
  /** Copying rows worked on at most this call. Default `DERIVATIVE_ROWS_PER_CLEANUP`, at most `DERIVATIVE_COPY_ROWS_PER_CALL`. */
  maxRows?: number;
  /**
   * False for the storing pass (`runComputeDerivativesStoreCron`): no expiry, no cleanup of failed or expired rows
   * and no checkpoint-map fill, which stay the daily pass's; a row that fails during the pass has one batch of its
   * own objects deleted and nothing else. Default true.
   */
  retention?: boolean;
  /** Epoch milliseconds after which no stamp is examined for keying. Default none. */
  stampDeadline?: number;
  /** Epoch milliseconds after which no object is copied and no further row is started. Default none. */
  objectDeadline?: number;
}

/** A pass as the storing pass reads it: the counts every caller gets, and why it ended early, if it did. */
export interface DerivativePass {
  result: DerivativeSyncResult;
  /** A deadline of the options was reached with work left: not a failure, the next pass goes on. */
  deadline: boolean;
  /** The transient cause D1 refused a statement with, which stopped the pass; null when none did. */
  d1: D1Cause | null;
  /** The endpoint's refusal (or a throw) that stopped the copying, by its word; null when none did. */
  s3: RetryCause | null;
}

/** A requested bound as a whole number from 1 to `most`, the default when none was asked for. */
const bounded = (requested: number | undefined, fallback: number, most: number): number => {
  const value = requested ?? fallback;
  return Math.max(1, Math.min(most, Number.isFinite(value) ? Math.floor(value) : 1));
};

/**
 * One bounded pass over the store: mark what is due `expired` and delete the objects of failed and expired rows,
 * decide the stamps that have no derivative (a row for each keyable one), copy, and resolve the `stored`
 * checkpoint of the runs whose derivative is decided. Nothing here throws for a stamp or a row: each is handled
 * in its own try and counted. With the store dark it answers
 * `{ available: false }` and writes nothing. The daily pass, an administrator's sync and the storing pass all
 * run this one function (`runDerivativePass`), and all get its rule for a briefly unavailable D1; the counts are
 * the whole answer here, and their keys do not change with that rule.
 */
export async function syncDerivatives(
  env: Bindings,
  options: DerivativeSyncOptions = {},
): Promise<DerivativeSyncResult> {
  return (await runDerivativePass(env, options)).result;
}

/**
 * {@link syncDerivatives} with what a pass alone knows beside its counts: whether a deadline ended it, and the
 * transient cause D1 stopped it with. A pass that D1 stops starts no further stamp or row and does not resolve
 * the `stored` checkpoints: the database has just refused it, and the next pass meets everything as it was.
 */
export async function runDerivativePass(
  env: Bindings,
  options: DerivativeSyncOptions = {},
): Promise<DerivativePass> {
  const stores = storesOf(env);
  const end: PassEnd = { deadline: false, d1: null, s3: null };
  if (stores === null) return { result: { available: false }, ...end };
  const budgets: Budgets = {
    copies: {
      left: bounded(options.maxObjects, DERIVATIVE_DEFAULT_MAX_OBJECTS, DERIVATIVE_MAX_OBJECTS),
    },
    deletes: {
      left: bounded(
        options.maxDeletes,
        DERIVATIVE_DELETE_KEYS_PER_CALL,
        DERIVATIVE_DELETE_KEYS_PER_CALL,
      ),
    },
    cleanup: options.retention === false ? "own" : "all",
    stampDeadline: options.stampDeadline,
    objectDeadline: options.objectDeadline,
  };
  const db = env.DB;
  const counts = emptyCounts();
  const ended = (): DerivativePass => ({ result: { available: true, ...counts }, ...end });
  const maxStamps = bounded(
    options.maxStamps,
    DERIVATIVE_STAMPS_PER_CALL,
    DERIVATIVE_STAMPS_PER_CALL,
  );
  const retention = options.retention !== false;
  const maxRows = bounded(
    options.maxRows,
    DERIVATIVE_ROWS_PER_CLEANUP,
    DERIVATIVE_COPY_ROWS_PER_CALL,
  );

  // 1. What is due goes: the date passes (or the dataset was deleted), the row stays. Deleting has a budget
  //    of its own, so a large expiry cannot take the copies' turn.
  if (retention) {
    try {
      const due = await db.prepare(EXPIRE_DUE_SQL).run();
      counts.expired = due.meta?.changes ?? 0;
      await cleanRows(stores, db, budgets.deletes, counts);
    } catch (err) {
      if (stoppedByD1(err, "expire", counts, end)) return ended();
      console.error(`[compute-derivatives] expire_failed error=${errorName(err)}`);
      counts.errored++;
    }

    // 1a. Stamps held back by a cleanup that has taken too long are said, at warning level.
    try {
      const waiting = await db
        .prepare(RESTORE_WAITING_SQL)
        .first<{ stamps: number; days: number | null }>();
      if (waiting !== null && waiting.stamps > 0) {
        console.warn(
          `[compute-derivatives] restore_waiting stamps=${waiting.stamps} oldest_days=${waiting.days ?? 0}`,
        );
      }
    } catch (err) {
      if (stoppedByD1(err, "restore_waiting", counts, end)) return ended();
      console.error(`[compute-derivatives] restore_waiting_failed error=${errorName(err)}`);
      counts.errored++;
    }

    // 1b. A row made before migration 0160 has no checkpoint map: one whose recipe version the registry still
    //     holds gets that version's map, so its recordings' outcomes are read after the registry moves on.
    try {
      let filled = 0;
      for (const recipe of COMPUTE_RECIPES) {
        const map = checkpointMapOf(recipe.name, recipe.version);
        if (map === null) continue;
        const done = await db
          .prepare(FILL_CHECKPOINT_MAP_SQL)
          .bind(map, recipe.name, recipe.version)
          .run();
        filled += done.meta?.changes ?? 0;
      }
      if (filled > 0) console.log(`[compute-derivatives] checkpoint_maps_filled rows=${filled}`);
    } catch (err) {
      if (stoppedByD1(err, "checkpoint_map", counts, end)) return ended();
      console.error(`[compute-derivatives] checkpoint_map_fill_failed error=${errorName(err)}`);
      counts.errored++;
    }
  }

  // 2. The stamps that have no derivative are decided, and a keyable one gets its row.
  try {
    await keyNewStamps(env, stores, db, counts, maxStamps, budgets.stampDeadline, end);
  } catch (err) {
    if (stoppedByD1(err, "scan", counts, end)) return ended();
    console.error(`[compute-derivatives] scan_failed error=${errorName(err)}`);
    counts.errored++;
  }
  if (end.d1 !== null) return ended();

  // 3. Rows copy, oldest first (a current recipe version's before any other, a refused row last), with what is
  //    left of the copy budget and of the time. A refusal that may be the endpoint's ends the copying: no
  //    further row is worked on in this pass.
  try {
    const rows = (
      await db
        .prepare(COPYING_ROWS_SQL)
        .bind(maxRows, ...currentRecipePairs())
        .all<DerivativeRow>()
    ).results;
    for (const row of rows) {
      if (budgets.copies.left < 1) break;
      // A row is not given its turn when no object of it could be copied: it keeps its place in the order.
      if (past(budgets.objectDeadline)) {
        end.deadline = true;
        break;
      }
      try {
        await copyRow(stores, db, row, budgets, counts, end);
      } catch (err) {
        // D1 briefly unavailable: the pass stops here, and the row is left as it was (no failed turn).
        if (stoppedByD1(err, "row", counts, end)) return ended();
        console.error(
          `[compute-derivatives] row_failed key=${row.key.slice(0, 12)} error=${errorName(err)}`,
        );
        counts.errored++;
        // A throw may be the endpoint's (a bucket that could not be read): no turn is counted, the row says
        // since when, and the copying stops.
        if (end.s3 === null) {
          counts.later++;
          end.s3 = "threw";
        }
        await db
          .prepare(NOTE_ENDPOINT_REFUSAL_SQL)
          .bind(row.key, end.s3)
          .run()
          .catch(() => undefined);
      }
      if (end.s3 !== null) break;
    }
  } catch (err) {
    if (stoppedByD1(err, "copy_scan", counts, end)) return ended();
    console.error(`[compute-derivatives] copy_scan_failed error=${errorName(err)}`);
    counts.errored++;
  }

  // 4. Each run whose derivative is now decided (a skip logged, a row stored, failed or expired) has its `stored`
  //    checkpoint resolved now, as many as this pass can have decided, so the grid, the coverage and a run's
  //    detail (which never sync) read the decision at once; the stamp sync resolves any left over. It never
  //    throws: a row that cannot be resolved is logged and counted by it.
  const stored = await resolveDecidedStored(db, maxStamps + maxRows);
  counts.errored += stored.errored;
  return ended();
}

/**
 * The daily call: production only (it refuses anywhere else by itself, and the cron places it in the
 * production block too), one `syncDerivatives` with the default budget. Null when it did not run.
 */
export async function runComputeDerivativesCron(
  env: Bindings,
): Promise<DerivativeSyncResult | null> {
  if (!isExactProduction(env)) return null;
  const result = await syncDerivatives(env, { maxObjects: DERIVATIVE_DEFAULT_MAX_OBJECTS });
  return result.available ? result : null;
}

/** What one storing pass did, as its branch of `scheduled()` logs it. */
export interface DerivativeStorePass {
  /** The store's own counts, as every sync answers them. */
  counts: DerivativeSyncCounts;
  /** Open stamps the stamp sync ended, `succeeded` or `failed`. */
  synced: number;
  /** Faults of the stamp sync: a stamp or a reconciliation that threw, or the sync itself. */
  sync_errored: number;
  /** How long the pass took, in milliseconds. */
  elapsed_ms: number;
  /** Copying rows left after the pass and the objects they lack; null when the backlog could not be read. */
  pending_rows: number | null;
  pending_objects: number | null;
  /** The age of the oldest pending row in minutes; null with none, or when the backlog could not be read. */
  oldest_minutes: number | null;
  /** A deadline ended the keying or the copying with work left: not a failure. */
  deadline: boolean;
  /** The transient cause D1 stopped the pass with, or null. */
  d1: D1Cause | null;
  /** The endpoint's refusal (or a throw) that stopped the copying, by its word, or null. */
  s3: RetryCause | null;
}

/**
 * The storing pass (ADR 0148 decision 9, as amended): an invocation of its own every minute
 * (`DERIVATIVE_STORE_CRON`), so a finished job's product is keyed within two minutes and a large product is
 * copied at the rate one invocation allows, with no command and no share of another job's allowances. In order:
 *  1. `syncPipelineStamps` for at most `DERIVATIVE_STORE_SYNC_STAMPS` open stamps, which until now only an
 *     administrator's read or dispatch ran in production: a finished job's stamp becomes `succeeded` here. It
 *     reads and writes D1 and the results bucket only (no mail, no GitHub, no dispatch). A fault in it is logged
 *     and counted and never stops the rest, but for a throw D1 calls transient, which stops the pass;
 *  2. one pass of the store (`runDerivativePass`): at most `DERIVATIVE_STORE_STAMPS` stamps keyed, none started
 *     after `DERIVATIVE_STORE_STAMP_DEADLINE_MS`; at most `DERIVATIVE_STORE_ROWS` copying rows and
 *     `DERIVATIVE_STORE_MAX_OBJECTS` objects, none started after `DERIVATIVE_STORE_OBJECT_DEADLINE_MS`. No
 *     expiry, no cleanup of ended rows and no checkpoint-map fill, which stay the daily pass's; a row it ends
 *     `failed` keeps its objects for the daily pass to delete after the hold;
 *  3. one read of what is left to copy, and a warning when the oldest pending row is older than
 *     `DERIVATIVE_BACKLOG_WARN_MINUTES`. A pass the endpoint stopped (`s3`) still reads it.
 * Production only: it answers null outside exact production before anything is read (the branch places it in the
 * production guard too), and null where the store is dark. Everywhere else it resolves with what it found, an
 * idle pass and a stopped pass included; what it met is in its line. A pass D1 stopped returns before the
 * backlog read, so it never emits `store_backlog`: its line's `d1` says so, and `runDerivativeStoreJob` leaves
 * the job's ledger row as it was, so a store stalled for 91 minutes reads `late`. `startedAt` is when the pass
 * began, for its two deadlines.
 */
export async function runComputeDerivativesStoreCron(
  env: Bindings,
  startedAt: number = Date.now(),
): Promise<DerivativeStorePass | null> {
  if (!isExactProduction(env)) return null;
  if (storesOf(env) === null) return null;
  const pass: DerivativeStorePass = {
    counts: emptyCounts(),
    synced: 0,
    sync_errored: 0,
    elapsed_ms: 0,
    pending_rows: null,
    pending_objects: null,
    oldest_minutes: null,
    deadline: false,
    d1: null,
    s3: null,
  };
  const finish = (): DerivativeStorePass => {
    pass.elapsed_ms = Math.max(0, Date.now() - startedAt);
    return pass;
  };

  try {
    const synced = await syncPipelineStamps(env, DERIVATIVE_STORE_SYNC_STAMPS);
    pass.synced = synced.succeeded + synced.failed;
    pass.sync_errored = synced.errored + synced.reconcile_errored;
  } catch (err) {
    if (stoppedByD1(err, "stamp_sync", pass.counts, pass)) return finish();
    console.error(`[compute-derivatives] stamp_sync_failed error=${errorName(err)}`);
    pass.sync_errored++;
  }

  const ran = await runDerivativePass(env, {
    maxObjects: DERIVATIVE_STORE_MAX_OBJECTS,
    maxStamps: DERIVATIVE_STORE_STAMPS,
    maxRows: DERIVATIVE_STORE_ROWS,
    retention: false,
    stampDeadline: startedAt + DERIVATIVE_STORE_STAMP_DEADLINE_MS,
    objectDeadline: startedAt + DERIVATIVE_STORE_OBJECT_DEADLINE_MS,
  });
  if (!ran.result.available) return null;
  const { available: _available, ...counts } = ran.result;
  pass.counts = counts;
  pass.deadline = ran.deadline;
  pass.d1 = ran.d1;
  pass.s3 = ran.s3;
  if (pass.d1 !== null) return finish();

  try {
    const backlog = await env.DB.prepare(STORE_BACKLOG_SQL).first<{
      pending_rows: number;
      pending_objects: number;
      oldest_minutes: number | null;
    }>();
    pass.pending_rows = backlog?.pending_rows ?? 0;
    pass.pending_objects = backlog?.pending_objects ?? 0;
    pass.oldest_minutes = backlog?.oldest_minutes ?? null;
    if (pass.oldest_minutes !== null && pass.oldest_minutes > DERIVATIVE_BACKLOG_WARN_MINUTES) {
      console.warn(
        `[compute-derivatives] store_backlog rows=${pass.pending_rows} objects=${pass.pending_objects} oldest_minutes=${pass.oldest_minutes}`,
      );
    }
  } catch (err) {
    if (!stoppedByD1(err, "backlog", pass.counts, pass)) {
      console.error(`[compute-derivatives] backlog_read_failed error=${errorName(err)}`);
      pass.counts.errored++;
    }
  }
  return finish();
}

/**
 * A pass that had work and made no progress: nothing copied, stored or failed, and either a stop (D1's or the
 * endpoint's) or a row still pending.
 */
export const derivativeStoreStalled = (pass: DerivativeStorePass): boolean =>
  pass.counts.copied + pass.counts.stored + pass.counts.failed === 0 &&
  (pass.d1 !== null || pass.s3 !== null || (pass.pending_rows ?? 0) > 0);

/**
 * The storing pass as `scheduled()` runs it under its heartbeat (ADR 0161, amended 2026-12-05): the pass, its
 * one log line, and `BEAT_SKIPPED` for a stalled pass (`derivativeStoreStalled`), which leaves the job's ledger
 * row as it was. So after 91 minutes of passes with work and no progress (the job's minute and its grace) the
 * daily check reads the job `late` on its tracking issue. A stall is never reported `failed`: one D1 refusal at
 * the moment of the check would open the issue. An idle pass and a pass that made progress report `ok`.
 */
export async function runDerivativeStoreJob(
  env: Bindings,
  startedAt: number = Date.now(),
): Promise<DerivativeStorePass | typeof BEAT_SKIPPED | null> {
  const pass = await runComputeDerivativesStoreCron(env, startedAt);
  if (pass === null) return null;
  const log = derivativesLogLine(pass, "store");
  if (log?.level === "error") console.error(log.line);
  else if (log) console.log(log.line);
  return derivativeStoreStalled(pass) ? BEAT_SKIPPED : pass;
}

const unkeyableOf = (counts: DerivativeSyncCounts): number =>
  Object.values(counts.derivative_unkeyable).reduce((a, b) => a + (b ?? 0), 0);

/** What a pass did, as one number: 0 for a pass that changed and met nothing. */
const activityOf = (counts: DerivativeSyncCounts): number =>
  counts.created +
  counts.restored +
  counts.duplicate +
  unkeyableOf(counts) +
  counts.copied +
  counts.stored +
  counts.failed +
  counts.expired +
  counts.deleted +
  counts.later +
  counts.errored;

const countsLine = (
  pass: "store" | "daily",
  counts: DerivativeSyncCounts,
  errored: number,
): string =>
  `[compute-derivatives] pass=${pass} examined=${counts.examined} created=${counts.created} restored=${counts.restored} duplicate=${counts.duplicate} ` +
  `unkeyable=${unkeyableOf(counts)} copied=${counts.copied} stored=${counts.stored} failed=${counts.failed} ` +
  `expired=${counts.expired} deleted=${counts.deleted} later=${counts.later} errored=${errored}`;

/**
 * The one log line of a pass: which pass (`store` or `daily`) and counts, never a key or a path. The daily pass
 * writes it only when something happened. The storing pass writes it when it did anything or a row is still
 * pending (so a backlog shows its rate every minute), and adds how long it took, the stamps the sync ended, what
 * is left (`unknown` when the backlog was not read), whether a deadline ended it, the cause D1 stopped it with
 * and the word of the endpoint's refusal that stopped its copying (`none` otherwise); its `errored` includes the
 * stamp sync's faults.
 */
export function derivativesLogLine(
  result: DerivativeSyncResult,
  pass: "daily",
): { level: "error" | "log"; line: string } | null;
export function derivativesLogLine(
  result: DerivativeStorePass,
  pass: "store",
): { level: "error" | "log"; line: string } | null;
export function derivativesLogLine(
  result: DerivativeSyncResult | DerivativeStorePass,
  pass: "store" | "daily",
): { level: "error" | "log"; line: string } | null {
  if ("counts" in result) {
    const errored = result.counts.errored + result.sync_errored;
    const active =
      activityOf(result.counts) +
      result.sync_errored +
      result.synced +
      (result.pending_rows ?? 0) +
      (result.deadline ? 1 : 0) +
      (result.d1 === null ? 0 : 1) +
      (result.s3 === null ? 0 : 1);
    if (active === 0) return null;
    return {
      level: errored > 0 ? "error" : "log",
      line:
        `${countsLine("store", result.counts, errored)} elapsed_ms=${result.elapsed_ms} synced=${result.synced} ` +
        `pending_rows=${result.pending_rows ?? "unknown"} pending_objects=${result.pending_objects ?? "unknown"} ` +
        `deadline=${result.deadline ? 1 : 0} d1=${result.d1 ?? "none"} s3=${result.s3 ?? "none"}`,
    };
  }
  if (!result.available || activityOf(result) === 0) return null;
  return {
    level: result.errored > 0 ? "error" : "log",
    line: countsLine(pass, result, result.errored),
  };
}

// --- Reading -------------------------------------------------------------------------------------------------------

/** The most rows a listing returns. */
export const DERIVATIVE_LIST_MAX = 200;

/** A dataset's derivatives (or every one), newest first. */
export async function listDerivatives(
  db: D1Database,
  filter: { dataset?: string; limit?: number },
): Promise<DerivativeRow[]> {
  const limit = Math.min(DERIVATIVE_LIST_MAX, Math.max(1, filter.limit ?? 50));
  const statement =
    filter.dataset === undefined
      ? db
          .prepare(
            `SELECT ${DERIVATIVE_COLUMNS} FROM compute_derivatives ORDER BY created_at DESC, key ASC LIMIT ?1`,
          )
          .bind(limit)
      : db
          .prepare(
            `SELECT ${DERIVATIVE_COLUMNS} FROM compute_derivatives WHERE dataset_id = ?1
              ORDER BY created_at DESC, key ASC LIMIT ?2`,
          )
          .bind(filter.dataset, limit);
  return (await statement.all<DerivativeRow>()).results;
}

export async function getDerivative(db: D1Database, key: string): Promise<DerivativeRow | null> {
  return db.prepare(BY_KEY_SQL).bind(key).first<DerivativeRow>();
}

/**
 * One derivative as an administrator reads it: its row and, when it is stored, its description (`derivative.json`
 * parsed). A description that cannot be read is `null`, and nothing else of the bucket is ever returned.
 */
export async function getDerivativeView(
  env: Bindings,
  key: string,
): Promise<{ row: DerivativeRow; description: unknown } | null> {
  const row = await getDerivative(env.DB, key);
  if (row === null) return null;
  let description: unknown = null;
  if (row.state === "stored" && env.COMPUTE_DERIVATIVES) {
    try {
      const object = await env.COMPUTE_DERIVATIVES.get(
        objectKeyOf(row.key, DERIVATIVE_DESCRIPTION_FILE),
      );
      if (object) description = JSON.parse(await object.text());
    } catch (err) {
      // The row is still answered; the description is null, and why is logged (the error's name, never a key).
      console.error(
        `[compute-derivatives] description_unreadable key=${row.key.slice(0, 12)} error=${errorName(err)}`,
      );
      description = null;
    }
  }
  return { row, description };
}

// --- Promotion -----------------------------------------------------------------------------------------------------

/** The most ancestors a promotion follows through `parent_key` (a chain longer than this, or a loop, is refused). */
export const DERIVATIVE_PARENT_CHAIN_MAX = 8;

/** Why a child's promotion is refused for its parent, one fixed word each (ADR 0148 decision 11). */
export const PARENT_PROMOTION_REFUSALS = [
  "parent_missing",
  "parent_not_stored",
  "parent_expired",
  "parent_ineligible",
  "parent_chain_invalid",
] as const;

export type ParentPromotionRefusal = (typeof PARENT_PROMOTION_REFUSALS)[number];

export type PromoteResult =
  | { ok: true; row: DerivativeRow; parents: string[] }
  | {
      ok: false;
      code:
        | "derivatives_unavailable"
        | "owner_only"
        | "derivative_not_found"
        | "not_promotable"
        | "partial_supersedes_whole";
    }
  | {
      ok: false;
      code: "parent_not_promotable";
      reason: ParentPromotionRefusal;
      parent_key: string;
    };

/** A row as the promotion reads it: its row, whether its date has passed, and whether its dataset is live. */
type Ancestor = DerivativeRow & { due: number; live: number };

const ancestorSql = (eligible: string): string => `SELECT ${DERIVATIVE_COLUMNS},
    (expires_at IS NOT NULL AND expires_at <= datetime('now')) AS due,
    EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = compute_derivatives.dataset_id AND ${eligible}) AS live
  FROM compute_derivatives WHERE key = ?1`;

/** Whether row `alias`'s dataset passes the eligibility predicate. */
const liveOf = (alias: string, eligible: string): string =>
  `EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = ${alias}.dataset_id AND ${eligible})`;

/**
 * THE WHOLE PROMOTION HOLDS, as a condition every ancestor's statement carries, so the batch is all or nothing:
 * the child (`?2`) still stands where it was read (the class it is raised from, stored, not due, its dataset
 * live), and every ancestor (from `?3`) is stored, not due and live. Evaluated inside the batch's one
 * transaction: a row that moved after the read leaves every statement of the batch matching nothing.
 */
const promotionHoldsSql = (
  count: number,
  to: "catalog" | "published",
  eligible: string,
  guardPartial = false,
): string => {
  const childDate =
    to === "catalog"
      ? "c.expires_at > datetime('now')"
      : "(c.expires_at IS NULL OR c.expires_at > datetime('now'))";
  const child = `EXISTS (SELECT 1 FROM compute_derivatives c WHERE c.key = ?2
       AND c.retention = '${to === "catalog" ? "canary" : "catalog"}' AND c.state = 'stored'
       AND ${childDate} AND ${liveOf("c", eligible)}${guardPartial ? ` AND ${partialGuardSql("c")}` : ""})`;
  const ancestors = Array.from(
    { length: count },
    (_, i) => `EXISTS (SELECT 1 FROM compute_derivatives a WHERE a.key = ?${i + 3}
       AND a.state = 'stored' AND (a.expires_at IS NULL OR a.expires_at > datetime('now'))
       AND ${liveOf("a", eligible)})`,
  );
  return [child, ...ancestors].map((t) => `AND ${t}`).join("\n   ");
};

/**
 * Raise an ancestor to `catalog` (from `canary`, or a `catalog` row's date cleared, so it is kept as long as
 * the child) or to `published` (from `canary` or `catalog`), only while the whole promotion holds. `?1` the
 * ancestor, `?2` the child, `?3` on every ancestor.
 */
const raiseAncestorSql = (
  count: number,
  to: "catalog" | "published",
  eligible: string,
  guardPartial = false,
): string => `UPDATE compute_derivatives SET retention = '${to}', expires_at = NULL
 WHERE key = ?1 AND retention IN ('canary', 'catalog') AND state = 'stored'
   ${guardPartial ? `AND (retention <> 'canary' OR ${partialGuardSql("compute_derivatives")})` : ""}
   ${promotionHoldsSql(count, to, eligible, guardPartial)}`;

/**
 * The child's promotion holds only if every ancestor now stands at the target class or above, stored and with no
 * date, after the ancestors' statements in the same batch. Ancestor keys from `?2`.
 */
const ancestorsRaisedSql = (count: number, to: "catalog" | "published"): string =>
  Array.from(
    { length: count },
    (_, i) => `AND EXISTS (SELECT 1 FROM compute_derivatives p WHERE p.key = ?${i + 2}
       AND p.state = 'stored' AND p.expires_at IS NULL
       AND p.retention IN (${to === "catalog" ? "'catalog', 'published'" : "'published'"}))`,
  ).join("\n   ");

/**
 * The ancestors of a row through `parent_key`, nearest first, or the refusal of the first that cannot be raised:
 * missing (`parent_missing`), expired or due (`parent_expired`), failed or still copying (`parent_not_stored`),
 * its dataset gone or no longer eligible (`parent_ineligible`), or a loop or a chain past
 * {@link DERIVATIVE_PARENT_CHAIN_MAX} (`parent_chain_invalid`).
 */
async function ancestorsOf(
  db: D1Database,
  eligible: string,
  child: DerivativeRow,
): Promise<
  { ok: true; ancestors: Ancestor[] } | { ok: false; reason: ParentPromotionRefusal; key: string }
> {
  const ancestors: Ancestor[] = [];
  const seen = new Set<string>([child.key]);
  let next = child.parent_key;
  while (next !== null) {
    if (seen.has(next) || ancestors.length >= DERIVATIVE_PARENT_CHAIN_MAX) {
      return { ok: false, reason: "parent_chain_invalid", key: next };
    }
    seen.add(next);
    const row = await db.prepare(ancestorSql(eligible)).bind(next).first<Ancestor>();
    if (row === null) return { ok: false, reason: "parent_missing", key: next };
    if (row.state === "expired" || (row.state === "stored" && row.due === 1)) {
      return { ok: false, reason: "parent_expired", key: next };
    }
    if (row.state !== "stored") return { ok: false, reason: "parent_not_stored", key: next };
    if (row.live !== 1) return { ok: false, reason: "parent_ineligible", key: next };
    ancestors.push(row);
    next = row.parent_key;
  }
  return { ok: true, ancestors };
}

/** Whether an ancestor must be written for a child raised to `to`: below `to`, or at `catalog` with a date. */
const ancestorNeedsRaise = (row: Ancestor, to: "catalog" | "published"): boolean =>
  row.retention !== "published" &&
  (to === "published" || row.retention === "canary" || row.expires_at !== null);

/**
 * Raise a derivative's class, one step, and its ancestors with it (ADR 0148 decision 11).
 *
 * The step: `catalog` (any administrator, only a stored `canary` row not yet due whose dataset is live; every
 * other `catalog` row of its dataset, recipe, input and profile is superseded in the same batch, unless a kept
 * row names it as its parent) or `published` (the OWNER only, only such a `catalog` row). No path lowers a class.
 * THE OWNER RULE IS HERE and nowhere else, before any row is read, so no route can forget it; the audit rows are
 * written in the same batch and only for a row the promotion changed.
 *
 * The parents: a child (an ICA derivative) is kept only with what it was made from, so promoting it raises every
 * ancestor its `parent_key` chain names to at least the child's new class, with no date (an ancestor already at
 * that class or above keeps its class; none is ever lowered), each audited, and an ancestor raised to `catalog`
 * supersedes the other `catalog` rows of its own dataset, recipe, input and profile. ALL OR NOTHING: the child is
 * read first (a child past its date or of a dataset no longer eligible is refused `not_promotable`), then every
 * ancestor (one that cannot be raised refuses the child `parent_not_promotable`, with the word and the ancestor's
 * key), and every statement of the one batch carries the condition that the whole promotion still holds, so a
 * row that moves between the reads and the batch leaves the batch writing nothing. Until the dispatcher records
 * parents (card C3) every row's `parent_key` is NULL and the promotion is the child's alone.
 */
/**
 * Whether raising `row` to `catalog` would supersede a WHOLE `catalog` row of its tuple with a partial one
 * (ADR 0123, amendment 2026-12-04): the row lacks stores (`unread_stores`) and a current `catalog` row of the
 * same dataset, recipe, input and profile lacks none. `SUPERSEDE_CATALOG_SQL` would date that row, so public
 * pages would move from a derivative of every store to one of fewer; the promotion asks for that explicitly.
 */
export const PARTIAL_SUPERSEDES_WHOLE_SQL = `SELECT 1 AS found FROM compute_derivatives
 WHERE dataset_id = ?1 AND recipe = ?2 AND input = ?3 AND profile = ?4 AND key <> ?5
   AND retention = 'catalog' AND superseded_at IS NULL AND unread_stores IS NULL LIMIT 1`;

/**
 * The same rule as a condition on row `alias`, evaluated inside the promotion's batch: the row lacks no store, or
 * no current whole `catalog` row of its tuple exists. Added to the child's promotion (and, for a canary ancestor
 * raised to `catalog`, to that ancestor's statement and to the child condition) unless `allowPartial`, so a whole
 * row promoted between the pre-read and the batch makes the batch change nothing: `changes()` is 0, and the
 * supersede and the audit row that follow it write nothing.
 */
export const partialGuardSql = (
  alias: string,
): string => `(${alias}.unread_stores IS NULL OR NOT EXISTS (
     SELECT 1 FROM compute_derivatives w
      WHERE w.dataset_id = ${alias}.dataset_id AND w.recipe = ${alias}.recipe AND w.input = ${alias}.input
        AND w.profile = ${alias}.profile AND w.key <> ${alias}.key AND w.retention = 'catalog'
        AND w.superseded_at IS NULL AND w.unread_stores IS NULL))`;

async function supersedesWhole(
  db: D1Database,
  row: Pick<DerivativeRow, "key" | "dataset_id" | "recipe" | "input" | "profile" | "unread_stores">,
): Promise<boolean> {
  if (row.unread_stores === null) return false;
  const found = await db
    .prepare(PARTIAL_SUPERSEDES_WHOLE_SQL)
    .bind(row.dataset_id, row.recipe, row.input, row.profile, row.key)
    .first<{ found: number }>();
  return found !== null;
}

export async function promoteDerivative(
  env: Bindings,
  input: {
    key: string;
    to: "catalog" | "published";
    userId: number;
    role: string;
    /** Raise a partial derivative even when it supersedes a whole `catalog` one (`partial_supersedes_whole`). */
    allowPartial?: boolean;
  },
): Promise<PromoteResult> {
  if (!derivativesBound(env)) return { ok: false, code: "derivatives_unavailable" };
  if (input.to === "published" && input.role !== "owner") return { ok: false, code: "owner_only" };
  const db = env.DB;
  const eligible = pipelineEligibleSql(env);
  const row = await db.prepare(ancestorSql(eligible)).bind(input.key).first<Ancestor>();
  if (row === null) return { ok: false, code: "derivative_not_found" };
  const from = input.to === "catalog" ? "canary" : "catalog";
  if (row.retention !== from || row.state !== "stored" || row.due === 1 || row.live !== 1) {
    return { ok: false, code: "not_promotable" };
  }
  const chain = await ancestorsOf(db, eligible, row);
  if (!chain.ok) {
    return {
      ok: false,
      code: "parent_not_promotable",
      reason: chain.reason,
      parent_key: chain.key,
    };
  }
  // A partial derivative does not silently replace a whole one: not the promoted row, and not an ancestor this
  // promotion raises from canary to catalog (whose own supersede would date a whole row of its tuple).
  if (input.to === "catalog" && input.allowPartial !== true) {
    const raisedToCatalog = chain.ancestors.filter(
      (a) => a.retention === "canary" && ancestorNeedsRaise(a, input.to),
    );
    for (const candidate of [row, ...raisedToCatalog]) {
      if (await supersedesWhole(db, candidate)) {
        return { ok: false, code: "partial_supersedes_whole" };
      }
    }
  }
  const sql = derivativeSql(env);
  const audit = (key: string, details: Record<string, unknown>) =>
    db.prepare(AUDIT_IF_PREVIOUS_CHANGED_SQL).bind(
      ...auditLogParams({
        userId: input.userId,
        action: DERIVATIVE_PROMOTE_AUDIT_ACTION,
        resourceType: "compute_derivative",
        resourceId: key,
        details: JSON.stringify(details),
      }),
    );
  const keys = chain.ancestors.map((a) => a.key);
  const guardPartial = input.to === "catalog" && input.allowPartial !== true;
  const statements: D1PreparedStatement[] = [];
  const raised: Ancestor[] = [];
  for (const a of chain.ancestors) {
    if (!ancestorNeedsRaise(a, input.to)) continue;
    raised.push(a);
    statements.push(
      db
        .prepare(raiseAncestorSql(keys.length, input.to, eligible, guardPartial))
        .bind(a.key, input.key, ...keys),
      audit(a.key, { from: a.retention, to: input.to, with_child: row.key }),
    );
  }
  const childAt = statements.length;
  statements.push(
    db
      .prepare(
        `${input.to === "catalog" ? sql.promoteCatalog : sql.promotePublished} ${
          guardPartial ? `AND ${partialGuardSql("compute_derivatives")}` : ""
        } ${ancestorsRaisedSql(keys.length, input.to)}`,
      )
      .bind(input.key, ...keys),
    audit(input.key, {
      from,
      to: input.to,
      ...(input.allowPartial === true && row.unread_stores !== null ? { allow_partial: true } : {}),
    }),
  );
  if (input.to === "catalog") {
    statements.push(
      db
        .prepare(SUPERSEDE_CATALOG_SQL)
        .bind(row.dataset_id, row.recipe, row.input, row.profile, row.key),
    );
    for (const a of raised) {
      if (a.retention !== "canary") continue;
      statements.push(
        db
          .prepare(SUPERSEDE_ANCESTOR_SQL)
          .bind(a.dataset_id, a.recipe, a.input, a.profile, a.key, row.key),
      );
    }
  }
  const results = await db.batch(statements);
  const now = await getDerivative(db, input.key);
  if ((results[childAt]?.meta?.changes ?? 0) === 0 || now === null) {
    const wrote = results.slice(0, childAt).some((r) => (r.meta?.changes ?? 0) > 0);
    if (wrote) {
      // Cannot happen while every ancestor statement carries the promotion's condition; said if it ever does.
      console.error(
        `[compute-derivatives] parents_raised_without_child key=${input.key.slice(0, 12)}`,
      );
    }
    if (now === null) return { ok: false, code: "derivative_not_found" };
    // A whole row promoted meanwhile is why the guarded batch changed nothing: say so, not not_promotable.
    if (guardPartial && (await supersedesWhole(db, now))) {
      return { ok: false, code: "partial_supersedes_whole" };
    }
    return { ok: false, code: "not_promotable" };
  }
  return { ok: true, row: now, parents: raised.map((a) => a.key) };
}
