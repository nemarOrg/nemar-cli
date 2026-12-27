/**
 * The age alarm of the direct store (ADR 0175, amendment "a product that waits too long is reported"): how long the
 * finished products that went direct have waited to be stored, by a job of its own on the daily tick.
 *
 * WHY A JOB OF ITS OWN. It reads the tables by its own rule and not by the storing passes' scans, so it sees what they
 * pass over: a finished job whose stamp was never resolved, a stamp held behind a cleanup, a row that makes no
 * progress. And its heartbeat says one thing. The direct pass runs 96 times a day, so a failure it reported would be
 * written over 15 minutes later by the next pass, before the heartbeat check (once a day) had read it.
 *
 * WHAT COUNTS. A product waits from the time its job ended, or from the time its row was made once it has one. After
 * `STORE_AGE_WARN_DAYS` it is counted, and any `waiting` one is logged as an error; after `STORE_AGE_FAIL_DAYS` the job
 * fails, which the heartbeat check reports. Three kinds are counted apart and raise nothing:
 *  - `ineligible`: its dataset does not qualify now, so nothing may store it;
 *  - `superseded`: another version of its recipe is the policy's current release or canary candidate. Its product is
 *    left to expire or to be replaced, by the owner's decision. Until a run is made from a new release nothing of that
 *    recipe is superseded, so a release alone never quiets the alarm;
 *  - `copied`: its product went to the results bucket, and the 30-minute tick copies it, 50 files at a time.
 *
 * THE SWITCH. With `COMPUTE_DERIVATIVES_CRON` not exactly "1" nothing is stored because the owner said so: the count is
 * still logged, `nemar admin compute status` says that storing is off, and the job does not fail.
 *
 * COST. One D1 query a day, and one for each status read.
 */

import type { Bindings } from "../types/bindings";
import { CURRENT_TUPLES_SQL } from "./compute-derivatives";
import { pipelineEligibleSql } from "./compute-pipeline-eligibility";
import { isExactProduction } from "./repull-switches";

/** How long a product waits before it is counted, and logged as an error if it is `waiting`. */
export const STORE_AGE_WARN_DAYS = 3;

/** How long one waits before the job fails. A job's results are kept 30 days by default, so 23 are left to act. */
export const STORE_AGE_FAIL_DAYS = 7;

/** The products that have waited `STORE_AGE_WARN_DAYS` or more, in counts. */
export interface StoreAge {
  /** Whether the owner's switch lets the crons store. */
  storing: boolean;
  /** Direct products that should be stored: those with no row, and those whose row is still copying. */
  unkeyed: number;
  copying: number;
  /** The longest wait among them, in whole days; null when there is none. */
  oldest_days: number | null;
  ineligible: number;
  superseded: number;
  copied: number;
}

/**
 * Every finished product that is neither stored nor decided, by kind. A finished job's stamp counts while it is
 * `dispatched` too, which no pass takes. A row dated to expire is not waiting. `julianday` reads both the times D1
 * writes and a runner's ISO time; a job whose end cannot be read counts from its creation.
 */
export const storeAgeSql = (eligible: string): string => `WITH
  current AS MATERIALIZED (SELECT DISTINCT * FROM (${CURRENT_TUPLES_SQL})),
  waiting AS (
    SELECT s.dataset_id, s.recipe, s.recipe_version, s.engine, 0 AS keyed,
           s.product_signed_until IS NOT NULL AS direct,
           COALESCE(julianday(j.ended_at), julianday(j.created_at)) AS since
      FROM compute_pipeline_stamps s CROSS JOIN compute_jobs j
     WHERE s.state IN ('dispatched', 'succeeded') AND s.derivative_skip IS NULL AND s.product_swept_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM compute_derivatives r WHERE r.stamp_id = s.id)
       AND j.id = s.job_id AND j.state = 'finished'
    UNION ALL
    SELECT r.dataset_id, r.recipe, r.recipe_version, r.engine, 1, r.location IS NULL, julianday(r.created_at)
      FROM compute_derivatives r WHERE r.state = 'copying' AND r.expires_at IS NULL),
  kinds AS (
    SELECT w.keyed, julianday('now') - w.since AS days,
           CASE
             WHEN EXISTS (SELECT 1 FROM current c WHERE c.recipe = w.recipe)
                  AND (w.recipe, w.recipe_version, w.engine) NOT IN (SELECT recipe, recipe_version, engine FROM current)
               THEN 'superseded'
             WHEN NOT w.direct THEN 'copied'
             WHEN NOT EXISTS (SELECT 1 FROM datasets d WHERE d.dataset_id = w.dataset_id AND ${eligible})
               THEN 'ineligible'
             ELSE 'waiting'
           END AS kind
      FROM waiting w WHERE w.since <= julianday('now', '-${STORE_AGE_WARN_DAYS} days'))
  SELECT COUNT(CASE WHEN kind = 'waiting' AND NOT keyed THEN 1 END) AS unkeyed,
         COUNT(CASE WHEN kind = 'waiting' AND keyed THEN 1 END) AS copying,
         CAST(MAX(CASE WHEN kind = 'waiting' THEN days END) AS INTEGER) AS oldest_days,
         COUNT(CASE WHEN kind = 'ineligible' THEN 1 END) AS ineligible,
         COUNT(CASE WHEN kind = 'superseded' THEN 1 END) AS superseded,
         COUNT(CASE WHEN kind = 'copied' THEN 1 END) AS copied
    FROM kinds`;

/** What waits now, in one D1 query. */
export async function readStoreAge(env: Bindings): Promise<StoreAge> {
  const row = await env.DB.prepare(storeAgeSql(pipelineEligibleSql(env))).first<
    Omit<StoreAge, "storing">
  >();
  if (row === null) throw new Error("an aggregate answered no row");
  return { storing: env.COMPUTE_DERIVATIVES_CRON === "1", ...row };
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
      `oldest_days=${age.oldest_days} ineligible=${age.ineligible} superseded=${age.superseded} copied=${age.copied}`,
  );
  if (age.storing && age.oldest_days >= STORE_AGE_FAIL_DAYS) {
    throw new DirectProductsWaiting(`the oldest has waited ${age.oldest_days} days`);
  }
  return age;
}
