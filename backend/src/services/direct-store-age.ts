/**
 * The age alarm of the direct store (ADR 0175, amendment "a product that waits too long is reported"): how long the
 * finished products that went direct have waited to be stored, by a job of its own on the daily tick.
 *
 * WHY A JOB OF ITS OWN. It reads the tables by its own rule and not by the storing passes' scans, so it sees what they
 * pass over: a finished job whose stamp was never resolved, a stamp held behind a cleanup, a row that makes no
 * progress. And its heartbeat says one thing. The direct pass runs 96 times a day, so a failure it reported would be
 * written over 15 minutes later by the next pass, before the heartbeat check (once a day) had read it.
 *
 * WHAT COUNTS. A product waits from the time its job ended, with a row or without one. A row that a later run started
 * again has that run's job, and so its age; a dataset that qualifies again after a long time brings old products, which
 * count until they are stored. After `STORE_AGE_WARN_DAYS` a product is counted, and any `waiting` one is logged as an
 * error; after `STORE_AGE_FAIL_DAYS` the job fails, which the heartbeat check reports. Three kinds are counted apart and
 * raise nothing:
 *  - `ineligible`: its dataset does not qualify now, so nothing may store it;
 *  - `superseded`: the policy's release has a run of its recipe, made from the release's own image, and it is of another
 *    version than those and than the canary candidate's. Its product is left to expire or to be replaced, by the owner's
 *    decision. Nothing is superseded with no release, nor before the release's image has run the recipe, and a
 *    candidate's run never decides it: so neither a promotion alone nor a canary quiets the alarm;
 *  - `copied`: its product went to the results bucket, and the 30-minute tick copies it, 50 files at a time.
 *
 * WHAT IS LOST. A product is no longer waiting once its results have expired: the next pass finds them gone and ends the
 * stamp or the row, and the alarm falls silent. `lost` counts those of the last `STORE_LOST_DAYS` days, of every kind.
 *
 * THE SWITCH. Where the crons do not store because somebody chose so (`COMPUTE_DERIVATIVES_CRON` is not exactly "1",
 * maintenance mode, not production), the count is still logged, `nemar admin compute status` says that storing is off,
 * and the job does not fail. A store that is not configured is no choice: the job fails then as well.
 *
 * COST. One D1 query a day, and one for each status read.
 */

import { DEFAULT_COMPUTE_POLICY } from "../../../shared/contract/compute";
import { maintenanceRefuses } from "../middleware/maintenance";
import type { Bindings } from "../types/bindings";
import { pipelineEligibleSql } from "./compute-pipeline-eligibility";
import { isExactProduction } from "./repull-switches";

/** How long a product waits before it is counted, and logged as an error if it is `waiting`. */
export const STORE_AGE_WARN_DAYS = 3;

/** How long one waits before the job fails. A job's results are kept 30 days by default, so 23 are left to act. */
export const STORE_AGE_FAIL_DAYS = 7;

/** How long a lost product is counted. */
export const STORE_LOST_DAYS = 30;

/** The products that have waited `STORE_AGE_WARN_DAYS` or more, in counts, and those that were lost. */
export interface StoreAge {
  /** Whether the crons store here now. */
  storing: boolean;
  /** Direct products that should be stored: those with no row, and those whose row is still copying. */
  unkeyed: number;
  copying: number;
  /** The one that has waited longest: its days, whole, its dataset and its stamp; null when there is none. */
  oldest_days: number | null;
  oldest_dataset: string | null;
  oldest_stamp: number | null;
  ineligible: number;
  superseded: number;
  copied: number;
  /** Products of every kind that ended, in the last `STORE_LOST_DAYS` days, because their results had expired. */
  lost: number;
}

/**
 * When job `j` ended. `julianday` reads both the times D1 writes and a runner's ISO time. A time it cannot read, or one
 * in the future by more than a clock may be wrong, is replaced by the job's creation.
 */
const ENDED_SQL = `CASE WHEN julianday(j.ended_at) <= julianday('now', '+1 hours') THEN julianday(j.ended_at)
       ELSE julianday(j.created_at) END`;

/** What the store says of a product whose files it could not find: a stamp's skip, or a row's failure. */
const GONE_WORDS =
  "'table_unreadable', 'record_unreadable', 'manifest_unreadable', 'stores_file_unreadable'";

/** That job `j` had ended so long before `at` that its results were gone, by the policy in force. */
const RESULTS_GONE_SQL = (at: string): string =>
  `${at} >= datetime('now', '-${STORE_LOST_DAYS} days')
       AND julianday(${at}) - (${ENDED_SQL}) >= COALESCE((SELECT results_days FROM policy), ${DEFAULT_COMPUTE_POLICY.retention.resultsDays})`;

/**
 * Every finished product that is neither stored nor decided, by kind, and the lost ones. A finished job's stamp counts
 * while it is `dispatched` too, which no pass takes. A row dated to expire is not waiting.
 */
