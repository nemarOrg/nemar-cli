import type { DatasetAvailability } from "../../../shared/contract/dataset.js";

/**
 * "An OpenNeuro mirror stays listed and shows what is missing" counts distinct
 * annexed keys verified at their declared size. Only published measurements
 * reach these records.
 */
export async function readDatasetAvailability(
  db: D1Database,
  datasetIds: readonly string[],
): Promise<Map<string, DatasetAvailability>> {
  const availability = new Map<string, DatasetAvailability>();
  if (datasetIds.length === 0) return availability;

  // One bound parameter fits even the maximum catalog page in D1.
  const { results } = await db
    .prepare(
      `SELECT dataset_id, keys_present, keys_total, source,
              strftime('%Y-%m-%dT%H:%M:%SZ', measured_at) AS measured_at
       FROM dataset_availability_published
       WHERE dataset_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(datasetIds))
    .all<{
      dataset_id: string;
      keys_present: number;
      keys_total: number;
      measured_at: string;
      source: DatasetAvailability["source"];
    }>();

  for (const row of results) {
    availability.set(row.dataset_id, {
      keys_present_share: row.keys_total === 0 ? 1 : row.keys_present / row.keys_total,
      keys_missing: row.keys_total - row.keys_present,
      keys_total: row.keys_total,
      measured_at: row.measured_at,
      source: row.source,
    });
  }
  return availability;
}

const IMPORT_CHECK_AT_RELEASE = `
  FROM import_jobs j
  JOIN publication_requests pr ON pr.dataset_id = j.dataset_id
  JOIN datasets d ON d.dataset_id = j.dataset_id
  WHERE pr.id = ? AND pr.status = 'approving' AND d.visibility = 'public'
    AND j.status IN ('finalizing', 'complete')
    AND (j.attempt_started_at IS NULL OR j.attempt_started_at <= pr.requested_at)
    AND j.data_verified_at IS NOT NULL AND j.data_verified_commit IS NOT NULL
    AND j.data_verified_keys IS NOT NULL`;

/** Snapshot only the check from the attempt associated with the release request. */
export async function publishImportAvailability(
  db: D1Database,
  requestId: number,
  tag: string,
  checkCoversTag: (verifiedCommit: string) => Promise<boolean>,
): Promise<void> {
  const check = await db
    .prepare(`SELECT j.data_verified_commit, j.data_verified_at ${IMPORT_CHECK_AT_RELEASE}`)
    .bind(requestId)
    .first<{ data_verified_commit: string; data_verified_at: string }>();
  if (!check || !(await checkCoversTag(check.data_verified_commit))) return;

  // Recheck the snapshot after the tag lookup. A retry of the same release
  // must also preserve any measurement already recorded for that tag.
  await db
    .prepare(
      `INSERT INTO dataset_availability_published
         (dataset_id, keys_present, keys_total, measured_at, source, version, updated_at)
       SELECT j.dataset_id, j.data_verified_keys, j.data_verified_keys + COALESCE(j.data_keys_missing, 0),
              j.data_verified_at, 'import_check', ?, datetime('now')
       ${IMPORT_CHECK_AT_RELEASE}
         AND j.data_verified_commit = ? AND j.data_verified_at IS ?
       ON CONFLICT(dataset_id) DO UPDATE SET
         keys_present = excluded.keys_present, keys_total = excluded.keys_total,
         measured_at = excluded.measured_at, source = excluded.source,
         version = excluded.version, updated_at = excluded.updated_at
       WHERE dataset_availability_published.version IS NOT excluded.version`,
    )
    .bind(tag, requestId, check.data_verified_commit, check.data_verified_at)
    .run();
}

/** Update the measurement from the report written immediately before this in the same batch. */
export function publishRecoveryAvailability(
  db: D1Database,
  datasetId: string,
  tag: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO dataset_availability_published
         (dataset_id, keys_present, keys_total, measured_at, source, version, updated_at)
       SELECT r.dataset_id, r.tree_keys - (r.missing - r.recovered), r.tree_keys, r.reported_at,
              'content_recovery', ?1, datetime('now')
       FROM content_recovery_reports r
       JOIN datasets d ON d.dataset_id = r.dataset_id
       WHERE r.dataset_id = ?2 AND d.visibility = 'public' AND d.status = 'active'
         AND ?1 = (
           SELECT CASE WHEN dv.version LIKE 'v%' THEN dv.version ELSE 'v' || dv.version END
           FROM dataset_versions dv WHERE dv.dataset_id = d.dataset_id
           ORDER BY dv.created_at DESC, dv.id DESC LIMIT 1
         )
       ON CONFLICT(dataset_id) DO UPDATE SET
         keys_present = excluded.keys_present, keys_total = excluded.keys_total,
         measured_at = excluded.measured_at, source = excluded.source,
         version = excluded.version, updated_at = excluded.updated_at
       WHERE excluded.measured_at > dataset_availability_published.measured_at`,
    )
    .bind(tag, datasetId);
}
