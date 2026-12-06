/**
 * A mirror's content-recovery report and the gap its finalize recorded (ADR 0164, #2868): the
 * D1 reads and the one question asked of them, for the import-state callback, the approval's data
 * gate (`import-release.ts`) and the retry engine (`import-retry.ts`).
 *
 * D1 and `shared/` only. It loads no GitHub, release or re-pull module, because the auto-import
 * and discovery reach it through the retry engine and must stay apart from the re-pull
 * (`backend/test/repull-discovery-separation.test.ts`).
 */

import {
  type ContentRecoveryReport,
  type KeySet,
  type MissingKeySet,
  OPENNEURO_MIRROR_ID_RE,
  keySetDigestWeb,
  recoveryCovers,
} from "../../../shared/content-recovery-report.js";

/**
 * Is this dataset an OpenNeuro mirror (ADR 0164)? Its id is in the `on` band AND its row says
 * `source = 'openneuro'`: the two name the same set, and both are asked so a row that disagrees
 * with its id is never treated as a mirror.
 */
export async function isMirrorDataset(db: D1Database, datasetId: string): Promise<boolean> {
  if (!OPENNEURO_MIRROR_ID_RE.test(datasetId)) return false;
  const row = await db
    .prepare("SELECT source FROM datasets WHERE dataset_id = ?")
    .bind(datasetId)
    .first<{ source: string | null }>();
  return row?.source === "openneuro";
}

/** A dataset's recorded content-recovery report (migration 0186), or null. */
export async function readRecoveryReport(
  db: D1Database,
  datasetId: string,
): Promise<ContentRecoveryReport | null> {
  return await db
    .prepare(
      `SELECT dataset_id, reported_at, missing, recovered, unrecoverable, failed,
              unrecoverable_bytes, unrecoverable_digest, tree_keys, tree_digest
         FROM content_recovery_reports WHERE dataset_id = ?`,
    )
    .bind(datasetId)
    .first<ContentRecoveryReport>();
}

/**
 * May a tree check that found `missing` keys without an object, in a tree of the keys `tree`,
 * stand for this dataset (ADR 0164)? Only for an OpenNeuro mirror, and only when content recovery
 * was attempted on that tree and reported exactly those keys unrecoverable: the recorded report
 * covers the set (`recoveryCovers`). Every other dataset, a mirror with no report, and a mirror
 * whose report names another set or another tree, are "no". Asked when finalize reports the check
 * (the import-state callback) and again at the approval, because a later recovery run replaces
 * the report.
 */
export async function partialDataCheckAllowed(
  db: D1Database,
  datasetId: string,
  missing: MissingKeySet,
  tree: KeySet,
): Promise<boolean> {
  if (!(await isMirrorDataset(db, datasetId))) return false;
  return recoveryCovers(await readRecoveryReport(db, datasetId), missing, tree);
}

/** The gap an import job's recorded tree check found (migration 0186), or null for a full check. */
export interface RecordedGap {
  missing: MissingKeySet;
  tree: KeySet;
}

export async function readJobCheck(
  db: D1Database,
  datasetId: string,
): Promise<{
  attemptStartedAt: string | null;
  verifiedCommit: string | null;
  gap: RecordedGap | null;
} | null> {
  const job = await db
    .prepare(
      `SELECT attempt_started_at, data_verified_commit, data_verified_keys, data_keys_missing,
              data_missing_digest, data_tree_digest
         FROM import_jobs WHERE dataset_id = ?`,
    )
    .bind(datasetId)
    .first<{
      attempt_started_at: string | null;
      data_verified_commit: string | null;
      data_verified_keys: number | null;
      data_keys_missing: number | null;
      data_missing_digest: string | null;
      data_tree_digest: string | null;
    }>();
  if (job === null) return null;
  const gap =
    job.data_keys_missing !== null && job.data_keys_missing > 0
      ? {
          missing: { count: job.data_keys_missing, digest: job.data_missing_digest ?? "" },
          tree: {
            count: (job.data_verified_keys ?? 0) + job.data_keys_missing,
            digest: job.data_tree_digest ?? "",
          },
        }
      : null;
  return {
    attemptStartedAt: job.attempt_started_at,
    verifiedCommit: job.data_verified_commit,
    gap,
  };
}

/**
 * Is a mirror's bucket as complete as its source allows (ADR 0164)? `missingNow` is what an
 * integrity read of the published version just found missing. Yes only when all three hold: the
 * job's recorded tree check found a gap, that gap is covered by the recovery report
 * ({@link partialDataCheckAllowed}, the rule the callback and the approval apply), and the keys
 * missing NOW are exactly the recorded gap. So a key that was present and is gone (the gap grew),
 * one that came back, a dataset that is not a mirror and a mirror with no covering report are all
 * "no", and the retry engine treats them as it treats any incomplete import. The reclassify sweep,
 * the retry lanes and the forced verify ask this before reading a gap as incomplete
 * (`import-retry.ts`, `routes/admin/imports.ts`); `data_complete` and the availability report
 * still say what is missing.
 */
export async function mirrorGapCovered(
  db: D1Database,
  datasetId: string,
  missingNow: readonly string[],
): Promise<boolean> {
  const distinct = new Set(missingNow);
  if (distinct.size === 0) return false;
  const check = await readJobCheck(db, datasetId);
  if (!check?.gap) return false;
  // The digest is of the set, so equality is the same keys and the same number of them.
  if (check.gap.missing.digest !== (await keySetDigestWeb(distinct))) return false;
  return partialDataCheckAllowed(db, datasetId, check.gap.missing, check.gap.tree);
}

/**
 * Does finalize's data check stand for the one `complete` the import-state callback accepts over a
 * quarantine (ADR 0164, #2897)? Yes only for an OpenNeuro mirror whose check of this attempt found
 * nothing missing, or found a gap the recovery report covers (`recoveryCovers`, the rule of
 * {@link partialDataCheckAllowed}). `carried` is the check the `complete` post itself carries;
 * without one, the check the job recorded is read: every statement that starts an attempt clears
 * it, so a recorded check is this attempt's. No check at all is "no". The report is read now and
 * not when the check was recorded, because a later recovery run replaces it. The quarantine's
 * cause is not asked here: the callback's UPDATE decides it in the statement that writes.
 */
export async function refusalQuarantineCheckStands(
  db: D1Database,
  datasetId: string,
  carried: { gap: RecordedGap | null } | null,
): Promise<boolean> {
  if (!(await isMirrorDataset(db, datasetId))) return false;
  let check = carried;
  if (check === null) {
    const recorded = await readJobCheck(db, datasetId);
    if (!recorded || recorded.verifiedCommit === null) return false;
    check = { gap: recorded.gap };
  }
  if (check.gap === null) return true;
  return recoveryCovers(await readRecoveryReport(db, datasetId), check.gap.missing, check.gap.tree);
}