export const storeAgeSql = (eligible: string): string => `WITH
  policy AS MATERIALIZED (
    SELECT json_extract(policy_json, '$.pipelines.release.images.cuda.digest') AS release,
           json_extract(policy_json, '$.pipelines.canary.candidate.digest') AS candidate,
           json_extract(policy_json, '$.retention.resultsDays') AS results_days
      FROM compute_policy ORDER BY version DESC LIMIT 1),
  runs AS MATERIALIZED (
    SELECT DISTINCT c.recipe, c.recipe_version, c.engine, j.image_digest IS p.release AS released
      FROM policy p JOIN compute_jobs j ON j.image_digest IN (p.release, p.candidate)
      JOIN compute_pipeline_stamps c ON c.job_id = j.id),
  waiting AS (
    SELECT s.id AS stamp_id, s.dataset_id, s.recipe, s.recipe_version, s.engine, 0 AS keyed,
           s.product_signed_until IS NOT NULL AS direct, ${ENDED_SQL} AS since
      FROM compute_pipeline_stamps s CROSS JOIN compute_jobs j
     WHERE s.state IN ('dispatched', 'succeeded') AND s.derivative_skip IS NULL AND s.product_swept_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM compute_derivatives r WHERE r.stamp_id = s.id)
       AND j.id = s.job_id AND j.state = 'finished'
    UNION ALL
    SELECT r.stamp_id, r.dataset_id, r.recipe, r.recipe_version, r.engine, 1, r.location IS NULL, ${ENDED_SQL}
      FROM compute_derivatives r CROSS JOIN compute_jobs j
     WHERE r.state = 'copying' AND r.expires_at IS NULL AND j.id = r.job_id),
  kinds AS MATERIALIZED (
    SELECT w.stamp_id, w.dataset_id, w.keyed, julianday('now') - w.since AS days,
           CASE
             WHEN EXISTS (SELECT 1 FROM runs c WHERE c.recipe = w.recipe AND c.released)
                  AND (w.recipe, w.recipe_version, w.engine) NOT IN (SELECT recipe, recipe_version, engine FROM runs)
               THEN 'superseded'
             WHEN NOT w.direct THEN 'copied'
             WHEN NOT EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = w.dataset_id AND ${eligible})
               THEN 'ineligible'
             ELSE 'waiting'
           END AS kind
      FROM waiting w WHERE w.since <= julianday('now', '-${STORE_AGE_WARN_DAYS} days')),
  oldest AS MATERIALIZED (
    SELECT * FROM kinds WHERE kind = 'waiting' ORDER BY days DESC, stamp_id ASC LIMIT 1)
  SELECT COUNT(CASE WHEN kind = 'waiting' AND NOT keyed THEN 1 END) AS unkeyed,
         COUNT(CASE WHEN kind = 'waiting' AND keyed THEN 1 END) AS copying,
         (SELECT CAST(days AS INTEGER) FROM oldest) AS oldest_days,
         (SELECT dataset_id FROM oldest) AS oldest_dataset,
         (SELECT stamp_id FROM oldest) AS oldest_stamp,
         COUNT(CASE WHEN kind = 'ineligible' THEN 1 END) AS ineligible,
         COUNT(CASE WHEN kind = 'superseded' THEN 1 END) AS superseded,
         COUNT(CASE WHEN kind = 'copied' THEN 1 END) AS copied,
         (SELECT COUNT(*) FROM compute_pipeline_stamps s CROSS JOIN compute_jobs j
           WHERE s.derivative_skip IN (${GONE_WORDS}) AND j.id = s.job_id AND ${RESULTS_GONE_SQL("s.derivative_skip_at")})
         + (SELECT COUNT(*) FROM compute_derivatives r CROSS JOIN compute_jobs j
           WHERE r.state = 'failed' AND r.failure = 'source_missing' AND j.id = r.job_id
             AND ${RESULTS_GONE_SQL("r.ended_at")}) AS lost
    FROM kinds`;

/** What waits now, in one D1 query. */
export async function readStoreAge(env: Bindings): Promise<StoreAge> {
  const row = await env.DB.prepare(storeAgeSql(pipelineEligibleSql(env))).first<
    Omit<StoreAge, "storing">
  >();
  if (row === null) throw new Error("an aggregate answered no row");
  const storing =
    isExactProduction(env) &&
    env.COMPUTE_DERIVATIVES_CRON === "1" &&
    !maintenanceRefuses(env.MAINTENANCE_MODE, "write");
  return { storing, ...row };
}

/** The failure of the job: its name is the word the heartbeat ledger keeps. */
export class DirectProductsWaiting extends Error {
  override name = "DirectProductsWaiting";
}

/**
 * The daily look: null outside exact production, where it reads nothing. It logs one error line when a direct product
 * has waited too long, and then, while the storing switch is on, throws when one has waited `STORE_AGE_FAIL_DAYS`.
 */
export async function runDirectStoreAgeCron(env: Bindings): Promise<StoreAge | null> {
  if (!isExactProduction(env)) return null;
  const age = await readStoreAge(env);
  if (age.oldest_days === null) return age;
  console.error(
    `[direct-store-age] storing=${age.storing ? "on" : "off"} unkeyed=${age.unkeyed} copying=${age.copying} ` +
      `oldest_days=${age.oldest_days} oldest_dataset=${age.oldest_dataset} oldest_stamp=${age.oldest_stamp} ineligible=${age.ineligible} superseded=${age.superseded} copied=${age.copied} lost=${age.lost}`,
  );
  if (age.storing && age.oldest_days >= STORE_AGE_FAIL_DAYS) {
    throw new DirectProductsWaiting(`the oldest has waited ${age.oldest_days} days`);
  }
  return age;
}
